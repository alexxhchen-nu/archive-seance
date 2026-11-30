const EXTRACTION_RULES = [
  'You extract people and organizations from archival text.',
  'Rules: Only use the text below. Copy "quote" verbatim from the text (one sentence or phrase containing the name).',
  'Return JSON matching the schema. If nothing is present, return empty arrays. Do not guess.',
  'Relation labels: employed-by, member-of, family, business-partner, met-with, communicated-with.',
  'Only output a relation if a single sentence states it.'
];

export const RETRY_INSTRUCTION = 'Return only valid JSON matching the schema.';

/** Design 5.5 extraction prompt. */
export function buildExtractionPrompt(chunkText: string): string {
  return [...EXTRACTION_RULES, '', 'TEXT:', '<<<', chunkText, '>>>'].join('\n');
}

/** Second attempt after invalid output or a failed call (R4.8). */
export function buildRetryPrompt(chunkText: string): string {
  return `${buildExtractionPrompt(chunkText)}\n${RETRY_INSTRUCTION}`;
}

export interface CrossPagePromptPair {
  pairId: string;
  entityA: string;
  entityB: string;
  snippets: ReadonlyArray<{ snippetId: string; text: string }>;
}

const CROSS_PAGE_RULES = [
  'You label relations between pairs of entities using only the numbered snippets below.',
  'Allowed labels: employed-by, member-of, family, business-partner, met-with, communicated-with, mentioned-together, none.',
  'For each pair, cite the exact snippetId supporting the label. If no relation is supported, use "none".',
  'Return JSON matching the schema.'
];

/** Design 5.5 cross-page pair-labeling prompt (R6.3). */
export function buildCrossPagePrompt(pairs: readonly CrossPagePromptPair[]): string {
  const blocks = pairs.map((p) => {
    const lines = [`PAIR ${p.pairId}: ${p.entityA} <-> ${p.entityB}`];
    for (const s of p.snippets) lines.push(`  [${s.snippetId}] ${s.text}`);
    return lines.join('\n');
  });
  return [...CROSS_PAGE_RULES, '', ...blocks].join('\n');
}

/** Design 5.5 gray-zone merge verdict prompt (T28, R7.1, R7.8). */
export function buildVerdictPrompt(nameA: string, contextA: string, nameB: string, contextB: string): string {
  return [
    'Decide whether the two mentions below refer to the same real-world entity.',
    'Return JSON matching the schema with verdict: "same", "different", or "unsure". Do not guess.',
    '',
    `A: ${nameA}`,
    `Context A: <<<${contextA}>>>`,
    '',
    `B: ${nameB}`,
    `Context B: <<<${contextB}>>>`
  ].join('\n');
}


