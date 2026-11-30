import { describe, expect, it } from 'vitest';
import { matchSelectionToNode } from '../../../src/graph/matchSelection';
import type { Graph, GraphNode } from '../../../src/graph/toGraph';
import type { Mention } from '../../../src/types';

const hale: GraphNode = {
  id: 'n:person:oswin hale',
  entityId: 'e1',
  type: 'person',
  label: 'Dr. Oswin Hale',
  mentions: 2,
  status: 'solid',
  confidence: 1,
  evidence: [
    { docId: 'd1', page: 1, start: 0, end: 30, quote: 'Dr. Oswin Hale chaired the meeting.' },
    { docId: 'd1', page: 3, start: 10, end: 40, quote: 'Dr. Oswin Hale adjourned.' }
  ],
  evidenceCount: 2,
  routes: ['on_device'],
  route: 'on_device'
};

const marlow: GraphNode = {
  id: 'n:person:e marlow',
  entityId: 'e2',
  type: 'person',
  label: 'Edith Marlow',
  mentions: 2,
  status: 'ghost',
  confidence: 0.77,
  evidence: [
    { docId: 'd1', page: 1, start: 40, end: 70, quote: 'Edith Marlow took notes.' },
    { docId: 'd1', page: 2, start: 5, end: 35, quote: 'E. Marlow reviewed the ledger.' }
  ],
  evidenceCount: 2,
  routes: ['on_device'],
  route: 'on_device'
};

const mentions: Mention[] = [
  {
    id: 'm1',
    surface: 'E. Marlow',
    type: 'person',
    anchor: { docId: 'd1', page: 2, start: 5, end: 35, quote: 'E. Marlow reviewed the ledger.' },
    sentenceId: 'd1:2:5',
    source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  }
];

const graph: Graph = {
  nodes: [hale, marlow],
  links: [],
  dropped: { nodesNoEvidence: 0, linksNoEvidence: 0, linksDangling: 0 }
};

describe('matchSelectionToNode (R9.6)', () => {
  it('matches an exact mention alias on the active page', () => {
    expect(matchSelectionToNode('E. Marlow', 2, graph, mentions)?.id).toBe(marlow.id);
  });

  it('matches an exact node label regardless of case or punctuation', () => {
    expect(matchSelectionToNode('dr. oswin hale,', 1, graph, mentions)?.id).toBe(hale.id);
  });

  it('matches when the selected passage contains a known node label', () => {
    expect(matchSelectionToNode('Earlier, Edith Marlow took notes for the board', 1, graph, mentions)?.id).toBe(marlow.id);
  });

  it('matches an unambiguous evidence quote substring on the active page', () => {
    expect(matchSelectionToNode('reviewed the ledger', 2, graph, mentions)?.id).toBe(marlow.id);
  });

  it('returns undefined for empty, 1-char, or unrelated selections', () => {
    expect(matchSelectionToNode('', 1, graph, mentions)).toBeUndefined();
    expect(matchSelectionToNode('a', 1, graph, mentions)).toBeUndefined();
    expect(matchSelectionToNode('completely unrelated text', 1, graph, mentions)).toBeUndefined();
    expect(matchSelectionToNode('Edith Marlow', 1, undefined, mentions)).toBeUndefined();
  });
});
