import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/config/defaults';
import {
  DEFAULT_GRAPH_FILTER,
  EDGE_STYLES,
  SVG_MAX_NODES,
  edgeStyle,
  filterGraph,
  nodeOpacity,
  nodeRadius,
  routeBadgeLabel,
  shouldUseCanvas
} from '../../../src/graph/graphViewModel';
import type { Graph, GraphLink, GraphNode } from '../../../src/graph/toGraph';
import type { RelationLabel } from '../../../src/types';

const ev = [{ docId: 'd1', page: 1, start: 0, end: 10, quote: 'sample quote' }];

function mkNode(overrides: Partial<GraphNode> & { id: string; label: string }): GraphNode {
  return {
    entityId: overrides.id,
    type: 'person',
    mentions: 1,
    status: 'solid',
    confidence: 1,
    evidence: ev,
    evidenceCount: 1,
    routes: ['on_device'],
    route: 'on_device',
    ...overrides
  };
}

function mkLink(overrides: Partial<GraphLink> & { id: string; source: string; target: string }): GraphLink {
  return {
    label: 'employed-by',
    directed: true,
    evidence: ev,
    evidenceCount: 1,
    routes: ['on_device'],
    route: 'on_device',
    ...overrides
  };
}

describe('graphViewModel', () => {
  it('scales nodeRadius monotonically with mention count and caps at 30', () => {
    expect(nodeRadius(1)).toBeLessThan(nodeRadius(4));
    expect(nodeRadius(4)).toBeLessThan(nodeRadius(9));
    expect(nodeRadius(100)).toBe(30);
    expect(nodeRadius(0)).toBe(nodeRadius(1));
  });

  it('computes nodeOpacity using design 7.4 formula for ghosts and 1 for solid', () => {
    const t = { mergeAutoThreshold: DEFAULTS.mergeAutoThreshold, mergeGhostThreshold: DEFAULTS.mergeGhostThreshold };
    expect(nodeOpacity({ status: 'solid', confidence: 0.95 }, t)).toBe(1);
    expect(nodeOpacity({ status: 'ghost', confidence: 0.6 }, t)).toBeCloseTo(0.25, 4);
    expect(nodeOpacity({ status: 'ghost', confidence: 0.75 }, t)).toBeCloseTo(0.484375, 4);
    expect(nodeOpacity({ status: 'ghost', confidence: 0.92 }, t)).toBeCloseTo(0.75, 4);
  });

  it('maps every relation label to a distinct edge style', () => {
    const labels = Object.keys(EDGE_STYLES) as RelationLabel[];
    expect(labels.length).toBe(8);
    for (const label of labels) {
      const st = edgeStyle(label);
      expect(st.label).toBe(label);
      expect(st.strokeWidth).toBeGreaterThan(0);
      expect(st.color).toMatch(/^#/);
    }
  });

  it('formats route badges including mixed showing both (R8.5)', () => {
    expect(routeBadgeLabel('on_device')).toBe('on-device');
    expect(routeBadgeLabel('in_cloud')).toBe('cloud');
    expect(routeBadgeLabel('mixed')).toBe('on-device + cloud');
  });

  it('filters by query, type, minMentions, and drops links with hidden endpoints or zero evidence (R8.3, R8.4)', () => {
    const graph: Graph = {
      nodes: [
        mkNode({ id: 'n:1', label: 'Edith Marlow', type: 'person', mentions: 3 }),
        mkNode({ id: 'n:2', label: 'Harbor Board', type: 'org', mentions: 2 }),
        mkNode({ id: 'n:3', label: 'Oswin Hale', type: 'person', mentions: 1 }),
        mkNode({ id: 'n:4', label: 'No Evidence', type: 'person', mentions: 5, evidence: [], evidenceCount: 0 })
      ],
      links: [
        mkLink({ id: 'l:1', source: 'n:1', target: 'n:2' }),
        mkLink({ id: 'l:2', source: 'n:1', target: 'n:3' }),
        mkLink({ id: 'l:3', source: 'n:1', target: 'n:2', evidence: [], evidenceCount: 0 })
      ],
      dropped: { nodesNoEvidence: 0, linksNoEvidence: 0, linksDangling: 0 }
    };

    const all = filterGraph(graph, DEFAULT_GRAPH_FILTER);
    expect(all.nodes.map((n) => n.id)).toEqual(['n:1', 'n:2', 'n:3']);
    expect(all.links.map((l) => l.id)).toEqual(['l:1', 'l:2']);

    const byQuery = filterGraph(graph, { ...DEFAULT_GRAPH_FILTER, query: 'marlow' });
    expect(byQuery.nodes.map((n) => n.id)).toEqual(['n:1']);
    expect(byQuery.links).toEqual([]);

    const orgOnly = filterGraph(graph, { ...DEFAULT_GRAPH_FILTER, types: new Set(['org']) });
    expect(orgOnly.nodes.map((n) => n.id)).toEqual(['n:2']);
    expect(orgOnly.links).toEqual([]);

    const minTwo = filterGraph(graph, { ...DEFAULT_GRAPH_FILTER, minMentions: 2 });
    expect(minTwo.nodes.map((n) => n.id)).toEqual(['n:1', 'n:2']);
    expect(minTwo.links.map((l) => l.id)).toEqual(['l:1']);
  });

  it('switches to canvas strictly above svgMaxNodes (R8.1)', () => {
    expect(shouldUseCanvas(SVG_MAX_NODES)).toBe(false);
    expect(shouldUseCanvas(SVG_MAX_NODES + 1)).toBe(true);
    expect(shouldUseCanvas(10, 5)).toBe(true);
  });
});
