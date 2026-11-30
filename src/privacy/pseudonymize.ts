import type { Entity, EntityType, Mention } from '../types';

export interface EntityAliasSpec {
  entityId: string;
  type: EntityType;
  label: string;
  surfaces: readonly string[];
}

export interface PseudonymEntry {
  placeholder: string;
  entityId: string;
  type: EntityType;
  label: string;
}

export interface Pseudonymizer {
  pseudonymize(text: string): { text: string; replacements: number };
  restore(text: string): string;
  resolveEntityId(placeholder: string): string | undefined;
  entries(): PseudonymEntry[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds EntityAliasSpec[] from merged entities and mentions (all known surfaces + canonical label). */
export function buildAliasSpecs(entities: readonly Entity[], mentions: readonly Mention[]): EntityAliasSpec[] {
  const byId = new Map(mentions.map((m) => [m.id, m]));
  return entities.map((e) => {
    const surfaces = new Set<string>([e.label]);
    for (const mid of e.mentionIds) {
      const m = byId.get(mid);
      if (m && m.surface.trim().length > 0) surfaces.add(m.surface.trim());
    }
    return { entityId: e.id, type: e.type, label: e.label, surfaces: [...surfaces] };
  });
}

/**
 * In-memory session pseudonymizer (design 6.2, R5.2).
 * Replaces every known surface form (longest first, Unicode word-boundary aware) with PERSON_n / ORG_n.
 * Mapping is kept strictly in memory and never persisted.
 */
export function createPseudonymizer(specs: readonly EntityAliasSpec[]): Pseudonymizer {
  const sortedSpecs = [...specs].sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  const placeholderToEntry = new Map<string, PseudonymEntry>();
  const patterns: Array<{ re: RegExp; placeholder: string; len: number }> = [];

  let personIdx = 0;
  let orgIdx = 0;

  for (const spec of sortedSpecs) {
    const placeholder = spec.type === 'person' ? `PERSON_${++personIdx}` : `ORG_${++orgIdx}`;
    placeholderToEntry.set(placeholder, {
      placeholder,
      entityId: spec.entityId,
      type: spec.type,
      label: spec.label
    });

    const uniqueSurfaces = new Set<string>();
    for (const raw of [spec.label, ...spec.surfaces]) {
      const s = raw.trim();
      if (s.length > 0) uniqueSurfaces.add(s);
    }

    for (const surface of uniqueSurfaces) {
      // Unicode-aware boundaries handle trailing punctuation like "John Smith Jr." where \b fails after ".".
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(surface)}(?![\\p{L}\\p{N}_])`, 'giu');
      patterns.push({ re, placeholder, len: surface.length });
    }
  }

  // Longest surface first so "John Smith Jr." is replaced before "John Smith".
  patterns.sort((a, b) => b.len - a.len);

  const PLACEHOLDER_RE = /\b(?:PERSON|ORG)_\d+\b/g;

  return {
    pseudonymize(input: string): { text: string; replacements: number } {
      let text = input;
      let replacements = 0;
      for (const p of patterns) {
        p.re.lastIndex = 0;
        text = text.replace(p.re, () => {
          replacements++;
          return p.placeholder;
        });
      }
      return { text, replacements };
    },

    restore(input: string): string {
      return input.replace(PLACEHOLDER_RE, (ph) => placeholderToEntry.get(ph)?.label ?? ph);
    },

    resolveEntityId(placeholder: string): string | undefined {
      return placeholderToEntry.get(placeholder)?.entityId;
    },

    entries(): PseudonymEntry[] {
      return [...placeholderToEntry.values()];
    }
  };
}
