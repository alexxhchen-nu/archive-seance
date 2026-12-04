import type { ConfigSource } from '../../config/remoteConfig';
import { mountDotMatrixIndicator } from '../DotMatrixIndicator';
import type { DeviceAvailability, Sensitivity } from '../../types';

export interface TopBarState {
  title: string;
  sensitivity: Sensitivity;
  availability: DeviceAvailability;
  online: boolean;
  cloudEnabled: boolean;
  firebaseOk: boolean;
  configSource: ConfigSource;
  activeRoute: 'on-device' | 'cloud';
  runSummary?: string;
}

export interface TopBarOptions {
  onSensitivityChange: (next: Sensitivity) => void;
  onSummon: () => void;
  onEnableDevice: () => void;
  onContinueInCloud?: () => void;
}

export interface TopBarHandle {
  update(patch: Partial<TopBarState>): void;
  getSensitivity(): Sensitivity;
  setBusy(busy: boolean): void;
  /** Shows the dot-matrix indicator: a filled progress for 0..1, the indeterminate orbit for null. */
  setProgress(value: number | null): void;
  clearProgress(): void;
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
 * T31 + T33 Top bar: document title, sensitivity switch, primary Summon button,
 * status chips (on-device, cloud, App Check, config), run summary, and onboarding/blocked banners.
 */
export function createSeanceTopBar(container: HTMLElement, options: TopBarOptions): TopBarHandle {
  let state: TopBarState = {
    title: 'No PDF open',
    sensitivity: 'sensitive',
    availability: 'unavailable',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    cloudEnabled: true,
    firebaseOk: false,
    configSource: 'defaults',
    activeRoute: 'on-device'
  };

  const bar = el('section', { class: 'seance-topbar card', 'data-testid': 'seance-topbar', 'aria-label': 'Document controls and status' });
  const row1 = el('div', { class: 'topbar-row controls' });
  const docTitle = el('strong', { class: 'topbar-title', 'data-testid': 'topbar-title' }, state.title);

  const sensBtn = el(
    'button',
    { type: 'button', class: 'sens-toggle', 'aria-pressed': 'true', 'data-testid': 'sensitivity-toggle' },
    '🔒 Stays on this device'
  );
  const summonBtn = el('button', { type: 'button', class: 'btn-primary', 'data-testid': 'btn-topbar-summon' }, 'Summon');
  const enableBtn = el(
    'button',
    { type: 'button', 'data-testid': 'btn-topbar-enable-device', hidden: '' },
    'Enable on-device AI'
  );
  row1.append(docTitle, sensBtn, summonBtn, enableBtn);

  const chips = el('div', { class: 'chips' });
  const chipDevice = el('span', { class: 'chip', 'data-testid': 'chip-topbar-device' });
  const chipCloud = el('span', { class: 'chip', 'data-testid': 'chip-topbar-cloud' });
  const chipAppCheck = el('span', { class: 'chip', 'data-testid': 'chip-topbar-appcheck' });
  const chipConfig = el('span', { class: 'chip', 'data-testid': 'chip-topbar-config' });
  chips.append(chipDevice, chipCloud, chipAppCheck, chipConfig);

  const runSummary = el('p', { class: 'meta', 'data-testid': 'run-summary', role: 'status' });
  const progressHost = el('span', { class: 'topbar-progress', 'data-testid': 'topbar-progress', hidden: '' });
  const progress = mountDotMatrixIndicator(progressHost);
  const statusRow = el('div', { class: 'topbar-status-row' });
  statusRow.append(progressHost, runSummary);

  const blockedBanner = el(
    'div',
    { class: 'banner', role: 'alert', 'data-testid': 'blocked-sensitive-banner', hidden: '' },
    'Sensitive document blocked: on-device Gemini Nano is unavailable, and sensitive documents never use the cloud. Enable Chrome Prompt API / Gemini Nano or switch to a public archive document.'
  );

  const noNanoBanner = el('div', { class: 'onboarding-banner', 'data-testid': 'no-nano-cloud-banner', hidden: '' });
  const noNanoText = el(
    'span',
    {},
    'On-device Gemini Nano is unavailable. Because this is a public archive document, you can continue in the cloud with redaction and consent. '
  );
  const btnContinueCloud = el(
    'button',
    { type: 'button', 'data-testid': 'btn-continue-cloud' },
    'Continue in cloud (redacted)'
  );
  noNanoBanner.append(noNanoText, btnContinueCloud);

  const offlineNote = el(
    'p',
    { class: 'warn', 'data-testid': 'offline-note', hidden: '' },
    'Offline: on-device extraction will finish locally; any cloud tasks will wait as pending-cloud.'
  );

  bar.append(row1, chips, statusRow, blockedBanner, noNanoBanner, offlineNote);
  container.append(bar);

  function render(): void {
    docTitle.textContent = state.title;
    const isSensitive = state.sensitivity === 'sensitive';
    sensBtn.setAttribute('aria-pressed', String(isSensitive));
    sensBtn.textContent = isSensitive ? '🔒 Stays on this device' : '☁️ Public archive: cloud allowed';

    chipDevice.textContent = `On-device: ${state.availability}`;
    chipDevice.className = `chip${state.availability === 'unavailable' || state.availability === 'api-missing' ? ' bad' : ''}`;

    const cloudStatus = isSensitive
      ? 'blocked (sensitive)'
      : !state.cloudEnabled
        ? 'disabled (kill switch)'
        : !state.online
          ? 'offline (pending-cloud)'
          : state.activeRoute === 'cloud'
            ? 'active (cloud)'
            : 'allowed (public)';
    chipCloud.textContent = `Cloud: ${cloudStatus}`;
    chipCloud.className = `chip${isSensitive || !state.cloudEnabled ? ' bad' : ''}`;

    chipAppCheck.textContent = state.firebaseOk ? 'App Check: active (debug)' : 'App Check: missing config';
    chipAppCheck.className = `chip${state.firebaseOk ? '' : ' bad'}`;

    chipConfig.textContent =
      state.configSource === 'live'
        ? 'Config: live'
        : state.configSource === 'settings'
          ? 'Config: local settings'
          : 'Config: defaults';

    runSummary.textContent = state.runSummary ?? '';

    const needsEnable = state.availability === 'downloadable' || state.availability === 'downloading';
    enableBtn.hidden = !needsEnable;

    const noNano = state.availability === 'unavailable' || state.availability === 'api-missing';
    blockedBanner.hidden = !(noNano && isSensitive);
    noNanoBanner.hidden = !(noNano && !isSensitive && state.cloudEnabled && state.online);
    offlineNote.hidden = state.online;
  }

  sensBtn.addEventListener('click', () => {
    const next: Sensitivity = state.sensitivity === 'sensitive' ? 'public' : 'sensitive';
    state = { ...state, sensitivity: next };
    render();
    options.onSensitivityChange(next);
  });

  summonBtn.addEventListener('click', () => options.onSummon());
  enableBtn.addEventListener('click', () => options.onEnableDevice());
  btnContinueCloud.addEventListener('click', () => (options.onContinueInCloud ?? options.onSummon)());

  render();

  return {
    update(patch: Partial<TopBarState>): void {
      state = { ...state, ...patch };
      render();
    },
    getSensitivity(): Sensitivity {
      return state.sensitivity;
    },
    setBusy(busy: boolean): void {
      summonBtn.disabled = busy;
    },
    setProgress(value: number | null): void {
      progress.show(
        value === null
          ? { label: 'Working' }
          : { pattern: 'progress', value: Math.min(1, Math.max(0, value)), label: `Progress ${Math.round(value * 100)}%` }
      );
    },
    clearProgress(): void {
      progress.hide();
    }
  };
}
