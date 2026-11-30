import { describe, expect, it } from 'vitest';
import { batchCandidatePairs, buildCandidatePairs, buildContextSnippet } from '../../../src/pipeline/candidatePairs';
import type { Entity, Mention, PageText } from '../../../src/types';

const mkMention = (id: string, surface: string, type: 'person' | 'org', page: number, start: number, quote: string): Mention => ({
  id,
  surface,
  type,
  anchor: { docId: 'd1', page, start, end: start + quote.length, quote },
  sentenceId: `d1:${page}:${start}`,
  source: { route: 'local', inferenceSource: 'on_device', ocr: false }
});

describe('candidatePairs (T27, R5.3, R6.1-R6.2)', () => {
  it('builds sentence-window snippets (never whole page)', () => {
    const pageText = 'Intro sentence one. Target Edith Marlow met Hale. Follow-up sentence three. Distant sentence four. Very far sentence five.';
    const start = pageText.indexOf('Target');
    const win = buildContextSnippet(pageText, start, start + 25, 1);
    expect(win.text).toContain('Intro sentence one.');
    expect(win.text).toContain('Target Edith Marlow met Hale.');
    expect(win.text).toContain('Follow-up sentence three.');
    expect(win.text).not.toContain('Very far sentence five.');
  });

  it('finds pairs within crossPageWindow meeting minPairSupport and batches to crossPageBatchPairs', () => {
    const pages: PageText[] = [
      { docId: 'd1', page: 1, text: 'Edith Marlow joined Harbor Board.', itemOffsets: [0], status: 'ok' },
      { docId: 'd1', page: 3, text: 'Edith Marlow met Harbor Board again.', itemOffsets: [0], status: 'ok' },
      { docId: 'd1', page: 12, text: 'Distant Person spoke alone.', itemOffsets: [0], status: 'ok' }
    ];
    const mentions: Mention[] = [
      mkMention('m1', 'Edith Marlow', 'person', 1, 0, 'Edith Marlow'),
      mkMention('m2', 'Harbor Board', 'org', 1, 20, 'Harbor Board'),
      mkMention('m3', 'Edith Marlow', 'person', 3, 0, 'Edith Marlow'),
      mkMention('m4', 'Harbor Board', 'org', 3, 17, 'Harbor Board'),
      mkMention('m5', 'Distant Person', 'person', 12, 0, 'Distant Person')
    ];
    const entities: Entity[] = [
      { id: 'e1', type: 'person', label: 'Edith Marlow', mentionIds: ['m1', 'm3'], status: 'solid', confidence: 1 },
      { id: 'e2', type: 'org', label: 'Harbor Board', mentionIds: ['m2', 'm4'], status: 'solid', confidence: 1 },
      { id: 'e3', type: 'person', label: 'Distant Person', mentionIds: ['m5'], status: 'solid', confidence: 1 }
    ];

    const pairs = buildCandidatePairs(entities, mentions, pages, { crossPageWindow: 5, minPairSupport: 2 });
    expect(pairs.length).toBe(1);
    expect(pairs[0]!.labelA).toBe('Edith Marlow');
    expect(pairs[0]!.labelB).toBe('Harbor Board');
    expect(pairs[0]!.support).toBeGreaterThanOrEqual(2);
    expect(pairs[0]!.snippets.length).toBeGreaterThan(0);

    const batches = batchCandidatePairs(
      Array.from({ length: 15 }, (_, i) => ({ ...pairs[0]!, pairId: `P${i + 1}` })),
      12
    );
    expect(batches.map((b) => b.length)).toEqual([12, 3]);
  });
});
