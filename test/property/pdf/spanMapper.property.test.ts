import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildPageText } from '../../../src/pdf/pageIndex';
import { spanToItems } from '../../../src/pdf/spanMapper';

const itemArb = fc.record({
  str: fc.oneof(
    fc.constant(''),
    fc.constant('   '),
    fc.string({ minLength: 1, maxLength: 14 })
  ),
  hasEOL: fc.boolean()
});

describe('spanMapper properties (design 8)', () => {
  it('covers every character in [start, end) exactly once and reproduces the exact slice', () => {
    fc.assert(
      fc.property(
        fc.array(itemArb, { minLength: 1, maxLength: 25 }),
        fc.nat(),
        fc.nat(),
        (items, a, b) => {
          const page = buildPageText('doc', 1, { items }, { minTextCharsPerPage: 1 });
          if (page.text.length === 0) {
            expect(spanToItems(page.text, page.itemOffsets, 0, 0)).toEqual([]);
            return;
          }
          const p1 = a % page.text.length;
          const p2 = (b % page.text.length) + 1;
          const start = Math.min(p1, p2 === page.text.length ? p1 : p2);
          const end = Math.max(start + 1, Math.min(page.text.length, Math.max(p1 + 1, p2)));

          const spans = spanToItems(page.text, page.itemOffsets, start, end);
          expect(spans.length).toBeGreaterThan(0);

          // 1) Every character in [start, end) is covered exactly once (strictly contiguous, no gaps/overlaps).
          let cursor = start;
          let prevIndex = -1;
          let joined = '';
          for (const s of spans) {
            expect(s.itemIndex).toBeGreaterThan(prevIndex);
            prevIndex = s.itemIndex;
            const iStart = page.itemOffsets[s.itemIndex]!;
            const absFrom = iStart + s.from;
            const absTo = iStart + s.to;
            expect(absFrom).toBe(cursor);
            expect(absTo).toBeGreaterThan(absFrom);
            cursor = absTo;
            joined += page.text.slice(absFrom, absTo);
          }
          expect(cursor).toBe(end);

          // 2) Union of item ranges reproduces the quote after whitespace normalization (and exact slice).
          const norm = (x: string) => x.replace(/\s+/gu, ' ').trim();
          expect(joined).toBe(page.text.slice(start, end));
          expect(norm(joined)).toBe(norm(page.text.slice(start, end)));
        }
      ),
      { numRuns: 200 }
    );
  });
});
