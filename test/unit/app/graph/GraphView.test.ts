// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGraphView } from '../../../../src/app/graph/GraphView';
import type { Graph, GraphLink, GraphNode } from '../../../../src/graph/toGraph';

const ev = [{ docId: 'd1', page: 1, start: 0, end: 15, quote: 'Edith Marlow met' }];

function makeGraph(nodes: GraphNode[], links: GraphLink[] = []): Graph {
  return { nodes, links, dropped: { nodesNoEvidence: 0, linksNoEvidence: 0, linksDangling: 0 } };
}

const personSolid: GraphNode = {
  id: 'n:person:oswin hale',
  entityId: 'e1',
  type: 'person',
  label: 'Dr. Oswin Hale',
  mentions: 4,
  status: 'solid',
  confidence: 1,
  evidence: ev,
  evidenceCount: 1,
  routes: ['on_device'],
  route: 'on_device'
};

const personGhost: GraphNode = {
  id: 'n:person:e marlow',
  entityId: 'e2',
  type: 'person',
  label: 'Edith Marlow',
  mentions: 2,
  status: 'ghost',
  confidence: 0.77,
  evidence: [{ docId: 'd1', page: 2, start: 0, end: 12, quote: 'E. Marlow said' }],
  evidenceCount: 1,
  routes: ['on_device', 'in_cloud'],
  route: 'mixed'
};

const orgSolid: GraphNode = {
  id: 'n:org:harbor board',
  entityId: 'e3',
  type: 'org',
  label: 'Harbor Board',
  mentions: 1,
  status: 'solid',
  confidence: 0.97,
  evidence: [{ docId: 'd1', page: 1, start: 20, end: 32, quote: 'Harbor Board' }],
  evidenceCount: 1,
  routes: ['in_cloud'],
  route: 'in_cloud'
};

const sampleLink: GraphLink = {
  id: 'l:employed-by:n:person:oswin hale>n:org:harbor board',
  source: personSolid.id,
  target: orgSolid.id,
  label: 'employed-by',
  directed: true,
  evidence: ev,
  evidenceCount: 1,
  routes: ['on_device'],
  route: 'on_device'
};

