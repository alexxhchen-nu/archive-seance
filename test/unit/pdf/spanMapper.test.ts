import { describe, expect, it } from 'vitest';
import { buildPageText } from '../../../src/pdf/pageIndex';
import { itemSpanToRect, spanToItems } from '../../../src/pdf/spanMapper';

describe('spanToItems', () => {
  it('maps spans at exact item boundaries and across multiple items', () => {
    const page = buildPageText(
      'd',
      1,
      {
        items: [
          { str: 'Edith', hasEOL: false },
          { str: '', hasEOL: false }, // contribution-less
          { str: ' ', hasEOL: false }, // whitespace-only
          { str: 'Marlow', hasEOL: true },
          { str: 'met', hasEOL: false }
        ]
      },
      { minTextCharsPerPage: 1 }
    );
    // page.text === 'Edith Marlow met'
    expect(page.text).toBe('Edith Marlow met');

    // Exact first item
    expect(spanToItems(page.text, page.itemOffsets, 0, 5)).toEqual([{ itemIndex: 0, from: 0, to: 5 }]);

    // Spanning across items 0, whitespace item 2, and 3 (skipping empty item 1)
    const spans = spanToItems(page.text, page.itemOffsets, 3, 12);
    expect(spans.map((s) => s.itemIndex)).toEqual([0, 2, 3]);
    const reconstructed = spans
      .map((s) => page.text.slice(page.itemOffsets[s.itemIndex]! + s.from, page.itemOffsets[s.itemIndex]! + s.to))
      .join('');
    expect(reconstructed).toBe(page.text.slice(3, 12));

    // Exact last item
    const lastStart = page.text.indexOf('met');
    expect(spanToItems(page.text, page.itemOffsets, lastStart, page.text.length)).toEqual([
      { itemIndex: 4, from: 0, to: 3 }
    ]);
  });

  it('returns [] for empty, inverted, or out-of-bounds spans', () => {
    expect(spanToItems('abc', [0], 1, 1)).toEqual([]);
    expect(spanToItems('abc', [0], 2, 1)).toEqual([]);
    expect(spanToItems('abc', [0], -1, 2)).toEqual([]);
    expect(spanToItems('abc', [0], 0, 4)).toEqual([]);
    expect(spanToItems('abc', [], 0, 2)).toEqual([]);
  });
});

describe('itemSpanToRect', () => {
  it('projects an upright PDF text item range into viewport pixels', () => {
    // Standard pdf.js viewport at scale 1 on a 612x792 page: [1, 0, 0, -1, 0, 792]
    const vp = [1, 0, 0, -1, 0, 792];
    const item = { str: 'Marlow', transform: [12, 0, 0, 12, 100, 700], width: 60, height: 12 };
    const full = itemSpanToRect(item, { itemIndex: 0, from: 0, to: 6 }, 6, vp);
    expect(full).toEqual({ left: 100, top: 80, width: 60, height: 12 });

    const half = itemSpanToRect(item, { itemIndex: 0, from: 3, to: 6 }, 6, vp);
    expect(half).toEqual({ left: 130, top: 80, width: 30, height: 12 });
  });

  it('returns null when geometry is missing', () => {
    expect(itemSpanToRect({ str: 'x' }, { itemIndex: 0, from: 0, to: 1 }, 1, [1, 0, 0, -1, 0, 792])).toBeNull();
    expect(itemSpanToRect(undefined, { itemIndex: 0, from: 0, to: 1 }, 1, [1, 0, 0, -1, 0, 792])).toBeNull();
  });
});
