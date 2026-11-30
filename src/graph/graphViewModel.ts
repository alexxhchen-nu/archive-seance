import { ghostOpacity } from './confidence';
import type { MergeThresholds } from './confidence';
import type { Graph, GraphLink, GraphNode, RouteBadge } from './toGraph';
import type { EntityType, RelationLabel } from '../types';

export const SVG_MAX_NODES = 400;

export interface GraphFilter {
  query: string;
  types: ReadonlySet<EntityType>;
  minMentions: number;
}

export const DEFAULT_GRAPH_FILTER: GraphFilter = {
  query: '',
  types: new Set<EntityType>(['person', 'org']),
  minMentions: 1
};

export interface EdgeStyle {
  strokeDasharray: string;
  strokeWidth: number;
  color: string;
  label: string;
}

export const EDGE_STYLES: Readonly<Record<RelationLabel, EdgeStyle>> = Object.freeze({
  'employed-by': { strokeDasharray: '', strokeWidth: 2, color: '#e0b25a', label: 'employed-by' },
  'member-of': { strokeDasharray: '8 4', strokeWidth: 2, color: '#9fe0a8', label: 'member-of' },
  family: { strokeDasharray: '3 3', strokeWidth: 2, color: '#e8a2a2', label: 'family' },
  'business-partner': { strokeDasharray: '8 3 2 3', strokeWidth: 2, color: '#9cc8ff', label: 'business-partner' },
  'met-with': { strokeDasharray: '2 4', strokeWidth: 1.75, color: '#d8a35d', label: 'met-with' },
  'communicated-with': { strokeDasharray: '6 2 2 2', strokeWidth: 1.75, color: '#c6a8e8', label: 'communicated-with' },
  'mentioned-together': { strokeDasharray: '1 4', strokeWidth: 1.5, color: '#9a8b72', label: 'mentioned-together' },
  none: { strokeDasharray: '1 6', strokeWidth: 1, color: '#6e6352', label: 'none' }
});

export function edgeStyle(label: RelationLabel): EdgeStyle {
  return EDGE_STYLES[label];
}

/** Monotone mention-count -> node radius in px (R8.2). */
export function nodeRadius(mentions: number): number {
  const m = Math.max(1, mentions);
  return Math.min(30, Math.round((10 + 4 * Math.sqrt(m)) * 10) / 10);
}

/** Node opacity: 1 for solid, design 7.4 formula for ghost (R7.4). */
export function nodeOpacity(node: Pick<GraphNode, 'status' | 'confidence'>, thresholds: MergeThresholds): number {
  return node.status === 'ghost' ? ghostOpacity(node.confidence, thresholds) : 1;
}

/** Human-readable route badge text (R8.5: mixed shows both). */
export function routeBadgeLabel(route: RouteBadge): string {
  if (route === 'on_device') return 'on-device';
  if (route === 'in_cloud') return 'cloud';
  return 'on-device + cloud';
}

/** Pure filter for search-by-name, type, and minimum mention count (R8.3, R8.4). */
export function filterGraph(graph: Graph, filter: GraphFilter): Graph {
  const q = filter.query.trim().toLowerCase();
  const minM = Math.max(1, Math.floor(filter.minMentions || 1));
  const nodes: GraphNode[] = graph.nodes.filter(
    (n) =>
      n.evidenceCount > 0 &&
      filter.types.has(n.type) &&
      n.mentions >= minM &&
      (q === '' || n.label.toLowerCase().includes(q))
  );
  const kept = new Set(nodes.map((n) => n.id));
  const links: GraphLink[] = graph.links.filter(
    (l) => l.evidenceCount > 0 && kept.has(l.source) && kept.has(l.target)
  );
  return { nodes, links, dropped: graph.dropped };
}

/** Returns whether to switch from SVG to canvas rendering (R8.1). */
export function shouldUseCanvas(nodeCount: number, svgMaxNodes: number = SVG_MAX_NODES): boolean {
  return nodeCount > svgMaxNodes;
}
