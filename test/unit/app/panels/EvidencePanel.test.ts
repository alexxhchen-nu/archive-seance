// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEvidencePanel } from '../../../../src/app/panels/EvidencePanel';
import type { GraphLink, GraphNode } from '../../../../src/graph/toGraph';

const node: GraphNode = {
  id: 'n:person:oswin hale',
  entityId: 'e1',
  type: 'person',
  label: 'Dr. Oswin Hale',
  mentions: 2,
  status: 'solid',
  confidence: 1,
  evidence: [
    { docId: 'd1', page: 1, start: 0, end: 20, quote: 'Dr. Oswin Hale opened.' },
    { docId: 'd1', page: 3, start: 5, end: 28, quote: 'Dr. Oswin Hale closed.' }
  ],
  evidenceCount: 2,
  routes: ['on_device'],
  route: 'on_device'
};

const link: GraphLink = {
  id: 'l:employed-by:n1>n2',
  source: 'n1',
  target: 'n2',
  label: 'employed-by',
  directed: true,
  evidence: [{ docId: 'd1', page: 2, start: 0, end: 25, quote: 'Hale works for Harbor Board.' }],
  evidenceCount: 1,
  routes: ['in_cloud'],
  route: 'in_cloud'
};

describe('EvidencePanel (T24)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('lists node evidence items, tracks active item, and invokes onSelectEvidence on click', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const onSelectEvidence = vi.fn();
    const panel = createEvidencePanel(root, { onSelectEvidence });

    panel.showNode(node, 0);
    expect(root.querySelector('[data-testid="evidence-header"]')?.textContent).toContain('Dr. Oswin Hale');
    const items = root.querySelectorAll<HTMLButtonElement>('[data-testid="evidence-item"]');
    expect(items.length).toBe(2);
    expect(items[0]?.classList.contains('active')).toBe(true);
    expect(items[1]?.classList.contains('active')).toBe(false);

    items[1]?.click();
    expect(onSelectEvidence).toHaveBeenCalledWith(node.evidence[1], 1);
    expect(items[0]?.classList.contains('active')).toBe(false);
    expect(items[1]?.classList.contains('active')).toBe(true);

    panel.showLink(link, { sourceLabel: 'Dr. Oswin Hale', targetLabel: 'Harbor Board' }, 0);
    expect(root.querySelector('[data-testid="evidence-header"]')?.textContent).toContain('employed-by');
    expect(root.querySelectorAll('[data-testid="evidence-item"]').length).toBe(1);

    panel.clear();
    expect(root.querySelectorAll('[data-testid="evidence-item"]').length).toBe(0);
  });
});
