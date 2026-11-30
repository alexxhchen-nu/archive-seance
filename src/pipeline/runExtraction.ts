import type { Config } from '../config/defaults';
import { assertModeHonored, assertPrivacy, callModel, ModeViolationError, PrivacyInvariantError } from '../ai/call';
import type { GenerateLike } from '../ai/call';
import { buildExtractionPrompt, buildRetryPrompt } from '../ai/prompts';
import { decideRoute } from '../ai/router';
import type { Env, RouterConfig } from '../ai/router';
import { validateExtraction } from '../ai/validators';
import { normalizeName } from '../graph/similarity';
import { sentenceStart } from '../pdf/sentenceStart';
import type { OutboundLogHandle } from '../privacy/outboundLog';
import { buildPayload } from '../privacy/payload';
import type { CloudPayload } from '../privacy/payload';
import type {
  Anchor, Chunk, EntityType, ExtractionOutput, ExtractionRelationLabel, InferenceLogEntry,
  InferenceSourceTag, Mention, PageText, Sensitivity
} from '../types';
import { locateQuote } from './locateQuote';
import { nameInQuote } from './nameInQuote';
import { CLOUD_BACKOFF_MS, isAppCheckError, isRateLimitError } from './runCrossPage';

const CLOUD_CONCURRENCY = 3;

export interface ExtractionInput {
  docId: string;
  sensitivity: Sensitivity;
  pages: PageText[];
  chunks: Chunk[];
}

export interface MentionSink {
  putMentions(docId: string, mentions: Mention[]): Promise<void>;
}

export type ChunkStatus = 'local' | 'cloud' | 'pending-cloud' | 'failed';

export interface ExtractionProgress {
  done: number;
  total: number;
  chunkId: string;
  status: ChunkStatus;
}

export interface ExtractionDeps {
  cfg: RouterConfig & Pick<Config, 'localCallTimeoutMs'>;
  /** On-device model built with mode only_on_device. */
  model: GenerateLike;
  /** Optional cloud model built with mode only_in_cloud (T27). */
  cloudModel?: GenerateLike;
  /** Optional consent gate before any cloud call (T26, R5.4). */
  requestConsent?: (payload: CloudPayload) => Promise<boolean>;
  /** Optional outbound log for recording approved cloud payload metadata (T25, R5.5/R5.8). */
  outboundLog?: OutboundLogHandle;
  /** Fires mid-run when the first cloud task is queued so a visible status chip flips (R4.10). */
  onRouteChange?: (route: 'on-device' | 'cloud') => void;
  /** Read before every chunk; localChunksUsed is added to by the pipeline's own count. */
  env: () => Env;
  store?: MentionSink;
  onProgress?: (p: ExtractionProgress) => void;
  /** Called after each chunk yields mentions/relations so the graph can grow incrementally (R8.7). */
  onChunkResult?: (partial: { mentions: Mention[]; relations: RelationCandidate[] }) => void;
  /** Receives every log entry as it is made, including the one for a call that aborts the run. */
  onLog?: (e: InferenceLogEntry) => void;
  signal?: AbortSignal;
  now?: () => Date;
  newId?: () => string;
  sha256?: (s: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}

export interface RelationCandidate {
  subject: string;
  object: string;
  label: ExtractionRelationLabel;
  anchor: Anchor;
  sentenceId: string;
  inferenceSource: InferenceSourceTag;
}

export interface ExtractionResult {
  mentions: Mention[];
  relations: RelationCandidate[];
  chunks: { total: number; local: number; pendingCloud: number; failed: number };
  /** Cloud chunk & payload summary (R4.9). */
  cloudSummary: { chunks: number; payloads: number; bytes: number };
  pendingCloudChunkIds: string[];
  droppedUnanchored: number;
  /** Entities that produced a mention id already kept (same span, type and name). */
  duplicateMentions: number;
  log: InferenceLogEntry[];
  aborted: boolean;
  failures: Array<{ chunkId: string; reason: string }>;
  appCheckError?: string;
}

async function subtleSha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isFatal = (e: unknown): boolean => e instanceof PrivacyInvariantError || e instanceof ModeViolationError;

export function nameKey(name: string, type: EntityType): string {
  return normalizeName(name, type).tokens.join(' ');
}

type Attempt = { ok: true; value: ExtractionOutput; source: InferenceSourceTag } | { ok: false; error: string };

export async function runExtraction(input: ExtractionInput, deps: ExtractionDeps): Promise<ExtractionResult> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const sha256 = deps.sha256 ?? subtleSha256;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const { docId, sensitivity } = input;
  const pageText = new Map(input.pages.map((p) => [p.page, p.text]));

  const result: ExtractionResult = {
    mentions: [], relations: [],
    chunks: { total: input.chunks.length, local: 0, pendingCloud: 0, failed: 0 },
    cloudSummary: { chunks: 0, payloads: 0, bytes: 0 },
    pendingCloudChunkIds: [], droppedUnanchored: 0, duplicateMentions: 0, log: [], aborted: false, failures: []
  };
  const seen = new Set<string>();
  let localUsed = 0;
  let done = 0;

