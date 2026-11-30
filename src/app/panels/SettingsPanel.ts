import { DEFAULTS } from '../../config/defaults';
import type { Config } from '../../config/defaults';
import type { ConfigSource } from '../../config/remoteConfig';
import { createChromeSettingsBackend, resolveEffectiveConfig } from '../../config/settingsStore';
import type { EditableConfigPatch, SettingsBackend } from '../../config/settingsStore';
import { validateConfig } from '../../config/validate';

export interface SettingsPanelOptions {
  baseConfig?: Readonly<Config>;
  baseSource?: 'live' | 'defaults';
  backend?: SettingsBackend;
  onChange?: (cfg: Config, source: ConfigSource) => void;
}

export interface SettingsPanelHandle {
  getConfig(): { cfg: Config; source: ConfigSource };
  load(): Promise<{ cfg: Config; source: ConfigSource }>;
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

function sourceLabel(source: ConfigSource): string {
  if (source === 'live') return 'Config: live (Remote Config)';
  if (source === 'settings') return 'Config: local settings';
  return 'Config: defaults';
}

/**
 * T29 Settings panel (R11.4, R11.5): edits the same 8 keys as Remote Config,
 * validates via validateConfig (ghost < auto enforced), and persists in chrome.storage.local.
 */
export function createSettingsPanel(container: HTMLElement, options: SettingsPanelOptions = {}): SettingsPanelHandle {
  const baseCfg = options.baseConfig ?? DEFAULTS;
  const baseSource = options.baseSource ?? 'defaults';
  const backend = options.backend ?? createChromeSettingsBackend();

  let currentCfg: Config = { ...baseCfg };
  let currentSource: ConfigSource = baseSource;

  const wrapper = el('div', { class: 'settings-panel', 'data-testid': 'settings-panel' });
  const chip = el('span', { class: 'chip', 'data-testid': 'chip-config-source' }, sourceLabel(currentSource));
  const form = el('form', { class: 'settings-form' });

  const ghostInput = el('input', {
    type: 'number', step: '0.01', min: '0.30', max: '0.90',
    'data-testid': 'setting-ghost-threshold'
  });
  const autoInput = el('input', {
    type: 'number', step: '0.01', min: '0.80', max: '0.99',
    'data-testid': 'setting-auto-threshold'
  });
  const cloudCb = el('input', { type: 'checkbox', 'data-testid': 'setting-cloud-enabled' });
  const maxCharsInput = el('input', {
    type: 'number', step: '100', min: '1000', max: '12000',
    'data-testid': 'setting-max-chunk-chars'
  });
  const budgetInput = el('input', {
    type: 'number', step: '1', min: '0', max: '500',
    'data-testid': 'setting-local-budget'
  });
  const longPagesInput = el('input', {
    type: 'number', step: '1', min: '1', max: '1000',
    'data-testid': 'setting-long-doc-pages'
  });
  const crossSelect = el('select', { 'data-testid': 'setting-cross-page-mode' });
  crossSelect.append(
    el('option', { value: 'cloud_first' }, 'cloud_first'),
    el('option', { value: 'local_only' }, 'local_only')
  );
  const modelInput = el('input', { type: 'text', maxlength: '64', 'data-testid': 'setting-cloud-model' });

  const row = (labelText: string, input: HTMLElement): HTMLLabelElement => {
    const l = el('label', { class: 'setting-row' });
    l.append(el('span', {}, labelText), input);
    return l;
  };

  form.append(
    row('Ghost threshold (0.30–0.90)', ghostInput),
    row('Solid auto threshold (0.80–0.99)', autoInput),
    row('Cloud enabled', cloudCb),
    row('Local max chunk chars (1000–12000)', maxCharsInput),
    row('Local chunk budget (0–500)', budgetInput),
    row('Long doc pages (1–1000)', longPagesInput),
    row('Cross-page mode', crossSelect),
    row('Cloud model', modelInput)
  );

  const controls = el('div', { class: 'controls' });
  const saveBtn = el('button', { type: 'submit', 'data-testid': 'btn-settings-save' }, 'Save settings');
  const resetBtn = el('button', { type: 'button', 'data-testid': 'btn-settings-reset' }, 'Reset to defaults');
  controls.append(saveBtn, resetBtn);
  form.append(controls);

  const status = el('p', { class: 'meta', role: 'status', 'data-testid': 'settings-status' });
  wrapper.append(chip, form, status);
  container.append(wrapper);

  function syncInputs(): void {
    ghostInput.value = String(currentCfg.mergeGhostThreshold);
    autoInput.value = String(currentCfg.mergeAutoThreshold);
    cloudCb.checked = currentCfg.cloudEnabled;
    maxCharsInput.value = String(currentCfg.routeLocalMaxChunkChars);
    budgetInput.value = String(currentCfg.routeLocalChunkBudget);
    longPagesInput.value = String(currentCfg.routeLongDocPages);
    crossSelect.value = currentCfg.crossPageMode;
    modelInput.value = currentCfg.cloudModel;
    chip.textContent = sourceLabel(currentSource);
  }

  syncInputs();

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw: Record<string, unknown> = {
      mergeGhostThreshold: ghostInput.value,
      mergeAutoThreshold: autoInput.value,
      cloudEnabled: cloudCb.checked,
      routeLocalMaxChunkChars: maxCharsInput.value,
      routeLocalChunkBudget: budgetInput.value,
      routeLongDocPages: longPagesInput.value,
      crossPageMode: crossSelect.value,
      cloudModel: modelInput.value
    };
    const { cfg, rejected } = validateConfig(raw, baseCfg);
    if (rejected.length > 0) {
      status.textContent = `Rejected invalid setting(s): ${rejected.join(', ')}. Kept previous/default values.`;
      status.className = 'error';
      currentCfg = cfg;
      syncInputs();
      return;
    }
    const patch: EditableConfigPatch = {
      mergeGhostThreshold: cfg.mergeGhostThreshold,
      mergeAutoThreshold: cfg.mergeAutoThreshold,
      cloudEnabled: cfg.cloudEnabled,
      routeLocalMaxChunkChars: cfg.routeLocalMaxChunkChars,
      routeLocalChunkBudget: cfg.routeLocalChunkBudget,
      routeLongDocPages: cfg.routeLongDocPages,
      crossPageMode: cfg.crossPageMode,
      cloudModel: cfg.cloudModel
    };
    void backend.set(patch).then(() => {
      const eff = resolveEffectiveConfig(baseCfg, baseSource, patch);
      currentCfg = eff.cfg;
      currentSource = eff.source;
      syncInputs();
      status.className = 'meta';
      status.textContent = 'Settings saved.';
      options.onChange?.(currentCfg, currentSource);
    });
  });

  resetBtn.addEventListener('click', () => {
    void backend.clear().then(() => {
      currentCfg = { ...baseCfg };
      currentSource = baseSource;
      syncInputs();
      status.className = 'meta';
      status.textContent = 'Reset to defaults.';
      options.onChange?.(currentCfg, currentSource);
    });
  });

  return {
    getConfig(): { cfg: Config; source: ConfigSource } {
      return { cfg: currentCfg, source: currentSource };
    },
    async load(): Promise<{ cfg: Config; source: ConfigSource }> {
      const saved = await backend.get();
      const eff = resolveEffectiveConfig(baseCfg, baseSource, saved);
      currentCfg = eff.cfg;
      currentSource = eff.source;
      syncInputs();
      options.onChange?.(currentCfg, currentSource);
      return { cfg: currentCfg, source: currentSource };
    }
  };
}
