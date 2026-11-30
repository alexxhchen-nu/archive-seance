import type { Entity, Mention, PageText } from '../types';

export interface CrossPageSnippet {
  snippetId: string;
  docId: string;
  page: number;
  start: number;
  end: number;
  text: string;
}

export interface CandidatePair {
  pairId: string;
  entityAId: string;
  entityBId: string;
  labelA: string;
  labelB: string;
  support: number;
  snippets: CrossPageSnippet[];
}

export interface CandidatePairConfig {
  /** Max page distance for cross-page co-occurrence (R6.1 default 5). */
  crossPageWindow: number;
  /** Minimum co-occurrence support count (R6.1 default 2). */
  minPairSupport: number;
  /** Max candidate pairs per batch request (R6.2 default 12). */
  crossPageBatchPairs: number;
  /** Neighboring sentences around a mention sentence (R5.3 default 1). */
  snippetContextSentences: number;
}

export const DEFAULT_CROSS_PAGE_CONFIG: Readonly<CandidatePairConfig> = Object.freeze({
  crossPageWindow: 5,
  minPairSupport: 2,
  crossPageBatchPairs: 12,
  snippetContextSentences: 1
});

interface SentenceSpan {
  start: number;
  end: number;
  text: string;
}

function segmentSentences(text: string): SentenceSpan[] {
  if (!text) return [];
  const seg = new Intl.Segmenter('en', { granularity: 'sentence' });
  const spans: SentenceSpan[] = [];
  for (const s of seg.segment(text)) {
    const trimmed = s.segment.trim();
    if (trimmed.length === 0) continue;
    const lead = s.segment.indexOf(trimmed);
    const start = s.index + Math.max(0, lead);
    spans.push({ start, end: start + trimmed.length, text: trimmed });
  }
  return spans;
}

/** Extracts the sentence containing [anchorStart, anchorEnd) plus at most `contextSentences` neighbors (R5.3). */
export function buildContextSnippet(
  pageText: string,
  anchorStart: number,
  anchorEnd: number,
  contextSentences = 1
): { start: number; end: number; text: string } {
  const sentences = segmentSentences(pageText);
  if (sentences.length === 0) {
    const start = Math.max(0, anchorStart);
    const end = Math.min(pageText.length, Math.max(start, anchorEnd));
    return { start, end, text: pageText.slice(start, end) };
  }
  let idx = sentences.findIndex((s) => anchorStart >= s.start && anchorStart < s.end);
  if (idx === -1) {
    idx = sentences.findIndex((s) => s.end > anchorStart);
    if (idx === -1) idx = sentences.length - 1;
  }
  const lo = Math.max(0, idx - contextSentences);
  const hi = Math.min(sentences.length - 1, idx + contextSentences);
  const start = sentences[lo]!.start;
  const end = sentences[hi]!.end;
  return { start, end, text: pageText.slice(start, end) };
}

/**
 * Pure R6.1 candidate pair builder: finds entity pairs co-occurring in the same sentence
 * or within `crossPageWindow` pages with at least `minPairSupport` co-occurrences,
 * attaching concise sentence-window snippets (never whole pages, R5.3).
 */
export function buildCandidatePairs(
  entities: readonly Entity[],
  mentions: readonly Mention[],
  pages: readonly PageText[],
  cfg: Partial<CandidatePairConfig> = {}
): CandidatePair[] {
  const conf: CandidatePairConfig = { ...DEFAULT_CROSS_PAGE_CONFIG, ...cfg };
  const mentionById = new Map(mentions.map((m) => [m.id, m]));
  const pageByNum = new Map(pages.map((p) => [p.page, p]));

  const entityMentions = entities.map((e) => ({
    entity: e,
    mentions: e.mentionIds.map((id) => mentionById.get(id)).filter((m): m is Mention => m !== undefined)
  }));

  const pairs: CandidatePair[] = [];
  let snippetCounter = 0;

  for (let i = 0; i < entityMentions.length; i++) {
    for (let j = i + 1; j < entityMentions.length; j++) {
      const a = entityMentions[i]!;
      const b = entityMentions[j]!;
      if (a.mentions.length === 0 || b.mentions.length === 0) continue;

      let support = 0;
      const evidenceMentions: Mention[] = [];
      const seenEvidenceKey = new Set<string>();

      for (const ma of a.mentions) {
        for (const mb of b.mentions) {
          const sameSentence = ma.sentenceId === mb.sentenceId;
          const withinWindow = Math.abs(ma.anchor.page - mb.anchor.page) <= conf.crossPageWindow;
          if (!sameSentence && !withinWindow) continue;
          support++;
          for (const m of [ma, mb]) {
            const k = `${m.anchor.docId}:${m.anchor.page}:${m.anchor.start}:${m.anchor.end}`;
            if (!seenEvidenceKey.has(k) && evidenceMentions.length < 3) {
              seenEvidenceKey.add(k);
              evidenceMentions.push(m);
            }
          }
        }
      }

      if (support < conf.minPairSupport) continue;

      const snippets: CrossPageSnippet[] = evidenceMentions.map((m) => {
        const pt = pageByNum.get(m.anchor.page);
        const win = pt
          ? buildContextSnippet(pt.text, m.anchor.start, m.anchor.end, conf.snippetContextSentences)
          : { start: m.anchor.start, end: m.anchor.end, text: m.anchor.quote };
        return {
          snippetId: `S${++snippetCounter}`,
          docId: m.anchor.docId,
          page: m.anchor.page,
          start: win.start,
          end: win.end,
          text: win.text
        };
      });

      pairs.push({
        pairId: `P${pairs.length + 1}`,
        entityAId: a.entity.id,
        entityBId: b.entity.id,
        labelA: a.entity.label,
        labelB: b.entity.label,
        support,
        snippets
      });
    }
  }

  return pairs;
}

/** Splits candidate pairs into batches of at most `maxPairs` (R6.2 default 12). */
export function batchCandidatePairs(
  pairs: readonly CandidatePair[],
  maxPairs: number = DEFAULT_CROSS_PAGE_CONFIG.crossPageBatchPairs
): CandidatePair[][] {
  const size = Math.max(1, Math.floor(maxPairs));
  const out: CandidatePair[][] = [];
  for (let i = 0; i < pairs.length; i += size) {
    out.push(pairs.slice(i, i + size));
  }
  return out;
}
