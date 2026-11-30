import { sha256Hex } from '../util/hash';
import type { Pseudonymizer } from './pseudonymize';
import { REDACTION_RULES, redact } from './redact';
import type { RedactionResult, RedactionRuleId, RedactionRuleInfo } from './redact';

export type PayloadKind = 'extract' | 'cross_page' | 'adjudicate';

export const REDACTION_DISCLAIMER = 'Redaction is best-effort and cannot guarantee anonymity.';

export class RedactionAbortError extends Error {
  constructor(cause: unknown) {
    super(`Cloud request aborted because redaction failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'RedactionAbortError';
  }
}

export interface CloudPayload {
  kind: PayloadKind;
  text: string;
  snippetCount: number;
  bytes: number;
  redactionCounts: Record<RedactionRuleId, number>;
  pseudonymReplacements: number;
  pseudonymized: boolean;
  rulesApplied: readonly RedactionRuleInfo[];
  stageNote: string;
  disclaimer: string;
  sha256: string;
}

export interface BuildPayloadOptions {
  pseudonymizer?: Pseudonymizer;
  /** Override redaction function (used to test R5.6 abort-on-throw). */
  redactor?: (text: string) => RedactionResult;
  sha256?: (bytes: Uint8Array) => Promise<string>;
}

/**
 * Builds a redacted (and optionally pseudonymized) cloud payload (design 6.3, R5.1–5.3, R5.6–5.7).
 * If redaction throws, throws RedactionAbortError and never emits unredacted text.
 */
export async function buildPayload(
  kind: PayloadKind,
  items: readonly string[],
  options: BuildPayloadOptions = {}
): Promise<CloudPayload> {
  const runRedact = options.redactor ?? redact;
  const hashFn = options.sha256 ?? sha256Hex;
  const counts: Record<RedactionRuleId, number> = {
    email: 0,
    dob: 0,
    account: 0,
    id: 0,
    phone: 0,
    address: 0
  };
  let pseudonymReplacements = 0;
  const processed: string[] = [];

  for (const raw of items) {
    let redacted: RedactionResult;
    try {
      redacted = runRedact(raw);
    } catch (err) {
      throw new RedactionAbortError(err);
    }
    for (const k of Object.keys(counts) as RedactionRuleId[]) {
      counts[k] += redacted.counts[k] ?? 0;
    }
    let out = redacted.text;
    if (options.pseudonymizer) {
      try {
        const ps = options.pseudonymizer.pseudonymize(out);
        out = ps.text;
        pseudonymReplacements += ps.replacements;
      } catch (err) {
        throw new RedactionAbortError(err);
      }
    }
    processed.push(out);
  }

  const text = processed.join('\n\n---\n\n');
  const encoded = new TextEncoder().encode(text);
  const sha256 = await hashFn(encoded);
  const pseudonymized = options.pseudonymizer !== undefined;
  const stageNote = pseudonymized
    ? 'Known person and organization names were replaced with session placeholders (PERSON_n / ORG_n) before sending.'
    : 'Stage A chunk extraction: entities are not yet known, so person and organization names are not pseudonymized; only PII patterns above are redacted.';

  return {
    kind,
    text,
    snippetCount: items.length,
    bytes: encoded.byteLength,
    redactionCounts: counts,
    pseudonymReplacements,
    pseudonymized,
    rulesApplied: REDACTION_RULES,
    stageNote,
    disclaimer: REDACTION_DISCLAIMER,
    sha256
  };
}
