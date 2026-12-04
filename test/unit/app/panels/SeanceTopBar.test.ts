// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSeanceTopBar } from '../../../../src/app/panels/SeanceTopBar';

describe('SeanceTopBar (T31, T33, R12.1-12.5)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('toggles sensitivity, shows blocked-state for sensitive no-Nano and cloud offer for public no-Nano', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const onSensitivityChange = vi.fn();
    const onSummon = vi.fn();
    const onEnableDevice = vi.fn();

    const bar = createSeanceTopBar(root, { onSensitivityChange, onSummon, onEnableDevice });
    bar.update({ availability: 'unavailable', online: true, cloudEnabled: true, firebaseOk: true });

    // Default is sensitive -> blocked banner visible, cloud offer hidden
    expect(bar.getSensitivity()).toBe('sensitive');
    expect(root.querySelector('[data-testid="blocked-sensitive-banner"]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('[data-testid="no-nano-cloud-banner"]')?.hasAttribute('hidden')).toBe(true);

    // Switch to public -> blocked banner hidden, cloud offer visible
    root.querySelector<HTMLButtonElement>('[data-testid="sensitivity-toggle"]')!.click();
    expect(onSensitivityChange).toHaveBeenCalledWith('public');
    expect(root.querySelector('[data-testid="blocked-sensitive-banner"]')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('[data-testid="no-nano-cloud-banner"]')?.hasAttribute('hidden')).toBe(false);

    // Downloadable state shows Enable on-device AI button
    bar.update({ availability: 'downloadable' });
    const enableBtn = root.querySelector<HTMLButtonElement>('[data-testid="btn-topbar-enable-device"]')!;
    expect(enableBtn.hidden).toBe(false);
    enableBtn.click();
    expect(onEnableDevice).toHaveBeenCalledTimes(1);

    // Offline state shows offline note
    bar.update({ online: false });
    expect(root.querySelector('[data-testid="offline-note"]')?.hasAttribute('hidden')).toBe(false);
  });

  it("shows the dot-matrix indicator for progress, clamps it, drops the value when indeterminate, and hides on clear", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const bar = createSeanceTopBar(root, { onSensitivityChange: vi.fn(), onSummon: vi.fn(), onEnableDevice: vi.fn() });
    const host = root.querySelector<HTMLElement>("[data-testid=\"topbar-progress\"]")!;
    expect(host.hidden).toBe(true);

    bar.setProgress(0.4);
    expect(host.hidden).toBe(false);
    expect(host.querySelector("output")?.getAttribute("data-value")).toBe("0.4");
    expect(host.querySelector("output")?.getAttribute("data-pattern")).toBe("progress");

    bar.setProgress(7);
    expect(host.querySelector("output")?.getAttribute("data-value")).toBe("1");

    bar.setProgress(null);
    expect(host.querySelector("output")?.hasAttribute("data-value")).toBe(false);
    expect(host.querySelector("output")?.getAttribute("data-pattern")).toBe("orbit");

    bar.clearProgress();
    expect(host.hidden).toBe(true);
  });
});