  const record = (e: InferenceLogEntry): void => {
    result.log.push(e);
    deps.onLog?.(e);
  };

  const attempt = async (prompt: string): Promise<Attempt> => {
    const t0 = performance.now();
    const base = {
      id: newId(), at: now().toISOString(), kind: 'extract' as const, requestedRoute: 'local' as const,
      payloadChars: prompt.length, payloadSha256: await sha256(prompt)
    };
    let source: InferenceSourceTag | undefined;
    try {
      const call = await callModel(deps.model, prompt, { timeoutMs: deps.cfg.localCallTimeoutMs });
      source = call.source;
      // Privacy is checked first so a sensitive document always reports the privacy violation.
      assertPrivacy(sensitivity, call.source);
      assertModeHonored('only_on_device', call.source);
      const v = validateExtraction(call.text);
      if (!v.ok) {
        record({ ...base, inferenceSource: call.source, ms: Math.round(performance.now() - t0), error: v.error });
        return { ok: false, error: v.error };
      }
      record({ ...base, inferenceSource: call.source, ms: Math.round(performance.now() - t0) });
      return { ok: true, value: v.value, source: call.source };
    } catch (e) {
      record({ ...base, inferenceSource: isFatal(e) ? 'failed' : (source ?? 'failed'), ms: Math.round(performance.now() - t0), error: errMsg(e) });
      if (isFatal(e)) throw e;
      return { ok: false, error: errMsg(e) };
    }
  };

  const finish = (chunk: Chunk, status: ChunkStatus, reason?: string): void => {
    if (status === 'local') result.chunks.local++;
    else if (status === 'cloud') result.cloudSummary.chunks++;
    else if (status === 'pending-cloud') {
      result.chunks.pendingCloud++;
      result.pendingCloudChunkIds.push(chunk.id);
    } else {
      result.chunks.failed++;
      result.failures.push({ chunkId: chunk.id, reason: reason ?? 'failed' });
    }
    done++;
    deps.onProgress?.({ done, total: input.chunks.length, chunkId: chunk.id, status });
  };

  const collect = async (
    chunk: Chunk,
    text: string,
    chunkText: string,
    out: ExtractionOutput,
    source: InferenceSourceTag,
    route: 'local' | 'cloud'
  ): Promise<void> => {
    const anchorOf = (quote: string): { anchor: Anchor; sentenceId: string } | null => {
      const span = locateQuote(chunkText, chunk.start, quote);
      if (!span) return null;
      const anchor: Anchor = { docId, page: chunk.page, start: span.start, end: span.end, quote: text.slice(span.start, span.end) };
      return { anchor, sentenceId: `${docId}:${chunk.page}:${sentenceStart(text, span.start)}` };
    };
    for (const ent of out.entities) {
      const a = anchorOf(ent.quote);
      if (!a || !nameInQuote(ent.name, a.anchor.quote)) { result.droppedUnanchored++; continue; }
      const { start, end } = a.anchor;
      const id = await sha256(JSON.stringify([docId, chunk.page, start, end, ent.type, nameKey(ent.name, ent.type)]));
      if (seen.has(id)) { result.duplicateMentions++; continue; }
      seen.add(id);
      result.mentions.push({ id, surface: ent.name, type: ent.type, ...a, source: { route, inferenceSource: source, ocr: false } });
    }
    const known = (name: string): boolean => out.entities.some((e) => {
      const k = nameKey(e.name, e.type);
      return k.length > 0 && nameKey(name, e.type) === k;
    });
    for (const rel of out.relations) {
      const a = known(rel.subject) && known(rel.object) ? anchorOf(rel.quote) : null;
      if (!a) { result.droppedUnanchored++; continue; }
      result.relations.push({ subject: rel.subject, object: rel.object, label: rel.label, ...a, inferenceSource: source });
    }
  };

  const cloudQueue: Array<{ chunk: Chunk; text: string; chunkText: string }> = [];
  let cloudSignaled = false;
  const enqueueCloud = (chunk: Chunk, text: string, chunkText: string): void => {
    if (!cloudSignaled) {
      cloudSignaled = true;
      deps.onRouteChange?.('cloud');
    }
    if (deps.cloudModel && sensitivity === 'public') {
      cloudQueue.push({ chunk, text, chunkText });
    } else {
      finish(chunk, 'pending-cloud');
    }
  };

