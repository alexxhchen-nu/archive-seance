// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGhostCard } from '../../../../src/app/panels/GhostCard';
import { DEFAULTS } from '../../../../src/config/defaults';
import { buildEntities } from '../../../../src/graph/merge';
import { createDecisionStore } from '../../../../src/storage/decisionStore';
import type { Mention, MergeDecision } from '../../../../src/types';

const mentions: Mention[] = [
  {
    id: 'm1', surface: 'E. Marlow', type: 'person',
    anchor: { docId: 'doc-hash-1', page: 1, start: 0, end: 15, quote: 'E. Marlow spoke.' },
    sentenceId: 'doc-hash-1:1:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  },
  {
    id: 'm2', surface: 'Edith Marlow', type: 'person',
    anchor: { docId: 'doc-hash-1', page: 2, start: 0, end: 18, quote: 'Edith Marlow voted.' },
    sentenceId: 'doc-hash-1:2:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  }
];

describe('GhostCard + decisionStore (T32, R7.6-7.7, R7.9)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows member names, weakest-link score breakdown, thresholds + source, and persists Confirm/Split by PDF hash', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const saved = new Map<string, MergeDecision[]>();
    const store = createDecisionStore({
      get: async (id) => [...(saved.get(id) ?? [])],
      set: async (id, rows) => { saved.set(id, [...rows]); },
      clear: async (id) => { saved.delete(id); }
    });

    const ghostEntity = buildEntities(mentions, { cfg: DEFAULTS })[0]!;
    expect(ghostEntity.status).toBe('ghost');

    const onDecision = vi.fn();
    const card = createGhostCard(root, { onDecision });
    card.show({
      docId: 'doc-hash-1',
      entity: ghostEntity,
      mentions,
      thresholds: { mergeAutoThreshold: 0.92, mergeGhostThreshold: 0.6 },
      thresholdSource: 'settings'
    });

    expect(root.querySelector('[data-testid="ghost-card"]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('[data-testid="ghost-card-members"]')?.textContent).toContain('E. Marlow');
    expect(root.querySelector('[data-testid="ghost-card-members"]')?.textContent).toContain('Edith Marlow');
    expect(root.querySelector('[data-testid="ghost-card-breakdown"]')?.textContent).toContain('name 0.88');
    expect(root.querySelector('[data-testid="ghost-card-thresholds"]')?.textContent).toContain('local Settings override');

    root.querySelector<HTMLButtonElement>('[data-testid="btn-ghost-confirm"]')!.click();
    expect(onDecision).toHaveBeenCalledWith('confirmed', expect.objectContaining({ docId: 'doc-hash-1' }));

    const pair = onDecision.mock.calls[0]![1] as { docId: string; aMentionKey: string; bMentionKey: string };
    const decisions = await store.saveDecision({ ...pair, decision: 'confirmed', at: '2026-11-30T12:00:00Z' });
    const afterConfirm = buildEntities(mentions, { cfg: DEFAULTS, decisions });
    expect(afterConfirm[0]?.status).toBe('solid');

    // Overwriting with 'split' separates into 2 entities on reload
    const splitDecisions = await store.saveDecision({ ...pair, decision: 'split', at: '2026-11-30T12:01:00Z' });
    const afterSplit = buildEntities(mentions, { cfg: DEFAULTS, decisions: splitDecisions });
    expect(afterSplit.length).toBe(2);
  });
});