describe('GraphView (T22)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders person=circle, org=rect, ghost dashed ring + opacity + ?, route badges, and legend', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const view = createGraphView(root);
    view.update(makeGraph([personSolid, personGhost, orgSolid], [sampleLink]));

    const nodes = root.querySelectorAll('[data-testid="graph-node"]');
    expect(nodes.length).toBe(3);

    const solidEl = root.querySelector(`[data-node-id="${personSolid.id}"]`)!;
    expect(solidEl.querySelector('circle.node-body')).not.toBeNull();
    expect(solidEl.querySelector('.ghost-ring')).toBeNull();
    expect(solidEl.querySelector('.node-body')?.getAttribute('opacity')).toBe('1');
    expect(solidEl.querySelector('[data-testid="node-route-badge"]')?.textContent).toBe('on-device');

    const ghostEl = root.querySelector(`[data-node-id="${personGhost.id}"]`)!;
    expect(ghostEl.classList.contains('ghost')).toBe(true);
    expect(ghostEl.querySelector('.ghost-ring')?.getAttribute('stroke-dasharray')).toBe('5 3');
    const ghostOp = Number(ghostEl.querySelector('.node-body')?.getAttribute('opacity'));
    expect(ghostOp).toBeGreaterThan(0.25);
    expect(ghostOp).toBeLessThan(0.75);
    expect(ghostEl.querySelector('.node-ghost-mark')?.textContent).toBe('?');
    expect(ghostEl.querySelector('[data-testid="node-route-badge"]')?.textContent).toBe('on-device + cloud');

    const orgEl = root.querySelector(`[data-node-id="${orgSolid.id}"]`)!;
    expect(orgEl.querySelector('rect.node-body')).not.toBeNull();
    expect(orgEl.querySelector('[data-testid="node-route-badge"]')?.textContent).toBe('cloud');

    // Larger mention count -> larger radius
    const rSolid = Number(solidEl.querySelector('circle.node-body')?.getAttribute('r'));
    const rGhost = Number(ghostEl.querySelector('circle.node-body')?.getAttribute('r'));
    expect(rSolid).toBeGreaterThan(rGhost);

    // Link + legend
    const linkEl = root.querySelector('[data-testid="graph-link"]');
    expect(linkEl).not.toBeNull();
    expect(linkEl?.getAttribute('data-label')).toBe('employed-by');
    expect(root.querySelector('[data-testid="graph-legend"]')?.textContent).toContain('Person');
    expect(root.querySelector('[data-testid="graph-legend"]')?.textContent).toContain('Organization');

    view.destroy();
  });

  it('supports search, type filter, and minMentions filter via UI inputs (R8.3)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const view = createGraphView(root);
    view.update(makeGraph([personSolid, personGhost, orgSolid], [sampleLink]));

    const search = root.querySelector<HTMLInputElement>('[data-testid="graph-search"]')!;
    search.value = 'harbor';
    search.dispatchEvent(new Event('input'));
    expect(view.getVisibleCounts().nodes).toBe(1);
    expect(root.querySelectorAll('[data-testid="graph-node"]').length).toBe(1);

    search.value = '';
    search.dispatchEvent(new Event('input'));
    expect(view.getVisibleCounts().nodes).toBe(3);

    const orgCb = root.querySelector<HTMLInputElement>('[data-testid="filter-org"]')!;
    orgCb.checked = false;
    orgCb.dispatchEvent(new Event('change'));
    expect(view.getVisibleCounts().nodes).toBe(2);
    expect(view.getVisibleCounts().links).toBe(0);

    orgCb.checked = true;
    orgCb.dispatchEvent(new Event('change'));
    const minInput = root.querySelector<HTMLInputElement>('[data-testid="filter-min-mentions"]')!;
    minInput.value = '3';
    minInput.dispatchEvent(new Event('input'));
    expect(view.getVisibleCounts().nodes).toBe(1);

    view.destroy();
  });

  it('grows incrementally across chunk updates and invokes selection callbacks (R8.7)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const onSelectNode = vi.fn();
    const onSelectLink = vi.fn();
    const view = createGraphView(root, { onSelectNode, onSelectLink });

    view.update(makeGraph([personSolid]));
    expect(root.querySelectorAll('[data-testid="graph-node"]').length).toBe(1);

    view.update(makeGraph([personSolid, orgSolid], [sampleLink]));
    expect(root.querySelectorAll('[data-testid="graph-node"]').length).toBe(2);
    expect(root.querySelectorAll('[data-testid="graph-link"]').length).toBe(1);

    const nodeEl = root.querySelector<SVGGElement>(`[data-node-id="${personSolid.id}"]`)!;
    nodeEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSelectNode).toHaveBeenCalledWith(personSolid);
    expect(nodeEl.classList.contains('selected')).toBe(true);

    const linkEl = root.querySelector<SVGGElement>('[data-testid="graph-link"]')!;
    linkEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSelectLink).toHaveBeenCalledWith(sampleLink);
    expect(linkEl.classList.contains('selected')).toBe(true);

    view.destroy();
  });

  it('switches to canvas mode when nodes exceed svgMaxNodes (R8.1)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const view = createGraphView(root, { svgMaxNodes: 2 });
    view.update(makeGraph([personSolid, personGhost, orgSolid], [sampleLink]));

    const svg = root.querySelector('[data-testid="graph-svg"]')!;
    const canvas = root.querySelector('[data-testid="graph-canvas"]')!;
    expect(svg.hasAttribute('hidden')).toBe(true);
    expect(canvas.hasAttribute('hidden')).toBe(false);

    view.destroy();
  });
});
