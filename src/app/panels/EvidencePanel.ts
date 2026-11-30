import { routeBadgeLabel } from '../../graph/graphViewModel';
import type { EvidenceRef, GraphLink, GraphNode } from '../../graph/toGraph';

export interface EvidencePanelOptions {
  onSelectEvidence: (ev: EvidenceRef, index: number) => void;
}

export interface EvidencePanelHandle {
  showNode(node: GraphNode, activeIndex?: number): void;
  showLink(link: GraphLink, endpoints?: { sourceLabel?: string; targetLabel?: string }, activeIndex?: number): void;
  clear(): void;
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

/**
 * T24 Evidence panel (R9.1–R9.3): displays stored evidence passages for the selected node or edge
 * and lets the user click any passage to jump and highlight it in PdfViewer.
 */
export function createEvidencePanel(container: HTMLElement, options: EvidencePanelOptions): EvidencePanelHandle {
  const wrapper = el('div', { class: 'evidence-panel', 'data-testid': 'evidence-panel' });
  const header = el('p', { class: 'evidence-header', 'data-testid': 'evidence-header' }, 'Click a node or edge in the network to inspect its source passages.');
  const list = el('ul', { class: 'evidence-list', 'data-testid': 'evidence-list' });
  wrapper.append(header, list);
  container.append(wrapper);

  let currentItems: EvidenceRef[] = [];
  let activeIdx = -1;

  function renderItems(items: readonly EvidenceRef[], activeIndex: number): void {
    currentItems = [...items];
    activeIdx = activeIndex;
    list.replaceChildren();
    items.forEach((ev, idx) => {
      const li = el('li');
      const btn = el(
        'button',
        {
          type: 'button',
          class: `evidence-item${idx === activeIdx ? ' active' : ''}`,
          'data-testid': 'evidence-item',
          'data-page': String(ev.page),
          'data-index': String(idx),
          ...(idx === activeIdx ? { 'aria-current': 'true' } : {})
        },
        `p. ${ev.page}: “${ev.quote}”`
      );
      btn.addEventListener('click', () => {
        activeIdx = idx;
        renderActiveState();
        const chosen = currentItems[idx];
        if (chosen) options.onSelectEvidence(chosen, idx);
      });
      li.append(btn);
      list.append(li);
    });
  }

  function renderActiveState(): void {
    const buttons = list.querySelectorAll<HTMLButtonElement>('button.evidence-item');
    buttons.forEach((btn, idx) => {
      const isActive = idx === activeIdx;
      btn.classList.toggle('active', isActive);
      if (isActive) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
  }

  return {
    showNode(node: GraphNode, activeIndex = 0): void {
      header.textContent = `${node.label} (${node.type} · ${node.status} · ${routeBadgeLabel(node.route)} · ${node.evidenceCount} evidence)`;
      renderItems(node.evidence, node.evidence.length > 0 ? activeIndex : -1);
    },
    showLink(link: GraphLink, endpoints?: { sourceLabel?: string; targetLabel?: string }, activeIndex = 0): void {
      const src = endpoints?.sourceLabel ?? link.source;
      const dst = endpoints?.targetLabel ?? link.target;
      const arrow = link.directed ? '→' : '↔';
      header.textContent = `${src} ${arrow} ${dst} · ${link.label} (${routeBadgeLabel(link.route)} · ${link.evidenceCount} evidence)`;
      renderItems(link.evidence, link.evidence.length > 0 ? activeIndex : -1);
    },
    clear(): void {
      header.textContent = 'Click a node or edge in the network to inspect its source passages.';
      currentItems = [];
      activeIdx = -1;
      list.replaceChildren();
    }
  };
}
