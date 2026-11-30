import { assertModeHonored, assertPrivacy, callModel, ModeViolationError, PrivacyInvariantError } from '../ai/call';
import type { GenerateLike } from '../ai/call';
import { buildCrossPagePrompt } from '../ai/prompts';
import type { CrossPagePromptPair } from '../ai/prompts';
import { decideRoute } from '../ai/router';
import type { Env, RouterConfig } from '../ai/router';
import { validatePairLabels } from '../ai/validators';
import type { Config } from '../config/defaults';
import type { OutboundLogHandle } from '../privacy/outboundLog';
import { buildPayload } from '../privacy/payload';
import type { CloudPayload } from '../privacy/payload';
import { buildAliasSpecs, createPseudonymizer } from '../privacy/pseudonymize';
import type { Anchor, Entity, InferenceSourceTag, Mention, PageText, PairLabel, RelationLabel, Sensitivity } from '../types';
import { batchCandidatePairs, buildCandidatePairs } from './candidatePairs';
import type { CandidatePair, CandidatePairConfig } from './candidatePairs';

export const CLOUD_BACKOFF_MS = [2000, 8000, 30000] as const;

export function isAppCheckError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /app\s*check|401|403/i.test(msg);
}

export function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|quota|rate.?limit|resource_exhausted/i.test(msg);
}

export interface CrossPageRelation {
  subject: string;
  object: string;
  label: RelationLabel;
  anchor: Anchor;
  sentenceId: string;
  inferenceSource: InferenceSourceTag;
}

export interface CrossPageInput {
  docId: string;
  sensitivity: Sensitivity;
  pages: PageText[];
  entities: Entity[];
  mentions: Mention[];
}

