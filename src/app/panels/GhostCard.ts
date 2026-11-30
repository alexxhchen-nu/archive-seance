import type { ConfigSource } from '../../config/remoteConfig';
import type { MergeThresholds } from '../../graph/confidence';
import { candidateKey } from '../../graph/merge';
import type { Entity, Mention } from '../../types';

export interface GhostCardContext {
  docId: string;
  entity: Entity;
  mentions: readonly Mention[];
  thresholds: MergeThresholds;
  thresholdSource: ConfigSource;
}

export interface GhostCardOptions {
  onDecision: (action: 'confirmed' | 'split' | 'unsure', ctx: {
    docId: string;
    aMentionKey: string;
    bMentionKey: string;
  }) => void;
}

export interface GhostCardHandle {
  show(ctx: GhostCardContext): void;
  hide(): void;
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

const pct = (x: number): string => x.toFixed(2);

/**
 * T32 Ghost detail card (R7.6, R7.7, R7.9):
 * Shows member names, weakest link, score breakdown, current thresholds & source,
 * evidence quotes, and Confirm same / Split / Not sure buttons.
 */
export function createGhostCard(container: HTMLElement, options: GhostCardOptions): GhostCardHandle {
  const card = el('div', { class: 'ghost-card', 'data-testid': 'ghost-card', hidden: '' });
  const heading = el('h3', { 'data-testid': 'ghost-card-title' }, 'Ghost entity — uncertain merge');
  const membersEl = el('p', { class: 'meta', 'data-testid': 'ghost-card-members' });
  const breakdownEl = el('p', { class: 'meta', 'data-testid': 'ghost-card-breakdown' });
  const thresholdsEl = el('p', { class: 'meta', 'data-testid': 'ghost-card-thresholds' });
  const quotesList = el('ul', { class: 'ghost-quotes', 'data-testid': 'ghost-card-quotes' });
  const actions = el('div', { class: 'controls' });
  const btnConfirm = el('button', { type: 'button', 'data-testid': 'btn-ghost-confirm' }, 'Confirm same');
  const btnSplit = el('button', { type: 'button', 'data-testid': 'btn-ghost-split' }, 'Split');
  const btnUnsure = el('button', { type: 'button', 'data-testid': 'btn-ghost-unsure' }, 'Not sure');
  actions.append(btnConfirm, btnSplit, btnUnsure);
  card.append(heading, membersEl, breakdownEl, thresholdsEl, quotesList, actions);
  container.append(card);

  let currentPair: { docId: string; aMentionKey: string; bMentionKey: string } | null = null;

  const fire = (action: 'confirmed' | 'split' | 'unsure'): void => {
    if (!currentPair) return;
    options.onDecision(action, currentPair);
    if (action === 'unsure') card.hidden = true;
  };

  btnConfirm.addEventListener('click', () => fire('confirmed'));
  btnSplit.addEventListener('click', () => fire('split'));
  btnUnsure.addEventListener('click', () => fire('unsure'));

  return {
    show(ctx: GhostCardContext): void {
      const byId = new Map(ctx.mentions.map((m) => [m.id, m]));
      const ms = ctx.entity.mentionIds.map((id) => byId.get(id)).filter((m): m is Mention => m !== undefined);
      const distinctSurfaces = [...new Set(ms.map((m) => m.surface))];

      heading.textContent = `Ghost: ${ctx.entity.label} (confidence ${pct(ctx.entity.confidence)})`;
      membersEl.textContent = `Members: ${distinctSurfaces.join(' / ')}`;

      const wl = ctx.entity.weakestLink;
      if (wl) {
        const mA = byId.get(wl.aMentionId);
        const mB = byId.get(wl.bMentionId);
        const s = wl.score;
        breakdownEl.textContent =
          `Weakest link: ${mA?.surface ?? wl.aMentionId} ↔ ${mB?.surface ?? wl.bMentionId} = ${pct(s.total)} ` +
          `(name ${pct(s.name)}, context ${pct(s.context)}, verdict ${s.verdict === null ? 'none' : pct(s.verdict)}` +
          `${s.capped ? `, capped: ${s.capped}` : ''})`;
        currentPair =
          mA && mB
            ? { docId: ctx.docId, aMentionKey: candidateKey(mA), bMentionKey: candidateKey(mB) }
            : null;
      } else {
        breakdownEl.textContent = `Confidence: ${pct(ctx.entity.confidence)}`;
        currentPair = null;
      }

      const srcLabel =
        ctx.thresholdSource === 'live'
          ? 'live Remote Config'
          : ctx.thresholdSource === 'settings'
            ? 'local Settings override'
            : 'compiled defaults';
      thresholdsEl.textContent =
        `Thresholds: ghost ≥ ${pct(ctx.thresholds.mergeGhostThreshold)}, solid ≥ ${pct(ctx.thresholds.mergeAutoThreshold)} (source: ${srcLabel})`;

      quotesList.replaceChildren(
        ...ms.slice(0, 4).map((m) => el('li', {}, `p. ${m.anchor.page}: “${m.anchor.quote}”`))
      );
      btnConfirm.disabled = currentPair === null;
      btnSplit.disabled = currentPair === null;
      card.hidden = false;
    },

    hide(): void {
      currentPair = null;
      card.hidden = true;
    }
  };
}
