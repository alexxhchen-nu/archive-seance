import { DEFAULTS } from './defaults';
import type { Config } from './defaults';
import type { ConfigSource } from './remoteConfig';
import { validateConfig } from './validate';

const STORAGE_KEY = 'seance_settings_overrides_v1';

export type EditableConfigPatch = Partial<
  Pick<
    Config,
    | 'routeLocalMaxChunkChars'
    | 'routeLocalChunkBudget'
    | 'routeLongDocPages'
    | 'crossPageMode'
    | 'cloudEnabled'
    | 'cloudModel'
    | 'mergeAutoThreshold'
    | 'mergeGhostThreshold'
  >
>;

export interface SettingsBackend {
  get(): Promise<EditableConfigPatch | undefined>;
  set(patch: EditableConfigPatch): Promise<void>;
  clear(): Promise<void>;
}

export function createChromeSettingsBackend(): SettingsBackend {
  let memory: EditableConfigPatch | undefined;
  return {
    async get(): Promise<EditableConfigPatch | undefined> {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const res = await chrome.storage.local.get(STORAGE_KEY);
          const v = res[STORAGE_KEY];
          if (v && typeof v === 'object') return v as EditableConfigPatch;
          return undefined;
        }
      } catch {
        // fallback to memory
      }
      return memory;
    },
    async set(patch: EditableConfigPatch): Promise<void> {
      memory = { ...patch };
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          await chrome.storage.local.set({ [STORAGE_KEY]: patch });
        }
      } catch {
        // fallback already updated
      }
    },
    async clear(): Promise<void> {
      memory = undefined;
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          await chrome.storage.local.remove(STORAGE_KEY);
        }
      } catch {
        // fallback already cleared
      }
    }
  };
}

export interface EffectiveConfig {
  cfg: Config;
  source: ConfigSource;
  rejected: string[];
}

/** Merges base (Remote Config or DEFAULTS) with any local Settings overrides (R11.5). */
export function resolveEffectiveConfig(
  base: Readonly<Config>,
  baseSource: 'live' | 'defaults',
  overrides: EditableConfigPatch | undefined
): EffectiveConfig {
  if (!overrides || Object.keys(overrides).length === 0) {
    return { cfg: { ...base }, source: baseSource, rejected: [] };
  }
  const { cfg, rejected } = validateConfig(overrides as Record<string, unknown>, base);
  const changed = (Object.keys(DEFAULTS) as Array<keyof Config>).some((k) => cfg[k] !== base[k]);
  return { cfg, source: changed ? 'settings' : baseSource, rejected };
}
