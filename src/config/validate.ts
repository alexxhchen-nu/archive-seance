import { DEFAULTS } from './defaults';
import type { Config } from './defaults';

export interface ValidatedConfigResult {
  cfg: Config;
  rejected: string[];
}

function parseIntInRange(raw: unknown, min: number, max: number): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) return undefined;
  return n;
}

function parseFloatInRange(raw: unknown, min: number, max: number): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

function parseBool(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  return undefined;
}

/**
 * Pure validator for the 8 configurable parameters (design §9.3, §12, R11).
 * Accepts either camelCase Config keys or snake_case Remote Config keys.
 * Rejects out-of-range values individually (falling back to base/defaults) and enforces ghost < auto.
 */
export function validateConfig(
  raw: Record<string, unknown>,
  base: Readonly<Config> = DEFAULTS
): ValidatedConfigResult {
  const cfg: Config = { ...base };
  const rejected: string[] = [];

  const read = (camel: keyof Config, snake: string): unknown =>
    camel in raw ? raw[camel] : snake in raw ? raw[snake] : undefined;

  const maxChars = read('routeLocalMaxChunkChars', 'route_local_max_chunk_chars');
  if (maxChars !== undefined) {
    const v = parseIntInRange(maxChars, 1000, 12000);
    if (v !== undefined) cfg.routeLocalMaxChunkChars = v;
    else rejected.push('routeLocalMaxChunkChars');
  }

  const budget = read('routeLocalChunkBudget', 'route_local_chunk_budget');
  if (budget !== undefined) {
    const v = parseIntInRange(budget, 0, 500);
    if (v !== undefined) cfg.routeLocalChunkBudget = v;
    else rejected.push('routeLocalChunkBudget');
  }

  const longPages = read('routeLongDocPages', 'route_long_doc_pages');
  if (longPages !== undefined) {
    const v = parseIntInRange(longPages, 1, 1000);
    if (v !== undefined) cfg.routeLongDocPages = v;
    else rejected.push('routeLongDocPages');
  }

  const crossMode = read('crossPageMode', 'cross_page_mode');
  if (crossMode !== undefined) {
    if (crossMode === 'cloud_first' || crossMode === 'local_only') cfg.crossPageMode = crossMode;
    else rejected.push('crossPageMode');
  }

  const cloudEnabled = read('cloudEnabled', 'cloud_enabled');
  if (cloudEnabled !== undefined) {
    const v = parseBool(cloudEnabled);
    if (v !== undefined) cfg.cloudEnabled = v;
    else rejected.push('cloudEnabled');
  }

  const cloudModel = read('cloudModel', 'cloud_model');
  if (cloudModel !== undefined) {
    if (typeof cloudModel === 'string' && cloudModel.trim().length > 0 && cloudModel.trim().length <= 64) {
      cfg.cloudModel = cloudModel.trim();
    } else {
      rejected.push('cloudModel');
    }
  }

  const autoRaw = read('mergeAutoThreshold', 'merge_auto_threshold');
  if (autoRaw !== undefined) {
    const v = parseFloatInRange(autoRaw, 0.8, 0.99);
    if (v !== undefined) cfg.mergeAutoThreshold = v;
    else rejected.push('mergeAutoThreshold');
  }

  const ghostRaw = read('mergeGhostThreshold', 'merge_ghost_threshold');
  if (ghostRaw !== undefined) {
    const v = parseFloatInRange(ghostRaw, 0.3, 0.9);
    if (v !== undefined) cfg.mergeGhostThreshold = v;
    else rejected.push('mergeGhostThreshold');
  }

  // Enforce invariant: mergeGhostThreshold < mergeAutoThreshold (design §9.3, §12).
  if (!(cfg.mergeGhostThreshold < cfg.mergeAutoThreshold)) {
    cfg.mergeGhostThreshold = base.mergeGhostThreshold;
    cfg.mergeAutoThreshold = base.mergeAutoThreshold;
    rejected.push('mergeGhostThreshold<mergeAutoThreshold');
  }

  return { cfg, rejected };
}

export function toRemoteConfigDefaults(cfg: Readonly<Config> = DEFAULTS): Record<string, string | number | boolean> {
  return {
    route_local_max_chunk_chars: cfg.routeLocalMaxChunkChars,
    route_local_chunk_budget: cfg.routeLocalChunkBudget,
    route_long_doc_pages: cfg.routeLongDocPages,
    cross_page_mode: cfg.crossPageMode,
    cloud_enabled: cfg.cloudEnabled,
    cloud_model: cfg.cloudModel,
    merge_auto_threshold: cfg.mergeAutoThreshold,
    merge_ghost_threshold: cfg.mergeGhostThreshold
  };
}
