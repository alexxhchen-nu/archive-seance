// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSettingsPanel } from '../../../../src/app/panels/SettingsPanel';
import type { EditableConfigPatch } from '../../../../src/config/settingsStore';

describe('SettingsPanel (T29, R11.4-R11.5)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('saves valid settings overrides, rejects ghost >= auto, and resets to defaults', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let stored: EditableConfigPatch | undefined;
    const onChange = vi.fn();

    const panel = createSettingsPanel(root, {
      backend: {
        get: async () => stored,
        set: async (p) => { stored = p; },
        clear: async () => { stored = undefined; }
      },
      onChange
    });
    await panel.load();
    expect(root.querySelector('[data-testid="chip-config-source"]')?.textContent).toBe('Config: defaults');

    // Save valid threshold change
    const ghost = root.querySelector<HTMLInputElement>('[data-testid="setting-ghost-threshold"]')!;
    ghost.value = '0.72';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(panel.getConfig().source).toBe('settings'));
    expect(panel.getConfig().cfg.mergeGhostThreshold).toBe(0.72);
    expect(root.querySelector('[data-testid="chip-config-source"]')?.textContent).toBe('Config: local settings');

    // Reject ghost >= auto
    ghost.value = '0.90';
    root.querySelector<HTMLInputElement>('[data-testid="setting-auto-threshold"]')!.value = '0.85';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(root.querySelector('[data-testid="settings-status"]')?.textContent).toContain('Rejected');

    // Reset to defaults
    root.querySelector<HTMLButtonElement>('[data-testid="btn-settings-reset"]')!.click();
    await vi.waitFor(() => expect(panel.getConfig().source).toBe('defaults'));
    expect(panel.getConfig().cfg.mergeGhostThreshold).toBe(0.6);
  });
});
