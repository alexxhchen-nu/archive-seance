import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/config/defaults';
import { validateConfig } from '../../../src/config/validate';

describe('validateConfig (T29, design 9.3, 12)', () => {
  it('accepts valid snake_case and camelCase parameters', () => {
    const r = validateConfig({
      route_local_max_chunk_chars: '4500',
      route_local_chunk_budget: '30',
      route_long_doc_pages: '50',
      cross_page_mode: 'local_only',
      cloud_enabled: 'false',
      cloud_model: 'gemini-2.5-flash',
      merge_auto_threshold: '0.95',
      merge_ghost_threshold: '0.70'
    });
    expect(r.rejected).toEqual([]);
    expect(r.cfg).toMatchObject({
      routeLocalMaxChunkChars: 4500,
      routeLocalChunkBudget: 30,
      routeLongDocPages: 50,
      crossPageMode: 'local_only',
      cloudEnabled: false,
      cloudModel: 'gemini-2.5-flash',
      mergeAutoThreshold: 0.95,
      mergeGhostThreshold: 0.7
    });
  });

  it('rejects out-of-range values individually while keeping valid keys', () => {
    const r = validateConfig({
      routeLocalMaxChunkChars: 500, // too low (< 1000)
      routeLocalChunkBudget: 999, // too high (> 500)
      crossPageMode: 'invalid_mode',
      cloudEnabled: false, // valid
      cloudModel: '' // empty -> invalid
    });
    expect(r.cfg.cloudEnabled).toBe(false);
    expect(r.cfg.routeLocalMaxChunkChars).toBe(DEFAULTS.routeLocalMaxChunkChars);
    expect(r.cfg.routeLocalChunkBudget).toBe(DEFAULTS.routeLocalChunkBudget);
    expect(r.cfg.crossPageMode).toBe(DEFAULTS.crossPageMode);
    expect(r.cfg.cloudModel).toBe(DEFAULTS.cloudModel);
    expect(r.rejected).toEqual([
      'routeLocalMaxChunkChars',
      'routeLocalChunkBudget',
      'crossPageMode',
      'cloudModel'
    ]);
  });

  it('enforces mergeGhostThreshold < mergeAutoThreshold', () => {
    const r = validateConfig({ mergeGhostThreshold: 0.9, mergeAutoThreshold: 0.85 });
    expect(r.rejected).toContain('mergeGhostThreshold<mergeAutoThreshold');
    expect(r.cfg.mergeGhostThreshold).toBe(DEFAULTS.mergeGhostThreshold);
    expect(r.cfg.mergeAutoThreshold).toBe(DEFAULTS.mergeAutoThreshold);
  });
});