  for (const chunk of input.chunks) {
    if (deps.signal?.aborted) { result.aborted = true; break; }
    const text = pageText.get(chunk.page);
    if (text === undefined) { finish(chunk, 'failed', 'page text missing'); continue; }
    const chunkText = text.slice(chunk.start, chunk.end);
    const env = deps.env();
    const decision = decideRoute(
      { kind: 'extract', chunkChars: chunkText.length },
      { sensitivity, pages: input.pages.length },
      { ...env, localChunksUsed: env.localChunksUsed + localUsed },
      deps.cfg
    );
    if (decision.route === 'cloud') { enqueueCloud(chunk, text, chunkText); continue; }
    if (decision.route === 'blocked') { finish(chunk, 'failed', decision.reason); continue; }

    localUsed++;
    let r = await attempt(buildExtractionPrompt(chunkText));
    if (!r.ok) r = await attempt(buildRetryPrompt(chunkText));
    if (!r.ok) {
      if (sensitivity === 'sensitive') finish(chunk, 'failed', r.error);
      else enqueueCloud(chunk, text, chunkText);
      continue;
    }
    await collect(chunk, text, chunkText, r.value, r.source, 'local');
    deps.onChunkResult?.({ mentions: [...result.mentions], relations: [...result.relations] });
    finish(chunk, 'local');
  }

  // Stage A cloud queue (public docs only, redacted + consent-gated, concurrency 3, backoff, App Check stop).
  if (cloudQueue.length > 0 && deps.cloudModel && sensitivity === 'public' && !result.aborted) {
    const cloudModel = deps.cloudModel;
    let payload: CloudPayload | undefined;
    try {
      payload = await buildPayload('extract', cloudQueue.map((item) => item.chunkText));
    } catch (e) {
      for (const item of cloudQueue) finish(item.chunk, 'failed', errMsg(e));
    }

    if (payload) {
      const approved = deps.requestConsent ? await deps.requestConsent(payload) : true;
      if (!approved) {
        for (const item of cloudQueue) finish(item.chunk, 'pending-cloud');
      } else {
        await deps.outboundLog?.record(payload);
        result.cloudSummary.payloads++;
        result.cloudSummary.bytes += payload.bytes;
        const redactedChunks = payload.text.split('\n\n---\n\n');

        let nextIdx = 0;
        let appCheckHalted = false;

        const runCloudItem = async (idx: number): Promise<void> => {
          const item = cloudQueue[idx]!;
          if (deps.signal?.aborted) { result.aborted = true; finish(item.chunk, 'pending-cloud'); return; }
          if (appCheckHalted) { finish(item.chunk, 'pending-cloud'); return; }

          const redactedText = redactedChunks[idx] ?? '';
          const prompt = buildExtractionPrompt(redactedText);
          const t0 = performance.now();
          const base = {
            id: newId(), at: now().toISOString(), kind: 'extract' as const, requestedRoute: 'cloud' as const,
            payloadChars: prompt.length, payloadSha256: await sha256(prompt)
          };

          for (let tryNum = 0; ; tryNum++) {
            try {
              const call = await callModel(cloudModel, prompt, { timeoutMs: deps.cfg.localCallTimeoutMs });
              assertPrivacy(sensitivity, call.source);
              assertModeHonored('only_in_cloud', call.source);
              const v = validateExtraction(call.text);
              if (!v.ok) {
                record({ ...base, inferenceSource: call.source, ms: Math.round(performance.now() - t0), error: v.error });
                finish(item.chunk, 'failed', v.error);
                return;
              }
              record({ ...base, inferenceSource: call.source, ms: Math.round(performance.now() - t0) });
              await collect(item.chunk, item.text, item.chunkText, v.value, call.source, 'cloud');
              deps.onChunkResult?.({ mentions: [...result.mentions], relations: [...result.relations] });
              finish(item.chunk, 'cloud');
              return;
            } catch (e) {
              if (isFatal(e)) {
                record({ ...base, inferenceSource: 'failed', ms: Math.round(performance.now() - t0), error: errMsg(e) });
                throw e;
              }
              if (isAppCheckError(e)) {
                appCheckHalted = true;
                result.appCheckError = 'App Check token rejected — register debug token (see README).';
                record({ ...base, inferenceSource: 'failed', ms: Math.round(performance.now() - t0), error: errMsg(e) });
                finish(item.chunk, 'pending-cloud');
                return;
              }
              if (isRateLimitError(e) && tryNum < CLOUD_BACKOFF_MS.length) {
                await sleep(CLOUD_BACKOFF_MS[tryNum]!);
                continue;
              }
              record({ ...base, inferenceSource: 'failed', ms: Math.round(performance.now() - t0), error: errMsg(e) });
              finish(item.chunk, 'failed', errMsg(e));
              return;
            }
          }
        };

        const workers = Array.from({ length: Math.min(CLOUD_CONCURRENCY, cloudQueue.length) }, async () => {
          while (nextIdx < cloudQueue.length) {
            const idx = nextIdx++;
            await runCloudItem(idx);
          }
        });
        await Promise.all(workers);
      }
    }
  }

  if (deps.store) await deps.store.putMentions(docId, result.mentions);
  return result;
}
