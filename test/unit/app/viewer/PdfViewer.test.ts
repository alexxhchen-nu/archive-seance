// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PdfViewer } from '../../../../src/app/viewer/PdfViewer';
import type { PdfRenderableDocument } from '../../../../src/app/viewer/PdfViewer';
import { buildPageText } from '../../../../src/pdf/pageIndex';

function fakeDoc(): {
  doc: PdfRenderableDocument;
  destroy: ReturnType<typeof vi.fn>;
  pages: ReturnType<typeof buildPageText>[];
} {
  const page1Items = [
    { str: 'Edith Marlow', transform: [12, 0, 0, 12, 72, 700], width: 80, height: 12, hasEOL: false },
    { str: 'met Dr. Oswin Hale.', transform: [12, 0, 0, 12, 160, 700], width: 120, height: 12, hasEOL: true }
  ];
  const page2Items = [
    { str: 'Harbor Board minutes', transform: [12, 0, 0, 12, 72, 700], width: 140, height: 12, hasEOL: true }
  ];
  const p1 = buildPageText('d1', 1, { items: page1Items }, { minTextCharsPerPage: 1 });
  const p2 = buildPageText('d1', 2, { items: page2Items }, { minTextCharsPerPage: 1 });

  const destroy = vi.fn().mockResolvedValue(undefined);
  const doc: PdfRenderableDocument = {
    numPages: 2,
    getPage: vi.fn(async (n: number) => ({
      getTextContent: async () => ({ items: n === 1 ? page1Items : page2Items }),
      getViewport: ({ scale }: { scale: number }) => ({
        width: 612 * scale,
        height: 792 * scale,
        transform: [scale, 0, 0, -scale, 0, 792 * scale]
      }),
      render: () => ({ promise: Promise.resolve() })
    })),
    destroy
  };
  return { doc, destroy, pages: [p1, p2] };
}

describe('PdfViewer (T23)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('loads a PDF, navigates pages, and highlights mapped spans via goTo (R9.1-9.4)', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const { doc, pages } = fakeDoc();
    const viewer = new PdfViewer(root, { openDocument: async () => doc });

    await viewer.load(new Uint8Array([37, 80, 68, 70]), pages);
    expect(viewer.getCurrentPage()).toBe(1);
    expect(viewer.getPageCount()).toBe(2);
    expect(root.querySelector('[data-testid="pdf-page-info"]')?.textContent).toBe('Page 1 of 2');

    // Highlight "Edith Marlow" on page 1
    const res = await viewer.goTo({ page: 1, start: 0, end: 12, quote: 'Edith Marlow' });
    expect(res).toEqual({ page: 1, highlighted: true, rectCount: 1 });
    expect(root.querySelectorAll('[data-testid="pdf-highlight"]').length).toBe(1);
    expect(root.querySelector('[data-testid="pdf-fallback-banner"]')?.hasAttribute('hidden')).toBe(true);

    // Navigate to page 2 and highlight
    const res2 = await viewer.goTo({ page: 2, start: 0, end: 12, quote: 'Harbor Board' });
    expect(res2.page).toBe(2);
    expect(res2.highlighted).toBe(true);
    expect(root.querySelector('[data-testid="pdf-page-info"]')?.textContent).toBe('Page 2 of 2');

    await viewer.destroy();
  });

  it('navigates to target page and shows fallback banner when span cannot be mapped (R9.5)', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const { doc, pages } = fakeDoc();
    const viewer = new PdfViewer(root, { openDocument: async () => doc });
    await viewer.load(new Uint8Array([37, 80, 68, 70]), pages);

    // Out-of-bounds offsets trigger fallback banner while still navigating to page 2
    const res = await viewer.goTo({ page: 2, start: 999, end: 1020, quote: 'Unmapped quote text' });
    expect(res).toEqual({ page: 2, highlighted: false, rectCount: 0 });
    expect(viewer.getCurrentPage()).toBe(2);
    const banner = root.querySelector('[data-testid="pdf-fallback-banner"]')!;
    expect(banner.hasAttribute('hidden')).toBe(false);
    expect(banner.textContent).toContain('page 2');
    expect(banner.textContent).toContain('Unmapped quote text');

    await viewer.destroy();
  });
});