export interface CrossPageDeps {
  cfg: RouterConfig & Pick<Config, 'localCallTimeoutMs'> & Partial<CandidatePairConfig>;
  env: () => Env;
  localModel?: GenerateLike;
  cloudModel?: GenerateLike;
  requestConsent?: (payload: CloudPayload) => Promise<boolean>;
  outboundLog?: OutboundLogHandle;
  onRouteChange?: (route: 'on-device' | 'cloud') => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface CrossPageResult {
  relations: CrossPageRelation[];
  candidatePairCount: number;
  batches: { total: number; local: number; cloud: number; pendingCloud: number; failed: number };
  discardedInvalidSnippet: number;
  appCheckError?: string;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function callWithCloudBackoff(
  model: GenerateLike,
  prompt: string,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>
): Promise<{ text: string; source: InferenceSourceTag }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await callModel(model, prompt, { timeoutMs });
      return { text: res.text, source: res.source };
    } catch (err) {
      if (isAppCheckError(err)) throw err;
      if (isRateLimitError(err) && attempt < CLOUD_BACKOFF_MS.length) {
        await sleep(CLOUD_BACKOFF_MS[attempt]!);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Stage B cross-page relation extraction (R6.1–6.5, R5.1–5.8, R4.5).
 * Builds candidate pairs in code, pseudonymizes & redacts snippets for cloud batches,
 * gates on user consent, discards unknown snippetIds (R6.4), and records evidence + route (R6.5).
 */
export async function runCrossPage(input: CrossPageInput, deps: CrossPageDeps): Promise<CrossPageResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const pairs = buildCandidatePairs(input.entities, input.mentions, input.pages, deps.cfg);
  const batches = batchCandidatePairs(pairs, deps.cfg.crossPageBatchPairs);

  const out: CrossPageResult = {
    relations: [],
    candidatePairCount: pairs.length,
    batches: { total: batches.length, local: 0, cloud: 0, pendingCloud: 0, failed: 0 },
    discardedInvalidSnippet: 0
  };
  if (batches.length === 0) return out;

  const pseudonymizer = createPseudonymizer(buildAliasSpecs(input.entities, input.mentions));
  const placeholderByEntityId = new Map(pseudonymizer.entries().map((e) => [e.entityId, e.placeholder]));

  let cloudSignaled = false;
  let appCheckHalted = false;

  for (const batch of batches) {
    if (appCheckHalted) {
      out.batches.pendingCloud++;
      continue;
    }

    const decision = decideRoute(
      { kind: 'cross-page' },
      { sensitivity: input.sensitivity, pages: input.pages.length },
      deps.env(),
      deps.cfg
    );

    if (decision.route === 'blocked') {
      out.batches.pendingCloud++;
      continue;
    }

    const pairMap = new Map<string, CandidatePair>(batch.map((p) => [p.pairId, p]));
    const snippetMap = new Map(batch.flatMap((p) => p.snippets.map((s) => [s.snippetId, s] as const)));

    if (decision.route === 'cloud') {
      if (!cloudSignaled) {
        cloudSignaled = true;
        deps.onRouteChange?.('cloud');
      }
      if (!deps.cloudModel) {
        out.batches.pendingCloud++;
        continue;
      }

      // Build redacted + pseudonymized snippets (R5.1–5.3, R5.6)
      const promptPairs: CrossPagePromptPair[] = [];
      const snippetTexts: string[] = [];
      for (const p of batch) {
        const entityA = placeholderByEntityId.get(p.entityAId) ?? p.labelA;
        const entityB = placeholderByEntityId.get(p.entityBId) ?? p.labelB;
        const redactedSnippets: Array<{ snippetId: string; text: string }> = [];
        for (const s of p.snippets) {
          snippetTexts.push(s.text);
          redactedSnippets.push({ snippetId: s.snippetId, text: s.text });
        }
        promptPairs.push({ pairId: p.pairId, entityA, entityB, snippets: redactedSnippets });
      }

      let payload: CloudPayload;
      try {
        payload = await buildPayload('cross_page', snippetTexts, { pseudonymizer });
      } catch {
        // R5.6: redaction failure aborts this cloud batch; never send raw.
        out.batches.failed++;
        continue;
      }

      // Replace snippet texts in promptPairs with the redacted + pseudonymized versions from payload
      const splitTexts = payload.text.split('\n\n---\n\n');
      let cursor = 0;
      for (const pp of promptPairs) {
        for (const s of pp.snippets) {
          s.text = splitTexts[cursor++] ?? s.text;
        }
      }

      if (deps.requestConsent) {
        const approved = await deps.requestConsent(payload);
        if (!approved) {
          out.batches.pendingCloud++;
          continue;
        }
      }

      await deps.outboundLog?.record(payload);

      try {
        const prompt = buildCrossPagePrompt(promptPairs);
        const call = await callWithCloudBackoff(deps.cloudModel, prompt, deps.cfg.localCallTimeoutMs, sleep);
        assertPrivacy(input.sensitivity, call.source);
        assertModeHonored('only_in_cloud', call.source);
        const parsed = validatePairLabels(call.text);
        if (!parsed.ok) {
          out.batches.failed++;
          continue;
        }
        collectBatchRelations(parsed.value.pairs, pairMap, snippetMap, call.source, out);
        out.batches.cloud++;
      } catch (err) {
        if (err instanceof PrivacyInvariantError || err instanceof ModeViolationError) throw err;
        if (isAppCheckError(err)) {
          appCheckHalted = true;
          out.appCheckError = 'App Check token rejected — register debug token (see README).';
          out.batches.pendingCloud++;
        } else {
          out.batches.failed++;
        }
      }
      continue;
    }

    // Local route
    if (!deps.localModel) {
      out.batches.failed++;
      continue;
    }
    const localPromptPairs: CrossPagePromptPair[] = batch.map((p) => ({
      pairId: p.pairId,
      entityA: p.labelA,
      entityB: p.labelB,
      snippets: p.snippets.map((s) => ({ snippetId: s.snippetId, text: s.text }))
    }));
    try {
      const call = await callModel(deps.localModel, buildCrossPagePrompt(localPromptPairs), {
        timeoutMs: deps.cfg.localCallTimeoutMs
      });
      assertPrivacy(input.sensitivity, call.source);
      assertModeHonored('only_on_device', call.source);
      const parsed = validatePairLabels(call.text);
      if (!parsed.ok) {
        out.batches.failed++;
        continue;
      }
      collectBatchRelations(parsed.value.pairs, pairMap, snippetMap, call.source, out);
      out.batches.local++;
    } catch (err) {
      if (err instanceof PrivacyInvariantError || err instanceof ModeViolationError) throw err;
      out.batches.failed++;
    }
  }

  return out;
}

function collectBatchRelations(
  labeled: ReadonlyArray<{ pairId: string; label: PairLabel; snippetId: string }>,
  pairMap: ReadonlyMap<string, CandidatePair>,
  snippetMap: ReadonlyMap<string, { snippetId: string; docId: string; page: number; start: number; end: number; text: string }>,
  source: InferenceSourceTag,
  out: CrossPageResult
): void {
  for (const item of labeled) {
    if (item.label === 'none') continue;
    const pair = pairMap.get(item.pairId);
    const snippet = snippetMap.get(item.snippetId);
    // R6.4: discard any label whose snippetId does not exist in the request.
    if (!pair || !snippet || !pair.snippets.some((s) => s.snippetId === item.snippetId)) {
      out.discardedInvalidSnippet++;
      continue;
    }
    out.relations.push({
      subject: pair.labelA,
      object: pair.labelB,
      label: item.label,
      anchor: {
        docId: snippet.docId,
        page: snippet.page,
        start: snippet.start,
        end: snippet.end,
        quote: snippet.text
      },
      sentenceId: `${snippet.docId}:${snippet.page}:${snippet.start}`,
      inferenceSource: source
    });
  }
}
