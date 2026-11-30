import type { FirebaseApp } from 'firebase/app';
import { fetchAndActivate, getAll, getRemoteConfig, isSupported } from 'firebase/remote-config';
import { DEFAULTS } from './defaults';
import type { Config } from './defaults';
import { toRemoteConfigDefaults, validateConfig } from './validate';

export type ConfigSource = 'live' | 'settings' | 'defaults';

export interface RemoteConfigLoadResult {
  cfg: Config;
  source: 'live' | 'defaults';
  rejected: string[];
  reason?: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Remote Config timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * Loads Firebase Remote Config (BONUS, R11) guarded by isSupported() and a 3s timeout.
 * Falls back cleanly to DEFAULTS if unsupported or unreachable; never throws.
 */
export async function loadRemoteConfig(
  app: FirebaseApp | undefined,
  timeoutMs = 3000
): Promise<RemoteConfigLoadResult> {
  if (!app) {
    return { cfg: { ...DEFAULTS }, source: 'defaults', rejected: [], reason: 'no-firebase-app' };
  }
  try {
    if (!(await isSupported())) {
      return { cfg: { ...DEFAULTS }, source: 'defaults', rejected: [], reason: 'unsupported' };
    }
    const rc = getRemoteConfig(app);
    rc.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
    rc.defaultConfig = toRemoteConfigDefaults(DEFAULTS);
    await withTimeout(fetchAndActivate(rc), timeoutMs);
    const all = getAll(rc);
    const raw: Record<string, string> = {};
    for (const [k, v] of Object.entries(all)) raw[k] = v.asString();
    const { cfg, rejected } = validateConfig(raw, DEFAULTS);
    return { cfg, source: 'live', rejected };
  } catch (err) {
    return {
      cfg: { ...DEFAULTS },
      source: 'defaults',
      rejected: [],
      reason: err instanceof Error ? err.message : String(err)
    };
  }
}
