import type { OutboundLogEntry } from '../../privacy/outboundLog';
import type { CloudPayload } from '../../privacy/payload';
import type { RedactionRuleId } from '../../privacy/redact';

export interface ConsentSessionStore {
  isApproved(): Promise<boolean>;
  setApproved(approved: boolean): Promise<void>;
}

export interface ConsentPanelOptions {
  session?: ConsentSessionStore;
  onClearLog?: () => Promise<void>;
  onReopenLast?: () => CloudPayload | null;
}

export interface ConsentPanelHandle {
  /**
   * Blocks until the user approves or cancels sending the redacted cloud payload (R5.4).
   * Once approved in this session, subsequent calls resolve true immediately until cleared.
   */
  requestConsent(payload: CloudPayload, opts?: { forcePrompt?: boolean }): Promise<boolean>;
  /** Opens the read-only payload inspector for the last approved in-memory payload (R5.8). */
  inspectPayload(payload: CloudPayload): void;
  /** Updates the visible Outbound log table and Re-open button state (R5.5, R5.8). */
  renderLog(entries: readonly OutboundLogEntry[], hasLastApproved: boolean): void;
  /** Resets session consent (called when clearing outbound log). */
  resetSessionConsent(): Promise<void>;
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

const SESSION_KEY = 'seance_cloud_consent_v1';

export function createChromeSessionStore(): ConsentSessionStore {
  let memoryFallback = false;
  return {
    async isApproved(): Promise<boolean> {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.session) {
          const res = await chrome.storage.session.get(SESSION_KEY);
          return res[SESSION_KEY] === true;
        }
      } catch {
        // fallback to in-memory
      }
      return memoryFallback;
    },
    async setApproved(approved: boolean): Promise<void> {
      memoryFallback = approved;
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.session) {
          await chrome.storage.session.set({ [SESSION_KEY]: approved });
        }
      } catch {
        // fallback already updated
      }
    }
  };
}

function formatCounts(payload: CloudPayload): string {
  const parts = (Object.keys(payload.redactionCounts) as RedactionRuleId[]).map(
    (k) => `${k}: ${payload.redactionCounts[k]}`
  );
  if (payload.pseudonymized) parts.push(`pseudonyms: ${payload.pseudonymReplacements}`);
  return parts.join(' · ');
}

/**
 * T26 Consent dialog & Outbound log panel (R5.4, R5.5, R5.7, R5.8).
 */
