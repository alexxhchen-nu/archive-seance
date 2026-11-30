import { describe, expect, it } from 'vitest';
import { buildAliasSpecs, createPseudonymizer } from '../../../src/privacy/pseudonymize';
import type { Entity, Mention } from '../../../src/types';

describe('pseudonymize (R5.2, design 6.2)', () => {
  it('replaces overlapping names longest-first ("John Smith Jr." vs "John Smith") and restores round-trip', () => {
    const ps = createPseudonymizer([
      { entityId: 'e1', type: 'person', label: 'John Smith', surfaces: ['John Smith', 'J. Smith'] },
      { entityId: 'e2', type: 'person', label: 'John Smith Jr.', surfaces: ['John Smith Jr.'] },
      { entityId: 'e3', type: 'org', label: 'Harbor Board', surfaces: ['Harbor Board', 'HB'] }
    ]);

    const input = 'John Smith Jr. met John Smith and J. Smith at Harbor Board (HB).';
    const { text, replacements } = ps.pseudonymize(input);

    expect(replacements).toBe(5);
    expect(text).not.toContain('John Smith');
    expect(text).not.toContain('J. Smith');
    expect(text).not.toContain('Harbor Board');
    expect(text).not.toContain('(HB)');
    expect(text).toBe('PERSON_2 met PERSON_1 and PERSON_1 at ORG_1 (ORG_1).');

    const restored = ps.restore('PERSON_2 is family of PERSON_1 and employed-by ORG_1.');
    expect(restored).toBe('John Smith Jr. is family of John Smith and employed-by Harbor Board.');
    expect(ps.resolveEntityId('PERSON_2')).toBe('e2');
    expect(ps.resolveEntityId('ORG_1')).toBe('e3');
  });

  it('builds alias specs from merged entities and mentions', () => {
    const mentions: Mention[] = [
      {
        id: 'm1',
        surface: 'E. Marlow',
        type: 'person',
        anchor: { docId: 'd1', page: 1, start: 0, end: 9, quote: 'E. Marlow' },
        sentenceId: 'd1:1:0',
        source: { route: 'local', inferenceSource: 'on_device', ocr: false }
      },
      {
        id: 'm2',
        surface: 'Edith Marlow',
        type: 'person',
        anchor: { docId: 'd1', page: 2, start: 0, end: 12, quote: 'Edith Marlow' },
        sentenceId: 'd1:2:0',
        source: { route: 'local', inferenceSource: 'on_device', ocr: false }
      }
    ];
    const entities: Entity[] = [
      { id: 'ent1', type: 'person', label: 'Edith Marlow', mentionIds: ['m1', 'm2'], status: 'ghost', confidence: 0.77 }
    ];
    const ps = createPseudonymizer(buildAliasSpecs(entities, mentions));
    const { text } = ps.pseudonymize('E. Marlow signed for Edith Marlow.');
    expect(text).toBe('PERSON_1 signed for PERSON_1.');
    expect(ps.restore(text)).toBe('Edith Marlow signed for Edith Marlow.');
  });
});
