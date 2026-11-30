import { describe, expect, it } from 'vitest';
import { createOutboundLog } from '../../../src/privacy/outboundLog';
import type { OutboundLogEntry } from '../../../src/privacy/outboundLog';
import { buildPayload, REDACTION_DISCLAIMER, RedactionAbortError } from '../../../src/privacy/payload';
import { createPseudonymizer } from '../../../src/privacy/pseudonymize';

describe('buildPayload (R5.1-5.3, R5.6-5.7)', () => {
  it('builds a redacted stage A payload with SHA-256, counts, and disclaimer', async () => {
    const p = await buildPayload('extract', ['Email alice@example.org at 12 Main St.']);
    expect(p.kind).toBe('extract');
    expect(p.snippetCount).toBe(1);
    expect(p.pseudonymized).toBe(false);
    expect(p.text).toBe('Email [EMAIL] at [ADDRESS].');
    expect(p.redactionCounts.email).toBe(1);
    expect(p.redactionCounts.address).toBe(1);
    expect(p.bytes).toBe(new TextEncoder().encode(p.text).byteLength);
    expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(p.disclaimer).toBe(REDACTION_DISCLAIMER);
    expect(p.stageNote).toContain('not pseudonymized');
  });

  it('redacts and pseudonymizes stage B cross-page snippets', async () => {
    const ps = createPseudonymizer([
      { entityId: 'e1', type: 'person', label: 'Edith Marlow', surfaces: ['Edith Marlow'] }
    ]);
    const p = await buildPayload('cross_page', ['Edith Marlow emailed bob@example.com.'], { pseudonymizer: ps });
    expect(p.pseudonymized).toBe(true);
    expect(p.text).toBe('PERSON_1 emailed [EMAIL].');
    expect(p.pseudonymReplacements).toBe(1);
    expect(p.redactionCounts.email).toBe(1);
  });

  it('aborts with RedactionAbortError if redaction throws and never returns raw text (R5.6)', async () => {
    await expect(
      buildPayload('extract', ['sensitive raw text'], {
        redactor: () => {
          throw new Error('regex failure');
        }
      })
    ).rejects.toBeInstanceOf(RedactionAbortError);
  });
});

describe('outboundLog (R5.5, R5.8)', () => {
  it('stores only metadata (never payload text) in storage, keeps last approved payload in memory, and clears both', async () => {
    let persisted: OutboundLogEntry[] = [];
    const log = createOutboundLog({
      storage: {
        load: async () => [...persisted],
        save: async (rows) => {
          persisted = [...rows];
        }
      },
      now: () => new Date('2026-11-30T12:00:00Z'),
      newId: () => 'log-1'
    });

    const payload = await buildPayload('cross_page', ['Snippet text [EMAIL]']);
    const entry = await log.record(payload);

    expect(entry).toMatchObject({
      id: 'log-1',
      at: '2026-11-30T12:00:00.000Z',
      kind: 'cross_page',
      bytes: payload.bytes,
      snippetCount: 1,
      sha256: payload.sha256,
      route: 'cloud'
    });
    // Payload text must NEVER be persisted to storage (R5.8).
    expect(JSON.stringify(persisted)).not.toContain('Snippet text');
    expect('text' in entry).toBe(false);

    // Last approved payload is retrievable in-memory.
    expect(log.getLastApprovedPayload()?.text).toBe(payload.text);

    // Clearing clears both persisted metadata and in-memory payload.
    await log.clear();
    expect(await log.list()).toEqual([]);
    expect(log.getLastApprovedPayload()).toBeNull();
  });
});
