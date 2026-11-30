// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConsentPanel } from '../../../../src/app/panels/ConsentPanel';
import { createOutboundLog } from '../../../../src/privacy/outboundLog';
import { buildPayload } from '../../../../src/privacy/payload';

describe('ConsentPanel (T26, R5.4, R5.7, R5.8)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('blocks until user clicks approve/cancel, remembers session consent, and supports re-opening last approved payload', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let approvedFlag = false;
    const outboundLog = createOutboundLog();
    const onClearLog = vi.fn(async () => {
      await outboundLog.clear();
      panel.renderLog(await outboundLog.list(), false);
    });
    const panel = createConsentPanel(root, {
      session: {
        isApproved: async () => approvedFlag,
        setApproved: async (v) => {
          approvedFlag = v;
        }
      },
      onReopenLast: () => outboundLog.getLastApprovedPayload(),
      onClearLog
    });

    const payload = await buildPayload('cross_page', ['Contact alice@example.org about Harbor Board.']);

    // 1) Cancel blocks and resolves false
    const cancelPromise = panel.requestConsent(payload);
    await Promise.resolve();
    expect(root.querySelector('[data-testid="consent-panel"]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('[data-testid="consent-payload-preview"]')?.textContent).toBe(payload.text);
    expect(root.querySelector('[data-testid="consent-disclaimer"]')?.textContent).toContain('best-effort');

    root.querySelector<HTMLButtonElement>('[data-testid="btn-consent-cancel"]')!.click();
    expect(await cancelPromise).toBe(false);
    expect(approvedFlag).toBe(false);

    // 2) Approve resolves true and caches session consent
    const approvePromise = panel.requestConsent(payload);
    await Promise.resolve();
    root.querySelector<HTMLButtonElement>('[data-testid="btn-consent-approve"]')!.click();
    expect(await approvePromise).toBe(true);
    expect(approvedFlag).toBe(true);

    // Second request in same session resolves immediately without reopening dialog
    expect(await panel.requestConsent(payload)).toBe(true);
    expect(root.querySelector('[data-testid="consent-panel"]')?.hasAttribute('hidden')).toBe(true);

    // 3) Outbound log + Re-open last approved payload in read-only mode (R5.8)
    await outboundLog.record(payload);
    panel.renderLog(await outboundLog.list(), outboundLog.getLastApprovedPayload() !== null);
    expect(root.querySelectorAll('[data-testid="outbound-log-entry"]').length).toBe(1);

    const reopenBtn = root.querySelector<HTMLButtonElement>('[data-testid="btn-reopen-payload"]')!;
    expect(reopenBtn.disabled).toBe(false);
    reopenBtn.click();
    expect(root.querySelector('[data-testid="consent-panel"]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('[data-testid="btn-consent-approve"]')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('[data-testid="btn-consent-close"]')?.hasAttribute('hidden')).toBe(false);

    // 4) Clear outbound log resets session consent and clears memory
    root.querySelector<HTMLButtonElement>('[data-testid="btn-clear-outbound-log"]')!.click();
    await vi.waitFor(() => expect(onClearLog).toHaveBeenCalled());
    expect(approvedFlag).toBe(false);
    expect(outboundLog.getLastApprovedPayload()).toBeNull();
  });
});