export function createConsentPanel(container: HTMLElement, options: ConsentPanelOptions = {}): ConsentPanelHandle {
  const session = options.session ?? createChromeSessionStore();

  const wrapper = el('div', { class: 'consent-wrapper', 'data-testid': 'consent-wrapper' });

  // Consent / Inspector dialog area (hidden until active)
  const dialog = el('div', {
    class: 'consent-dialog',
    role: 'dialog',
    'aria-modal': 'false',
    'aria-labelledby': 'consent-title',
    'data-testid': 'consent-panel',
    hidden: ''
  });
  const title = el('h3', { id: 'consent-title' }, 'Review redacted cloud payload');
  const stageNote = el('p', { class: 'meta', 'data-testid': 'consent-stage-note' });
  const summary = el('p', { class: 'meta', 'data-testid': 'consent-summary' });
  const rulesList = el('ul', { class: 'consent-rules', 'data-testid': 'consent-rules' });
  const countsLine = el('p', { class: 'meta', 'data-testid': 'consent-counts' });
  const disclaimer = el('p', { class: 'warn', 'data-testid': 'consent-disclaimer' });
  const preview = el('pre', { class: 'consent-preview', 'data-testid': 'consent-payload-preview' });
  const actions = el('div', { class: 'controls' });
  const btnApprove = el('button', { type: 'button', 'data-testid': 'btn-consent-approve' }, 'Send redacted snippets');
  const btnCancel = el('button', { type: 'button', 'data-testid': 'btn-consent-cancel' }, 'Cancel (keep local)');
  const btnClose = el('button', { type: 'button', 'data-testid': 'btn-consent-close', hidden: '' }, 'Close preview');
  actions.append(btnApprove, btnCancel, btnClose);
  dialog.append(title, stageNote, summary, rulesList, countsLine, disclaimer, preview, actions);

  // Outbound log section (R5.5, R5.8)
  const logSection = el('div', { class: 'outbound-log', 'data-testid': 'outbound-log' });
  const logHeader = el('div', { class: 'controls' });
  const logTitle = el('strong', {}, 'Outbound cloud log');
  const btnReopen = el('button', { type: 'button', disabled: '', 'data-testid': 'btn-reopen-payload' }, 'Re-open last approved payload');
  const btnClear = el('button', { type: 'button', disabled: '', 'data-testid': 'btn-clear-outbound-log' }, 'Clear outbound log');
  logHeader.append(logTitle, btnReopen, btnClear);
  const logEmpty = el('p', { class: 'meta', 'data-testid': 'outbound-log-empty' }, 'No cloud requests sent in this session.');
  const logList = el('ul', { class: 'outbound-log-list', 'data-testid': 'outbound-log-list' });
  logSection.append(logHeader, logEmpty, logList);

  wrapper.append(dialog, logSection);
  container.append(wrapper);

  let pendingResolve: ((ok: boolean) => void) | null = null;

  function populateDialog(payload: CloudPayload, readOnly: boolean): void {
    title.textContent = readOnly ? 'Last approved cloud payload (in-memory only)' : 'Review redacted cloud payload';
    stageNote.textContent = payload.stageNote;
    summary.textContent = `Kind: ${payload.kind} · ${payload.snippetCount} snippet(s) · ${payload.bytes} bytes · SHA-256 ${payload.sha256.slice(0, 12)}…`;
    rulesList.replaceChildren(
      ...payload.rulesApplied.map((r) => el('li', {}, `${r.label} → ${r.placeholder} (${payload.redactionCounts[r.id]})`))
    );
    countsLine.textContent = `Redaction counts: ${formatCounts(payload)}`;
    disclaimer.textContent = payload.disclaimer;
    preview.textContent = payload.text;
    btnApprove.hidden = readOnly;
    btnCancel.hidden = readOnly;
    btnClose.hidden = !readOnly;
    dialog.hidden = false;
  }

  function finishPending(approved: boolean): void {
    dialog.hidden = true;
    const resolve = pendingResolve;
    pendingResolve = null;
    if (resolve) resolve(approved);
  }

  btnApprove.addEventListener('click', () => {
    void session.setApproved(true).finally(() => finishPending(true));
  });
  btnCancel.addEventListener('click', () => finishPending(false));
  btnClose.addEventListener('click', () => {
    dialog.hidden = true;
  });

  btnReopen.addEventListener('click', () => {
    const last = options.onReopenLast?.();
    if (last) populateDialog(last, true);
  });

  btnClear.addEventListener('click', () => {
    void (async () => {
      await session.setApproved(false);
      await options.onClearLog?.();
      dialog.hidden = true;
    })();
  });

  return {
    async requestConsent(payload: CloudPayload, opts?: { forcePrompt?: boolean }): Promise<boolean> {
      if (!opts?.forcePrompt && (await session.isApproved())) {
        return true;
      }
      populateDialog(payload, false);
      return new Promise<boolean>((resolve) => {
        pendingResolve = resolve;
      });
    },

    inspectPayload(payload: CloudPayload): void {
      populateDialog(payload, true);
    },

    renderLog(entries: readonly OutboundLogEntry[], hasLastApproved: boolean): void {
      btnReopen.disabled = !hasLastApproved;
      btnClear.disabled = entries.length === 0 && !hasLastApproved;
      logEmpty.hidden = entries.length > 0;
      logList.replaceChildren(
        ...entries.map((e) =>
          el(
            'li',
            { 'data-testid': 'outbound-log-entry' },
            `${e.at} · ${e.kind} · ${e.snippetCount} snippet(s) · ${e.bytes} B · sha256:${e.sha256.slice(0, 12)} · route:${e.route}`
          )
        )
      );
    },

    async resetSessionConsent(): Promise<void> {
      await session.setApproved(false);
    }
  };
}
