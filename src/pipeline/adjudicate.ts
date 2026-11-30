import { assertModeHonored, assertPrivacy, callModel, ModeViolationError, PrivacyInvariantError } from '../ai/call';
import type { GenerateLike } from '../ai/call';
import { buildVerdictPrompt } from '../ai/prompts';
import { decideRoute } from '../ai/router';
import type { Env, RouterConfig } from '../ai/router';
import { validateVerdict } from '../ai/validators';
import type { Config } from '../config/defaults';
import { pairKey } from '../graph/cluster';
import { pairScore } from '../graph/confidence';
import type { Candidate, MergeThresholds, Verdict } from '../graph/confidence';
import { candidateKey } from '../graph/merge';
import { normalizeName } from '../graph/similarity';
import type { OutboundLogHandle } from '../privacy/outboundLog';
import { buildPayload } from '../privacy/payload';
import type { CloudPayload } from '../privacy/payload';
import type { Mention, Sensitivity } from '../types';

export interface GrayZonePair {
  pairKey: string;
  keyA: string;
  keyB: string;
  surfaceA: string;
  surfaceB: string;
  contextA: string;
  contextB: string;
  baseScore: number;
}

/**
 * Pure finder for gray-zone candidate pairs whose code-only pairScore is in
 * [mergeGhostThreshold, mergeAutoThreshold) (R7.1, R7.8).
 */
export function findGrayZonePairs(
  mentions: readonly Mention[],
  cfg: MergeThresholds
): GrayZonePair[] {
  const byKey = new Map<string, Mention[]>();
  const bySentence = new Map<string, Set<string>>();
  for (const m of mentions) {
    const k = candidateKey(m);
    byKey.set(k, [...(byKey.get(k) ?? []), m]);
    const s = bySentence.get(m.sentenceId) ?? new Set<string>();
    s.add(k);
    bySentence.set(m.sentenceId, s);
  }

  const candidates: Array<Candidate & { surface: string; context: string }> = [...byKey].map(([key, ms]) => {
    const neighbours = new Set<string>();
    for (const m of ms) for (const k of bySentence.get(m.sentenceId) ?? []) if (k !== key) neighbours.add(k);
    const first = ms[0]!;
    return {
      key,
      type: first.type,
      name: normalizeName(first.surface, first.type),
      neighbours,
      surface: first.surface,
      context: first.anchor.quote
    };
  });

  const gray: GrayZonePair[] = [];
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i]!;
      const b = candidates[j]!;
      if (a.type !== b.type) continue;
      const sc = pairScore(a, b, cfg);
      if (sc.total >= cfg.mergeGhostThreshold && sc.total < cfg.mergeAutoThreshold) {
        gray.push({
          pairKey: pairKey(a.key, b.key),
          keyA: a.key,
          keyB: b.key,
          surfaceA: a.surface,
          surfaceB: b.surface,
          contextA: a.context,
          contextB: b.context,
          baseScore: sc.total
        });
      }
    }
  }
  return gray;
}

export interface AdjudicateInput {
  sensitivity: Sensitivity;
  pagesCount: number;
  mentions: readonly Mention[];
}

export interface AdjudicateDeps {
  cfg: RouterConfig & MergeThresholds & Pick<Config, 'localCallTimeoutMs'>;
  env: () => Env;
  localModel?: GenerateLike;
  cloudModel?: GenerateLike;
  requestConsent?: (payload: CloudPayload) => Promise<boolean>;
  outboundLog?: OutboundLogHandle;
}

export interface AdjudicateResult {
  verdicts: Map<string, Verdict>;
  grayPairCount: number;
  local: number;
  cloud: number;
  skipped: number;
}

/**
 * T28 gray-zone adjudication (R7.1, R7.8, R4.6).
 * Asks the model for a verdict (`same | different | unsure`) on gray-zone pairs only;
 * the verdict feeds buildEntities's code confidence formula (capped at 0.15 weight).
 */
export async function adjudicateGrayZone(input: AdjudicateInput, deps: AdjudicateDeps): Promise<AdjudicateResult> {
  const pairs = findGrayZonePairs(input.mentions, deps.cfg);
  const verdicts = new Map<string, Verdict>();
  const out: AdjudicateResult = { verdicts, grayPairCount: pairs.length, local: 0, cloud: 0, skipped: 0 };

  for (const p of pairs) {
    const decision = decideRoute(
      { kind: 'adjudicate' },
      { sensitivity: input.sensitivity, pages: input.pagesCount },
      deps.env(),
      deps.cfg
    );

    if (decision.route === 'local') {
      if (!deps.localModel) {
        out.skipped++;
        continue;
      }
      try {
        const prompt = buildVerdictPrompt(p.surfaceA, p.contextA, p.surfaceB, p.contextB);
        const call = await callModel(deps.localModel, prompt, { timeoutMs: deps.cfg.localCallTimeoutMs });
        assertPrivacy(input.sensitivity, call.source);
        assertModeHonored('only_on_device', call.source);
        const v = validateVerdict(call.text);
        if (v.ok) {
          verdicts.set(p.pairKey, v.value.verdict);
          out.local++;
        } else {
          out.skipped++;
        }
      } catch (err) {
        if (err instanceof PrivacyInvariantError || err instanceof ModeViolationError) throw err;
        out.skipped++;
      }
      continue;
    }

    if (decision.route === 'cloud') {
      if (!deps.cloudModel || input.sensitivity === 'sensitive') {
        out.skipped++;
        continue;
      }
      let payload: CloudPayload;
      try {
        payload = await buildPayload('adjudicate', [
          `${p.surfaceA}: ${p.contextA}`,
          `${p.surfaceB}: ${p.contextB}`
        ]);
      } catch {
        out.skipped++;
        continue;
      }
      if (deps.requestConsent && !(await deps.requestConsent(payload))) {
        out.skipped++;
        continue;
      }
      await deps.outboundLog?.record(payload);
      const [ctxA = '', ctxB = ''] = payload.text.split('\n\n---\n\n');
      try {
        const prompt = buildVerdictPrompt(p.surfaceA, ctxA, p.surfaceB, ctxB);
        const call = await callModel(deps.cloudModel, prompt, { timeoutMs: deps.cfg.localCallTimeoutMs });
        assertPrivacy(input.sensitivity, call.source);
        assertModeHonored('only_in_cloud', call.source);
        const v = validateVerdict(call.text);
        if (v.ok) {
          verdicts.set(p.pairKey, v.value.verdict);
          out.cloud++;
        } else {
          out.skipped++;
        }
      } catch (err) {
        if (err instanceof PrivacyInvariantError || err instanceof ModeViolationError) throw err;
        out.skipped++;
      }
      continue;
    }

    out.skipped++;
  }

  return out;
}
