import { describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../../src/config/defaults';
import { runCrossPage } from '../../../src/pipeline/runCrossPage';
import { runExtraction } from '../../../src/pipeline/runExtraction';
import { createOutboundLog } from '../../../src/privacy/outboundLog';
import type { Chunk, Entity, Mention, PageText } from '../../../src/types';
import { fakeModel } from '../../helpers/fakeModel';

const pages: PageText[] = [
  { docId: 'd1', page: 1, text: 'Edith Marlow (edith@example.org) joined Harbor Board.', itemOffsets: [0], status: 'ok' },
  { docId: 'd1', page: 2, text: 'Edith Marlow met Harbor Board at 12 Main St.', itemOffsets: [0], status: 'ok' }
];

const mentions: Mention[] = [
  {
    id: 'm1', surface: 'Edith Marlow', type: 'person',
    anchor: { docId: 'd1', page: 1, start: 0, end: 12, quote: 'Edith Marlow' },
    sentenceId: 'd1:1:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  },
  {
    id: 'm2', surface: 'Harbor Board', type: 'org',
    anchor: { docId: 'd1', page: 1, start: 40, end: 52, quote: 'Harbor Board' },
    sentenceId: 'd1:1:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  },
  {
    id: 'm3', surface: 'Edith Marlow', type: 'person',
    anchor: { docId: 'd1', page: 2, start: 0, end: 12, quote: 'Edith Marlow' },
    sentenceId: 'd1:2:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  },
  {
    id: 'm4', surface: 'Harbor Board', type: 'org',
    anchor: { docId: 'd1', page: 2, start: 17, end: 29, quote: 'Harbor Board' },
    sentenceId: 'd1:2:0', source: { route: 'local', inferenceSource: 'on_device', ocr: false }
  }
];

const entities: Entity[] = [
  { id: 'e1', type: 'person', label: 'Edith Marlow', mentionIds: ['m1', 'm3'], status: 'solid', confidence: 1 },
  { id: 'e2', type: 'org', label: 'Harbor Board', mentionIds: ['m2', 'm4'], status: 'solid', confidence: 1 }
];

describe('runCrossPage (T27, R6.1-6.5, R5.1-5.8)', () => {
  it('blocks cloud calls if consent is declined (R5.4)', async () => {
    const cloudSpy = vi.fn(() => ({ text: JSON.stringify({ pairs: [] }), source: 'in_cloud' as const }));
    const res = await runCrossPage(
      { docId: 'd1', sensitivity: 'public', pages, entities, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel(cloudSpy),
        requestConsent: async () => false
      }
    );
    expect(cloudSpy).not.toHaveBeenCalled();
    expect(res.batches.pendingCloud).toBe(1);
  });

  it('redacts & pseudonymizes snippets, validates snippetId (R6.4), logs outbound metadata, and records in_cloud route', async () => {
    const seenPrompts: string[] = [];
    const outboundLog = createOutboundLog();
    const onRouteChange = vi.fn();

    const res = await runCrossPage(
      { docId: 'd1', sensitivity: 'public', pages, entities, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel((prompt) => {
          seenPrompts.push(prompt);
          return {
            text: JSON.stringify({
              pairs: [
                { pairId: 'P1', label: 'member-of', snippetId: 'S1' },
                { pairId: 'P1', label: 'family', snippetId: 'S999' } // invalid snippetId -> must be discarded (R6.4)
              ]
            }),
            source: 'in_cloud'
          };
        }),
        requestConsent: async () => true,
        outboundLog,
        onRouteChange
      }
    );

    expect(onRouteChange).toHaveBeenCalledWith('cloud');
    expect(seenPrompts[0]).toContain('PERSON_1');
    expect(seenPrompts[0]).toContain('ORG_1');
    expect(seenPrompts[0]).toContain('[EMAIL]');
    expect(seenPrompts[0]).not.toContain('edith@example.org');
    expect(seenPrompts[0]).not.toContain('Edith Marlow');

    expect(res.batches.cloud).toBe(1);
    expect(res.discardedInvalidSnippet).toBe(1);
    expect(res.relations).toHaveLength(1);
    expect(res.relations[0]).toMatchObject({
      subject: 'Edith Marlow',
      object: 'Harbor Board',
      label: 'member-of',
      inferenceSource: 'in_cloud'
    });
    expect((await outboundLog.list()).length).toBe(1);
    expect(outboundLog.getLastApprovedPayload()?.text).toContain('[EMAIL]');
  });

  it('halts on App Check 403 and backs off on 429', async () => {
    const sleepCalls: number[] = [];
    let attempt = 0;
    const res429 = await runCrossPage(
      { docId: 'd1', sensitivity: 'public', pages, entities, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel(() => {
          attempt++;
          if (attempt === 1) throw new Error('HTTP 429 rate limit');
          return { text: JSON.stringify({ pairs: [{ pairId: 'P1', label: 'met-with', snippetId: 'S1' }] }), source: 'in_cloud' };
        }),
        sleep: async (ms) => { sleepCalls.push(ms); }
      }
    );
    expect(sleepCalls).toEqual([2000]);
    expect(res429.batches.cloud).toBe(1);

    const resAppCheck = await runCrossPage(
      { docId: 'd1', sensitivity: 'public', pages, entities, mentions },
      {
        cfg: DEFAULTS,
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        cloudModel: fakeModel(() => { throw new Error('HTTP 403 App Check token invalid'); })
      }
    );
    expect(resAppCheck.appCheckError).toContain('App Check');
    expect(resAppCheck.batches.pendingCloud).toBe(1);
  });
});

describe('runExtraction cloud branch (T27, M3)', () => {
  it('runs local + cloud split on public docs with mid-run route flip, redaction, and consent', async () => {
    const longPages: PageText[] = [
      { docId: 'd1', page: 1, text: 'Edith Marlow spoke at Harbor Board.', itemOffsets: [0], status: 'ok' },
      { docId: 'd1', page: 2, text: 'Oswin Hale emailed hale@example.org.', itemOffsets: [0], status: 'ok' }
    ];
    const chunks: Chunk[] = [
      { id: 'd1:1:0', docId: 'd1', page: 1, start: 0, end: longPages[0]!.text.length },
      { id: 'd1:2:0', docId: 'd1', page: 2, start: 0, end: longPages[1]!.text.length }
    ];
    const onRouteChange = vi.fn();
    const cloudPrompts: string[] = [];
    const outboundLog = createOutboundLog();

    const r = await runExtraction(
      { docId: 'd1', sensitivity: 'public', pages: longPages, chunks },
      {
        // Budget 1 on long doc (routeLongDocPages=1) sends chunk 1 local and chunk 2 cloud!
        cfg: { ...DEFAULTS, routeLongDocPages: 1, routeLocalChunkBudget: 1 },
        env: () => ({ localAvailability: 'available', online: true, localChunksUsed: 0 }),
        model: fakeModel(() => ({
          text: JSON.stringify({
            entities: [{ name: 'Edith Marlow', type: 'person', quote: 'Edith Marlow spoke at Harbor Board.' }],
            relations: []
          }),
          source: 'on_device'
        })),
        cloudModel: fakeModel((prompt) => {
          cloudPrompts.push(prompt);
          return {
            text: JSON.stringify({
              entities: [{ name: 'Oswin Hale', type: 'person', quote: 'Oswin Hale emailed' }],
              relations: []
            }),
            source: 'in_cloud'
          };
        }),
        requestConsent: async () => true,
        outboundLog,
        onRouteChange
      }
    );

    expect(onRouteChange).toHaveBeenCalledWith('cloud');
    expect(cloudPrompts[0]).toContain('[EMAIL]');
    expect(cloudPrompts[0]).not.toContain('hale@example.org');
    expect(r.chunks.local).toBe(1);
    expect(r.cloudSummary.chunks).toBe(1);
    expect(r.cloudSummary.payloads).toBe(1);
    expect(r.mentions.some((m) => m.source.inferenceSource === 'on_device')).toBe(true);
    expect(r.mentions.some((m) => m.source.inferenceSource === 'in_cloud')).toBe(true);
  });
});
