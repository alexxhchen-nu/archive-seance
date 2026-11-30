import {
  drag,
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  select,
  zoom,
  zoomIdentity
} from 'd3';
import type { D3DragEvent, ForceLink, Simulation, SimulationLinkDatum, SimulationNodeDatum, ZoomTransform } from 'd3';
import { DEFAULTS } from '../../config/defaults';
import type { MergeThresholds } from '../../graph/confidence';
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
} from '../../graph/graphViewModel';
import type { GraphFilter } from '../../graph/graphViewModel';
import type { Graph, GraphLink, GraphNode } from '../../graph/toGraph';
import type { EntityType, RelationLabel } from '../../types';

const VIEW_W = 800;
const VIEW_H = 480;
const SVG_NS = 'http://www.w3.org/2000/svg';

interface SimNode extends SimulationNodeDatum {
  id: string;
  data: GraphNode;
  r: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  data: GraphLink;
}

export interface GraphViewOptions {
  thresholds?: MergeThresholds;
  svgMaxNodes?: number;
  onSelectNode?: (node: GraphNode) => void;
  onSelectLink?: (link: GraphLink) => void;
}

export interface GraphViewHandle {
  /** Updates the displayed graph incrementally, preserving positions of existing nodes (R8.7). */
  update(graph: Graph): void;
  setThresholds(thresholds: MergeThresholds): void;
  setFilter(patch: Partial<GraphFilter>): void;
  selectNode(nodeId: string | null): void;
  selectLink(linkId: string | null): void;
  getVisibleCounts(): { nodes: number; links: number; totalNodes: number; totalLinks: number };
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function evidenceKeys(node: GraphNode): string[] {
  return node.evidence.map((e) => `${e.docId}\u0000${e.page}\u0000${e.start}\u0000${e.end}`);
}

const EMPTY_GRAPH: Graph = {
  nodes: [],
  links: [],
  dropped: { nodesNoEvidence: 0, linksNoEvidence: 0, linksDangling: 0 }
};

function buildLegend(): HTMLElement {
  const legend = el('div', { class: 'graph-legend', 'data-testid': 'graph-legend', 'aria-label': 'Graph legend' });

  const shapes = el('div', { class: 'legend-group' });
  shapes.append(
    el('span', { class: 'legend-title' }, 'Nodes:'),
    el('span', { class: 'legend-item' }, '● Person'),
    el('span', { class: 'legend-item' }, '■ Organization'),
    el('span', { class: 'legend-item' }, 'Size = mentions'),
    el('span', { class: 'legend-item legend-ghost' }, '◌? Ghost (uncertain merge)')
  );

  const routes = el('div', { class: 'legend-group' });
  routes.append(
    el('span', { class: 'legend-title' }, 'Route:'),
    el('span', { class: 'legend-badge on-device' }, 'on-device'),
    el('span', { class: 'legend-badge cloud' }, 'cloud'),
    el('span', { class: 'legend-badge mixed' }, 'on-device + cloud')
  );

  const edges = el('div', { class: 'legend-group legend-edges' });
  edges.append(el('span', { class: 'legend-title' }, 'Edges:'));
  const shownLabels: RelationLabel[] = [
    'employed-by',
    'member-of',
    'family',
    'business-partner',
    'met-with',
    'communicated-with',
    'mentioned-together'
  ];
  for (const label of shownLabels) {
    const st = EDGE_STYLES[label];
    const item = el('span', { class: 'legend-item' });
    const swatch = document.createElementNS(SVG_NS, 'svg');
    swatch.setAttribute('width', '22');
    swatch.setAttribute('height', '10');
    swatch.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', '0');
    line.setAttribute('y1', '5');
    line.setAttribute('x2', '22');
    line.setAttribute('y2', '5');
    line.setAttribute('stroke', st.color);
    line.setAttribute('stroke-width', String(st.strokeWidth));
    if (st.strokeDasharray) line.setAttribute('stroke-dasharray', st.strokeDasharray);
    swatch.append(line);
    item.append(swatch, document.createTextNode(` ${label}`));
    edges.append(item);
  }

  legend.append(shapes, routes, edges);
  return legend;
}

export function createGraphView(container: HTMLElement, options: GraphViewOptions = {}): GraphViewHandle {
  const svgMaxNodes = options.svgMaxNodes ?? SVG_MAX_NODES;
  let thresholds: MergeThresholds = options.thresholds ?? {
    mergeAutoThreshold: DEFAULTS.mergeAutoThreshold,
    mergeGhostThreshold: DEFAULTS.mergeGhostThreshold
  };
  let rawGraph: Graph = EMPTY_GRAPH;
  let filter: GraphFilter = {
    query: DEFAULT_GRAPH_FILTER.query,
    types: new Set(DEFAULT_GRAPH_FILTER.types),
    minMentions: DEFAULT_GRAPH_FILTER.minMentions
  };
  let selectedNodeId: string | null = null;
  let selectedLinkId: string | null = null;
  let useCanvas = false;
  let currentTransform: ZoomTransform = zoomIdentity;
  let rafId: number | null = null;
  let destroyed = false;

  // Position cache across incremental updates (also indexed by evidence anchor for T21 id shifts).
  const posById = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  const posByAnchor = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  let simNodes: SimNode[] = [];
  let simLinks: SimLink[] = [];
  let lastStructureKey = '';

  const wrapper = el('div', { class: 'graph-view', 'data-testid': 'graph-view' });

  // Controls toolbar (R8.3)
  const toolbar = el('div', { class: 'graph-toolbar controls' });
  const searchInput = el('input', {
    type: 'search',
    placeholder: 'Search entities…',
    'aria-label': 'Search entities by name',
    'data-testid': 'graph-search'
  });
  const personLabel = el('label', { class: 'graph-filter-check' });
  const personCb = el('input', { type: 'checkbox', checked: '', 'data-testid': 'filter-person' });
  personLabel.append(personCb, document.createTextNode(' Person'));

  const orgLabel = el('label', { class: 'graph-filter-check' });
  const orgCb = el('input', { type: 'checkbox', checked: '', 'data-testid': 'filter-org' });
  orgLabel.append(orgCb, document.createTextNode(' Org'));

  const minLabel = el('label', { class: 'graph-filter-min' }, 'Min mentions ');
  const minInput = el('input', {
    type: 'number',
    min: '1',
    value: '1',
    'aria-label': 'Minimum mention count',
    'data-testid': 'filter-min-mentions'
  });
  minLabel.append(minInput);

  const resetBtn = el('button', { type: 'button', 'data-testid': 'btn-graph-reset' }, 'Reset view');
  const summary = el('span', { class: 'meta graph-summary', 'data-testid': 'graph-summary', role: 'status' }, '0 nodes · 0 links');
  toolbar.append(searchInput, personLabel, orgLabel, minLabel, resetBtn, summary);

  // Stage holding SVG + optional Canvas fallback
  const stage = el('div', { class: 'graph-stage' });
  const emptyMsg = el('p', { class: 'meta graph-empty', 'data-testid': 'graph-empty' }, 'No entities yet. Open a PDF and Summon to grow the network.');

  const svgEl = document.createElementNS(SVG_NS, 'svg');
  svgEl.setAttribute('class', 'graph-svg');
  svgEl.setAttribute('data-testid', 'graph-svg');
  svgEl.setAttribute('viewBox', `0 0 ${VIEW_W} ${VIEW_H}`);
  svgEl.setAttribute('role', 'img');
  svgEl.setAttribute('aria-label', 'Entity and relation network graph');

  const defs = document.createElementNS(SVG_NS, 'defs');
  const marker = document.createElementNS(SVG_NS, 'marker');
  marker.setAttribute('id', 'seance-arrow');
  marker.setAttribute('viewBox', '0 -4 8 8');
  marker.setAttribute('refX', '14');
  marker.setAttribute('refY', '0');
  marker.setAttribute('markerWidth', '6');
  marker.setAttribute('markerHeight', '6');
  marker.setAttribute('orient', 'auto');
  const arrowPath = document.createElementNS(SVG_NS, 'path');
  arrowPath.setAttribute('d', 'M0,-4L8,0L0,4Z');
  arrowPath.setAttribute('fill', '#c9b893');
  marker.append(arrowPath);
  defs.append(marker);
  svgEl.append(defs);

  const viewportG = document.createElementNS(SVG_NS, 'g');
  viewportG.setAttribute('class', 'graph-viewport');
  const linksG = document.createElementNS(SVG_NS, 'g');
  linksG.setAttribute('class', 'graph-links');
  const nodesG = document.createElementNS(SVG_NS, 'g');
  nodesG.setAttribute('class', 'graph-nodes');
  viewportG.append(linksG, nodesG);
  svgEl.append(viewportG);

  const canvasEl = el('canvas', {
    class: 'graph-canvas',
    'data-testid': 'graph-canvas',
    width: String(VIEW_W),
    height: String(VIEW_H),
    hidden: ''
  });

  stage.append(svgEl, canvasEl, emptyMsg);
  const legend = buildLegend();
  wrapper.append(toolbar, stage, legend);
  container.append(wrapper);

  // D3 Zoom behavior (R8.3)
  const svgSel = select(svgEl);
  const viewportSel = select(viewportG);
  const linksSel = select(linksG);
  const nodesSel = select(nodesG);

  const zoomBehavior = zoom<SVGSVGElement, unknown>()
    .scaleExtent([0.25, 4])
    .on('zoom', (event) => {
      currentTransform = event.transform;
      viewportSel.attr('transform', event.transform.toString());
    });
  svgSel.call(zoomBehavior);

  const canvasZoom = zoom<HTMLCanvasElement, unknown>()
    .scaleExtent([0.25, 4])
    .on('zoom', (event) => {
      currentTransform = event.transform;
      scheduleDraw();
    });
  select(canvasEl).call(canvasZoom);

  // D3 Force Simulation (R8.1)
  const linkForce = forceLink<SimNode, SimLink>([])
    .id((d) => d.id)
    .distance(110);

  const simulation: Simulation<SimNode, SimLink> = forceSimulation<SimNode>([])
    .force('link', linkForce)
    .force('charge', forceManyBody<SimNode>().strength(-260))
    .force('center', forceCenter<SimNode>(VIEW_W / 2, VIEW_H / 2))
    .force('collide', forceCollide<SimNode>().radius((d) => d.r + 12).iterations(2))
    .alphaDecay(0.04)
    .on('tick', () => {
      for (const n of simNodes) {
        if (n.x !== undefined && n.y !== undefined) {
          const pos = { x: n.x, y: n.y, vx: n.vx ?? 0, vy: n.vy ?? 0 };
          posById.set(n.id, pos);
          for (const k of evidenceKeys(n.data)) posByAnchor.set(k, pos);
        }
      }
      scheduleDraw();
    });

  // D3 Drag behavior (R8.3)
  const dragBehavior = drag<SVGGElement, SimNode>()
    .on('start', (event: D3DragEvent<SVGGElement, SimNode, SimNode>, d: SimNode) => {
      if (!event.active) simulation.alphaTarget(0.25).restart();
      d.fx = d.x ?? VIEW_W / 2;
      d.fy = d.y ?? VIEW_H / 2;
    })
    .on('drag', (event: D3DragEvent<SVGGElement, SimNode, SimNode>, d: SimNode) => {
      d.fx = event.x;
      d.fy = event.y;
    })
    .on('end', (event: D3DragEvent<SVGGElement, SimNode, SimNode>, d: SimNode) => {
      if (!event.active) simulation.alphaTarget(0);
      d.fx = null;
      d.fy = null;
    });

  function scheduleDraw(): void {
    if (destroyed || rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (destroyed) return;
      if (useCanvas) drawCanvas();
      else updateSvgPositions();
    });
  }

