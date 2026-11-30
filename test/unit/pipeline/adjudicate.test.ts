import { describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../../src/config/defaults';
import { buildEntities } from '../../../src/graph/merge';
import { adjudicateGrayZone, findGrayZonePairs } from '../../../src/pipeline/adjudicate';
import type { Mention } from '../../../src/types';
import { fakeModel } from '../../helpers/fakeModel';

const mentions: Mention[] = [
  {
    id: 'm1', surface: 'E. Marlow', type: 'person',
    anchor: { docId: 'd1', page: 1, start: 0, end: 25, quote: 'E. Marlow (e@ex.org) spoke.' },
    sentenceId: 'd1:1:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  },
  {
    id: 'm2', surface: 'Edith Marlow', type: 'person',
    anchor: { docId: 'd1', page: 2, start: 0, end: 25, quote: 'Edith Marlow signed.' },
    sentenceId: 'd1:2:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  }
];

describe('adjudicateGrayZone (T28, R7.1, R7.8)', () => {
  it('finds gray-zone pairs and feeds local verdict into buildEntities confidence formula', async () => {
    const gray = findGrayZonePairs(mentions, DEFAULTS);
    expect(gray.length).toBe(1);

    const res = await adjudicateGrayZone(
      { sensitivity: 'public', pagesCount: 2, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        localModel: fakeModel(() => ({ text: JSON.stringify({ verdict: 'different' }), source: 'on_device' }))
      }
    );

    expect(res.local).toBe(1);
    expect(res.verdicts.size).toBe(1);

    // Without verdict: ghost merge (1 entity). With verdict='different' (capped <= 0.55 < 0.60): kept separate (2 entities)!
    const withoutVerdict = buildEntities(mentions, { cfg: DEFAULTS });
    const withVerdict = buildEntities(mentions, { cfg: DEFAULTS, verdicts: res.verdicts });
    expect(withoutVerdict.length).toBe(1);
    expect(withVerdict.length).toBe(2);
  });

  it('uses redacted cloud fallback for public docs when local is unavailable, and never cloud for sensitive docs', async () => {
    const cloudPrompts: string[] = [];
    const resPub = await adjudicateGrayZone(
      { sensitivity: 'public', pagesCount: 2, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'unavailable', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel((prompt) => {
          cloudPrompts.push(prompt);
          return { text: JSON.stringify({ verdict: 'same' }), source: 'in_cloud' };
        }),
        requestConsent: async () => true
      }
    );
    expect(resPub.cloud).toBe(1);
    expect(cloudPrompts[0]).toContain('[EMAIL]');
    expect(cloudPrompts[0]).not.toContain('e@ex.org');

    const cloudSpy = vi.fn(() => ({ text: JSON.stringify({ verdict: 'same' }), source: 'in_cloud' as const }));
    const resSens = await adjudicateGrayZone(
      { sensitivity: 'sensitive', pagesCount: 2, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'unavailable', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel(cloudSpy)
      }
    );
    expect(cloudSpy).not.toHaveBeenCalled();
    expect(resSens.skipped).toBe(1);
  });
});
