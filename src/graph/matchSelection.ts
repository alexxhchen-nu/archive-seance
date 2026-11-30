import type { Graph, GraphNode } from './toGraph';
import type { Mention } from '../types';

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function hasEvidenceOnPage(node: GraphNode, page: number): boolean {
  return node.evidence.some((e) => e.page === page);
}

/**
 * Pure matcher for R9.6: maps text selected in the PDF viewer to the corresponding GraphNode.
 * Prefers exact mention/label matches on the active page, then any page, then longest label contained in selection.
 */
export function matchSelectionToNode(
  selectedText: string,
  page: number,
  graph: Graph | undefined,
  mentions: readonly Mention[] = []
): GraphNode | undefined {
  if (!graph || graph.nodes.length === 0) return undefined;
  const q = norm(selectedText);
  if (q.length < 2) return undefined;

  const nodeByEntityId = new Map(graph.nodes.map((n) => [n.entityId, n]));
  const nodeByMentionAnchor = new Map<string, GraphNode>();
  for (const n of graph.nodes) {
    for (const ev of n.evidence) {
      nodeByMentionAnchor.set(`${ev.docId}\u0000${ev.page}\u0000${ev.start}\u0000${ev.end}`, n);
    }
  }

  const nodeOfMention = (m: Mention): GraphNode | undefined =>
    nodeByMentionAnchor.get(`${m.anchor.docId}\u0000${m.anchor.page}\u0000${m.anchor.start}\u0000${m.anchor.end}`);

  // 1) Exact normalized mention surface match on the same page.
  for (const m of mentions) {
    if (m.anchor.page === page && norm(m.surface) === q) {
      const hit = nodeOfMention(m);
      if (hit) return hit;
    }
  }

  // 2) Exact normalized node label match (prefer node with evidence on this page).
  const exactLabelHits = graph.nodes.filter((n) => norm(n.label) === q);
  if (exactLabelHits.length > 0) {
    return exactLabelHits.find((n) => hasEvidenceOnPage(n, page)) ?? exactLabelHits[0];
  }

  // 3) Exact normalized mention surface match on any page.
  for (const m of mentions) {
    if (norm(m.surface) === q) {
      const hit = nodeOfMention(m);
      if (hit) return hit;
    }
  }

  // 4) Selection contains a known node label or mention surface (longest match first, page-preferred).
  const candidates: Array<{ node: GraphNode; len: number; onPage: boolean }> = [];
  for (const n of graph.nodes) {
    const nl = norm(n.label);
    if (nl.length >= 2 && (q.includes(nl) || nl.includes(q))) {
      candidates.push({ node: n, len: nl.length, onPage: hasEvidenceOnPage(n, page) });
    }
  }
  for (const m of mentions) {
    const ms = norm(m.surface);
    if (ms.length >= 2 && q.includes(ms)) {
      const hit = nodeOfMention(m) ?? nodeByEntityId.get(m.id);
      if (hit) candidates.push({ node: hit, len: ms.length, onPage: m.anchor.page === page });
    }
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => Number(b.onPage) - Number(a.onPage) || b.len - a.len);
    return candidates[0]?.node;
  }

  // 5) Unambiguous evidence quote substring on this page.
  const quoteHits = graph.nodes.filter((n) =>
    n.evidence.some((e) => e.page === page && norm(e.quote).includes(q))
  );
  if (quoteHits.length === 1) return quoteHits[0];

  return undefined;
}