  function updateSvgPositions(): void {
    linksSel.selectAll<SVGGElement, SimLink>('g.graph-link').each(function (d) {
      const s = typeof d.source === 'object' ? d.source : undefined;
      const t = typeof d.target === 'object' ? d.target : undefined;
      const x1 = s?.x ?? VIEW_W / 2;
      const y1 = s?.y ?? VIEW_H / 2;
      const x2 = t?.x ?? VIEW_W / 2;
      const y2 = t?.y ?? VIEW_H / 2;
      const g = select(this);
      g.select<SVGLineElement>('line').attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2);
      g.select<SVGTextElement>('text.link-badge')
        .attr('x', (x1 + x2) / 2)
        .attr('y', (y1 + y2) / 2 - 4);
    });

    nodesSel.selectAll<SVGGElement, SimNode>('g.graph-node').attr('transform', (d) => {
      const x = d.x ?? VIEW_W / 2;
      const y = d.y ?? VIEW_H / 2;
      return `translate(${x.toFixed(1)},${y.toFixed(1)})`;
    });
  }

  function drawCanvas(): void {
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.clearRect(0, 0, VIEW_W, VIEW_H);
    ctx.translate(currentTransform.x, currentTransform.y);
    ctx.scale(currentTransform.k, currentTransform.k);

    for (const l of simLinks) {
      const s = typeof l.source === 'object' ? l.source : undefined;
      const t = typeof l.target === 'object' ? l.target : undefined;
      if (!s || !t || s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) continue;
      const st = edgeStyle(l.data.label);
      ctx.save();
      ctx.strokeStyle = l.id === selectedLinkId ? '#fff2cc' : st.color;
      ctx.lineWidth = l.id === selectedLinkId ? st.strokeWidth + 1.5 : st.strokeWidth;
      ctx.setLineDash(st.strokeDasharray ? st.strokeDasharray.split(' ').map(Number) : []);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(t.x, t.y);
      ctx.stroke();
      ctx.restore();
    }

    for (const n of simNodes) {
      const x = n.x ?? VIEW_W / 2;
      const y = n.y ?? VIEW_H / 2;
      const opacity = nodeOpacity(n.data, thresholds);
      const isGhost = n.data.status === 'ghost';
      const isSelected = n.id === selectedNodeId;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.fillStyle = n.data.type === 'person' ? '#3a2d21' : '#26323a';
      ctx.strokeStyle = isSelected ? '#fff2cc' : '#e0b25a';
      ctx.lineWidth = isSelected ? 3 : 2;
      ctx.setLineDash(isGhost ? [5, 3] : []);
      ctx.beginPath();
      if (n.data.type === 'person') {
        ctx.arc(x, y, n.r, 0, Math.PI * 2);
      } else {
        ctx.rect(x - n.r, y - n.r, n.r * 2, n.r * 2);
      }
      ctx.fill();
      ctx.stroke();
      if (isGhost) {
        ctx.setLineDash([]);
        ctx.fillStyle = '#efe3c8';
        ctx.font = 'bold 12px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('?', x, y);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#efe3c8';
      ctx.font = '11px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText(n.data.label, x, y + n.r + 12);
      ctx.restore();
    }
    ctx.restore();
  }

  function renderSvgElements(): void {
    // Links
    const linkJoin = linksSel
      .selectAll<SVGGElement, SimLink>('g.graph-link')
      .data(simLinks, (d) => d.id)
      .join((enter) => {
        const g = enter.append('g').attr('class', 'graph-link').attr('data-testid', 'graph-link');
        g.append('line').attr('class', 'link-line');
        g.append('text').attr('class', 'link-badge').attr('text-anchor', 'middle');
        return g;
      });

    linkJoin
      .attr('data-link-id', (d) => d.id)
      .attr('data-label', (d) => d.data.label)
      .attr('data-route', (d) => d.data.route)
      .classed('selected', (d) => d.id === selectedLinkId)
      .on('click', (_ev, d) => {
        selectedLinkId = d.id;
        selectedNodeId = null;
        renderSelectionClasses();
        options.onSelectLink?.(d.data);
      });

    linkJoin.each(function (d) {
      const st = edgeStyle(d.data.label);
      const g = select(this);
      g.select<SVGLineElement>('line.link-line')
        .attr('stroke', st.color)
        .attr('stroke-width', Math.min(4.5, st.strokeWidth + Math.log2(Math.max(1, d.data.evidenceCount)) * 0.5))
        .attr('stroke-dasharray', st.strokeDasharray || null)
        .attr('marker-end', d.data.directed ? 'url(#seance-arrow)' : null);
      g.select<SVGTextElement>('text.link-badge')
        .text(`${d.data.label} · ${routeBadgeLabel(d.data.route)}`);
    });

    // Nodes
    const nodeJoin = nodesSel
      .selectAll<SVGGElement, SimNode>('g.graph-node')
      .data(simNodes, (d) => d.id)
      .join((enter) => {
        const g = enter
          .append('g')
          .attr('class', 'graph-node')
          .attr('data-testid', 'graph-node')
          .attr('tabindex', '0')
          .attr('role', 'button');
        g.append('g').attr('class', 'node-shape');
        g.append('text').attr('class', 'node-ghost-mark').attr('text-anchor', 'middle').attr('dy', '0.35em');
        g.append('text').attr('class', 'node-label').attr('text-anchor', 'middle');
        g.append('text')
          .attr('class', 'node-route-badge')
          .attr('data-testid', 'node-route-badge')
          .attr('text-anchor', 'middle');
        return g;
      });

    nodeJoin
      .attr('data-node-id', (d) => d.id)
      .attr('data-type', (d) => d.data.type)
      .attr('data-status', (d) => d.data.status)
      .attr('data-route', (d) => d.data.route)
      .attr('data-mentions', (d) => d.data.mentions)
      .attr('aria-label', (d) => `${d.data.label} (${d.data.type}, ${d.data.status}, ${d.data.mentions} mentions, ${routeBadgeLabel(d.data.route)})`)
      .classed('solid', (d) => d.data.status === 'solid')
      .classed('ghost', (d) => d.data.status === 'ghost')
      .classed('selected', (d) => d.id === selectedNodeId)
      .on('click', (_ev, d) => {
        selectedNodeId = d.id;
        selectedLinkId = null;
        renderSelectionClasses();
        options.onSelectNode?.(d.data);
      })
      .on('keydown', (ev, d) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          selectedNodeId = d.id;
          selectedLinkId = null;
          renderSelectionClasses();
          options.onSelectNode?.(d.data);
        }
      });

    nodeJoin.call(dragBehavior);

    nodeJoin.each(function (d) {
      const g = select(this);
      const isGhost = d.data.status === 'ghost';
      const opacity = nodeOpacity(d.data, thresholds);
      const shapeG = g.select<SVGGElement>('g.node-shape');
      const shapeNode = shapeG.node();
      if (shapeNode) {
        shapeNode.replaceChildren();
        // Outer ghost dashed ring (R7.4)
        if (isGhost) {
          if (d.data.type === 'person') {
            const ring = document.createElementNS(SVG_NS, 'circle');
            ring.setAttribute('class', 'ghost-ring');
            ring.setAttribute('r', String(d.r + 4));
            ring.setAttribute('fill', 'none');
            ring.setAttribute('stroke', '#c9b893');
            ring.setAttribute('stroke-width', '1.5');
            ring.setAttribute('stroke-dasharray', '5 3');
            shapeNode.append(ring);
          } else {
            const pad = d.r + 4;
            const ring = document.createElementNS(SVG_NS, 'rect');
            ring.setAttribute('class', 'ghost-ring');
            ring.setAttribute('x', String(-pad));
            ring.setAttribute('y', String(-pad));
            ring.setAttribute('width', String(pad * 2));
            ring.setAttribute('height', String(pad * 2));
            ring.setAttribute('rx', '4');
            ring.setAttribute('fill', 'none');
            ring.setAttribute('stroke', '#c9b893');
            ring.setAttribute('stroke-width', '1.5');
            ring.setAttribute('stroke-dasharray', '5 3');
            shapeNode.append(ring);
          }
        }
        // Main shape: circle = person, square = org (R8.2)
        if (d.data.type === 'person') {
          const c = document.createElementNS(SVG_NS, 'circle');
          c.setAttribute('class', 'node-body');
          c.setAttribute('r', String(d.r));
          c.setAttribute('opacity', String(opacity));
          if (isGhost) c.setAttribute('stroke-dasharray', '5 3');
          shapeNode.append(c);
        } else {
          const rect = document.createElementNS(SVG_NS, 'rect');
          rect.setAttribute('class', 'node-body');
          rect.setAttribute('x', String(-d.r));
          rect.setAttribute('y', String(-d.r));
          rect.setAttribute('width', String(d.r * 2));
          rect.setAttribute('height', String(d.r * 2));
          rect.setAttribute('rx', '3');
          rect.setAttribute('opacity', String(opacity));
          if (isGhost) rect.setAttribute('stroke-dasharray', '5 3');
          shapeNode.append(rect);
        }
      }

      g.select<SVGTextElement>('text.node-ghost-mark').text(isGhost ? '?' : '');
      g.select<SVGTextElement>('text.node-label')
        .attr('y', d.r + 14)
        .text(d.data.label);
      g.select<SVGTextElement>('text.node-route-badge')
        .attr('y', d.r + 26)
        .attr('class', `node-route-badge route-${d.data.route}`)
        .text(routeBadgeLabel(d.data.route));
    });

    updateSvgPositions();
  }

  function renderSelectionClasses(): void {
    if (useCanvas) {
      scheduleDraw();
      return;
    }
    nodesSel.selectAll<SVGGElement, SimNode>('g.graph-node').classed('selected', (d) => d.id === selectedNodeId);
    linksSel.selectAll<SVGGElement, SimLink>('g.graph-link').classed('selected', (d) => d.id === selectedLinkId);
  }

  function applyAndRender(): void {
    const filtered = filterGraph(rawGraph, filter);
    useCanvas = shouldUseCanvas(filtered.nodes.length, svgMaxNodes);
    svgEl.toggleAttribute('hidden', useCanvas);
    canvasEl.toggleAttribute('hidden', !useCanvas);
    emptyMsg.toggleAttribute('hidden', filtered.nodes.length > 0);
    if (rawGraph.nodes.length > 0 && filtered.nodes.length === 0) {
      emptyMsg.textContent = 'No entities match the current search or filters.';
    } else if (rawGraph.nodes.length === 0) {
      emptyMsg.textContent = 'No entities yet. Open a PDF and Summon to grow the network.';
    }

    summary.textContent =
      filtered.nodes.length === rawGraph.nodes.length
        ? `${filtered.nodes.length} nodes · ${filtered.links.length} links`
        : `${filtered.nodes.length} / ${rawGraph.nodes.length} nodes · ${filtered.links.length} links`;

    // Build simulation nodes preserving positions across incremental updates.
    simNodes = filtered.nodes.map((node, i) => {
      let prev = posById.get(node.id);
      if (!prev) {
        for (const k of evidenceKeys(node)) {
          prev = posByAnchor.get(k);
          if (prev) break;
        }
      }
      const angle = (i * 2.39996) % (Math.PI * 2);
      const dist = 40 + (i % 5) * 18;
      return {
        id: node.id,
        data: node,
        r: nodeRadius(node.mentions),
        x: prev ? prev.x : VIEW_W / 2 + Math.cos(angle) * dist,
        y: prev ? prev.y : VIEW_H / 2 + Math.sin(angle) * dist,
        vx: prev ? prev.vx : 0,
        vy: prev ? prev.vy : 0
      };
    });

    simLinks = filtered.links.map((link) => ({
      id: link.id,
      source: link.source,
      target: link.target,
      data: link
    }));

    const structureKey =
      simNodes.map((n) => `${n.id}:${n.data.mentions}:${n.data.status}`).join('|') +
      '#' +
      simLinks.map((l) => l.id).join('|');

    simulation.nodes(simNodes);
    const lf = simulation.force<ForceLink<SimNode, SimLink>>('link');
    lf?.links(simLinks);

    if (!useCanvas) renderSvgElements();

    if (simNodes.length > 0 && structureKey !== lastStructureKey) {
      lastStructureKey = structureKey;
      // Run a few synchronous ticks so initial layout is immediately legible (and testable in jsdom/e2e).
      simulation.alpha(0.45);
      simulation.tick(12);
      if (useCanvas) drawCanvas();
      else updateSvgPositions();
      simulation.restart();
    } else if (simNodes.length === 0) {
      lastStructureKey = '';
      simulation.stop();
      if (useCanvas) drawCanvas();
    }
  }

  // Canvas hit-testing for node clicks
  canvasEl.addEventListener('click', (ev) => {
    if (!useCanvas) return;
    const rect = canvasEl.getBoundingClientRect();
    const scaleX = VIEW_W / (rect.width || VIEW_W);
    const scaleY = VIEW_H / (rect.height || VIEW_H);
    const [mx, my] = currentTransform.invert([
      (ev.clientX - rect.left) * scaleX,
      (ev.clientY - rect.top) * scaleY
    ]);
    for (let i = simNodes.length - 1; i >= 0; i--) {
      const n = simNodes[i];
      if (!n || n.x === undefined || n.y === undefined) continue;
      const dx = mx - n.x;
      const dy = my - n.y;
      if (dx * dx + dy * dy <= (n.r + 4) * (n.r + 4)) {
        selectedNodeId = n.id;
        selectedLinkId = null;
        scheduleDraw();
        options.onSelectNode?.(n.data);
        return;
      }
    }
  });

  // Wire filter controls (R8.3)
  const syncFilterFromInputs = (): void => {
    const types = new Set<EntityType>();
    if (personCb.checked) types.add('person');
    if (orgCb.checked) types.add('org');
    const parsedMin = Number.parseInt(minInput.value, 10);
    filter = {
      query: searchInput.value,
      types,
      minMentions: Number.isFinite(parsedMin) && parsedMin >= 1 ? parsedMin : 1
    };
    applyAndRender();
  };

  searchInput.addEventListener('input', syncFilterFromInputs);
  personCb.addEventListener('change', syncFilterFromInputs);
  orgCb.addEventListener('change', syncFilterFromInputs);
  minInput.addEventListener('input', syncFilterFromInputs);
  resetBtn.addEventListener('click', () => {
    currentTransform = zoomIdentity;
    if (useCanvas) {
      select(canvasEl).call(canvasZoom.transform, zoomIdentity);
      scheduleDraw();
    } else {
      svgSel.call(zoomBehavior.transform, zoomIdentity);
    }
  });

  return {
    update(graph: Graph): void {
      rawGraph = graph;
      applyAndRender();
    },
    setThresholds(next: MergeThresholds): void {
      thresholds = { ...next };
      if (useCanvas) scheduleDraw();
      else renderSvgElements();
    },
    setFilter(patch: Partial<GraphFilter>): void {
      filter = {
        query: patch.query ?? filter.query,
        types: patch.types ? new Set(patch.types) : filter.types,
        minMentions: patch.minMentions ?? filter.minMentions
      };
      searchInput.value = filter.query;
      personCb.checked = filter.types.has('person');
      orgCb.checked = filter.types.has('org');
      minInput.value = String(filter.minMentions);
      applyAndRender();
    },
    selectNode(nodeId: string | null): void {
      selectedNodeId = nodeId;
      if (nodeId !== null) selectedLinkId = null;
      renderSelectionClasses();
    },
    selectLink(linkId: string | null): void {
      selectedLinkId = linkId;
      if (linkId !== null) selectedNodeId = null;
      renderSelectionClasses();
    },
    getVisibleCounts(): { nodes: number; links: number; totalNodes: number; totalLinks: number } {
      return {
        nodes: simNodes.length,
        links: simLinks.length,
        totalNodes: rawGraph.nodes.length,
        totalLinks: rawGraph.links.length
      };
    },
    destroy(): void {
      destroyed = true;
      simulation.stop();
      if (rafId !== null) cancelAnimationFrame(rafId);
      wrapper.remove();
    }
  };
}
