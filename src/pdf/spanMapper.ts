import type { TextItemLike } from './PdfDocumentLike';

export interface ItemSpan {
  itemIndex: number;
  /** Inclusive character offset relative to itemOffsets[itemIndex]. */
  from: number;
  /** Exclusive character offset relative to itemOffsets[itemIndex]. */
  to: number;
}

export interface HighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Pure binary-search mapper from normalized page text offsets [start, end) to text-content item ranges.
 * Follows pageIndex.ts's itemOffsets contract: itemOffsets has one non-decreasing entry per item,
 * and item i occupies [itemOffsets[i], itemOffsets[i + 1] ?? pageText.length).
 * Returns [] if the span is empty or out of bounds (caller triggers the R9.5 fallback banner).
 */
export function spanToItems(
  pageText: string,
  itemOffsets: readonly number[],
  start: number,
  end: number
): ItemSpan[] {
  const n = itemOffsets.length;
  if (n === 0 || !Number.isInteger(start) || !Number.isInteger(end)) return [];
  if (start < 0 || end <= start || end > pageText.length) return [];

  const slotEnd = (i: number): number => (i + 1 < n ? (itemOffsets[i + 1] ?? pageText.length) : pageText.length);

  // Binary search for the first item whose slot end is strictly greater than `start`.
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (slotEnd(mid) <= start) lo = mid + 1;
    else hi = mid;
  }

  const out: ItemSpan[] = [];
  for (let i = lo; i < n; i++) {
    const iStart = itemOffsets[i] ?? pageText.length;
    if (iStart >= end) break;
    const iEnd = slotEnd(i);
    if (iEnd <= iStart) continue; // contribution-less item
    const clampedStart = Math.max(start, iStart);
    const clampedEnd = Math.min(end, iEnd);
    if (clampedEnd > clampedStart) {
      out.push({ itemIndex: i, from: clampedStart - iStart, to: clampedEnd - iStart });
    }
  }
  return out;
}

function applyTransform(m: readonly number[], x: number, y: number): [number, number] {
  const a = m[0] ?? 1;
  const b = m[1] ?? 0;
  const c = m[2] ?? 0;
  const d = m[3] ?? 1;
  const e = m[4] ?? 0;
  const f = m[5] ?? 0;
  return [a * x + c * y + e, b * x + d * y + f];
}

/**
 * Maps an ItemSpan on a pdf.js TextItem into a viewport-pixel rectangle (handles rotation via 4-corner AABB).
 * Returns null if the item lacks transform/width geometry.
 */
export function itemSpanToRect(
  item: TextItemLike | undefined,
  span: ItemSpan,
  slotLength: number,
  viewportTransform: readonly number[]
): HighlightRect | null {
  if (!item?.transform || item.transform.length < 6 || slotLength <= 0) return null;
  const t = item.transform;
  const tx = t[4] ?? 0;
  const ty = t[5] ?? 0;
  const w = item.width ?? 0;
  const h = Math.abs(item.height ?? 0) || Math.hypot(t[2] ?? 0, t[3] ?? 0) || Math.hypot(t[0] ?? 0, t[1] ?? 0);
  if (w <= 0 || h <= 0) return null;

  // Exclude a single trailing separator space from proportional width when the item text itself doesn't end with it.
  const denom = Math.max(1, slotLength);
  const f0 = Math.max(0, Math.min(1, span.from / denom));
  const f1 = Math.max(f0, Math.min(1, span.to / denom));
  if (f1 <= f0) return null;

  const x0 = tx + w * f0;
  const x1 = tx + w * f1;
  const corners: Array<[number, number]> = [
    applyTransform(viewportTransform, x0, ty),
    applyTransform(viewportTransform, x1, ty),
    applyTransform(viewportTransform, x0, ty + h),
    applyTransform(viewportTransform, x1, ty + h)
  ];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left;
  const height = Math.max(...ys) - top;
  if (width <= 0 || height <= 0) return null;
  return { left, top, width, height };
}
