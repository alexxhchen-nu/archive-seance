import type { Config } from '../../config/defaults';
import { DEFAULTS } from '../../config/defaults';
import { openPdf } from '../../pdf/openPdf';
import type { OpenedPdf } from '../../pdf/openPdf';
import type { TextContentLike } from '../../pdf/PdfDocumentLike';
import { itemSpanToRect, spanToItems } from '../../pdf/spanMapper';
import type { PageText } from '../../types';

export interface PdfViewportLike {
  width: number;
  height: number;
  transform: number[];
}

export interface PdfRenderablePage {
  getTextContent(): Promise<TextContentLike>;
  getViewport(params: { scale: number }): PdfViewportLike;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewportLike;
    canvas?: HTMLCanvasElement;
  }): { promise: Promise<void>; cancel?: () => void };
}

export interface PdfRenderableDocument {
  numPages: number;
  getPage(n: number): Promise<PdfRenderablePage>;
  destroy(): Promise<void>;
}

export interface GoToTarget {
  page: number;
  start?: number;
  end?: number;
  quote?: string;
}

export interface GoToResult {
  page: number;
  highlighted: boolean;
  rectCount: number;
}

export interface PdfViewerOptions {
  scale?: number;
  openDocument?: (bytes: Uint8Array, cfg: Pick<Config, 'maxPdfPages'>) => Promise<PdfRenderableDocument>;
  onTextSelect?: (selectedText: string, page: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

const defaultOpenDocument = (bytes: Uint8Array, cfg: Pick<Config, 'maxPdfPages'>): Promise<PdfRenderableDocument> =>
  openPdf(bytes, cfg) as unknown as Promise<OpenedPdf & PdfRenderableDocument>;

/**
 * Embedded pdf.js viewer with bundled worker, offset-to-item highlight overlays,
 * and R9.5 fallback banner when a quote cannot be mapped onto the text layer.
 */
export class PdfViewer {
  private readonly root: HTMLElement;
  private readonly openDocument: (bytes: Uint8Array, cfg: Pick<Config, 'maxPdfPages'>) => Promise<PdfRenderableDocument>;
  private readonly onTextSelect: ((selectedText: string, page: number) => void) | undefined;

  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly pageInfo: HTMLSpanElement;
  private readonly zoomOutBtn: HTMLButtonElement;
  private readonly zoomInBtn: HTMLButtonElement;
  private readonly fallbackBanner: HTMLDivElement;
  private readonly pageContainer: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly highlightLayer: HTMLDivElement;
  private readonly textLayer: HTMLDivElement;
  private readonly emptyMsg: HTMLParagraphElement;

  private doc: PdfRenderableDocument | null = null;
  private pageTexts = new Map<number, PageText>();
  private currentPage = 0;
  private scale: number;
  private lastTarget: GoToTarget | null = null;
  private activeRender: { cancel?: () => void } | null = null;
  private renderSeq = 0;

  constructor(container: HTMLElement, options: PdfViewerOptions = {}) {
    this.openDocument = options.openDocument ?? defaultOpenDocument;
    this.onTextSelect = options.onTextSelect;
    this.scale = options.scale ?? 1.25;

    this.root = el('div', { class: 'pdf-viewer', 'data-testid': 'pdf-viewer' });

    const nav = el('div', { class: 'pdf-viewer-nav controls' });
    this.prevBtn = el('button', { type: 'button', disabled: '', 'data-testid': 'pdf-prev' }, 'Prev');
    this.pageInfo = el('span', { class: 'meta', 'data-testid': 'pdf-page-info' }, 'No PDF loaded');
    this.nextBtn = el('button', { type: 'button', disabled: '', 'data-testid': 'pdf-next' }, 'Next');
    this.zoomOutBtn = el('button', { type: 'button', disabled: '', 'aria-label': 'Zoom out', 'data-testid': 'pdf-zoom-out' }, '−');
    this.zoomInBtn = el('button', { type: 'button', disabled: '', 'aria-label': 'Zoom in', 'data-testid': 'pdf-zoom-in' }, '+');
    nav.append(this.prevBtn, this.pageInfo, this.nextBtn, this.zoomOutBtn, this.zoomInBtn);

    this.fallbackBanner = el('div', {
      class: 'pdf-fallback-banner',
      role: 'status',
      'data-testid': 'pdf-fallback-banner',
      hidden: ''
    });

    const viewportWrap = el('div', { class: 'pdf-viewer-stage' });
    this.emptyMsg = el('p', { class: 'meta pdf-viewer-empty', 'data-testid': 'pdf-viewer-empty' }, 'Open a PDF to view pages and source highlights.');
    this.pageContainer = el('div', { class: 'pdf-page-container', hidden: '' });
    this.canvas = el('canvas', { class: 'pdf-canvas', 'data-testid': 'pdf-canvas' });
    this.highlightLayer = el('div', { class: 'pdf-highlight-layer', 'data-testid': 'pdf-highlight-layer' });
    this.textLayer = el('div', { class: 'pdf-text-layer', 'data-testid': 'pdf-text-layer' });
    this.pageContainer.append(this.canvas, this.highlightLayer, this.textLayer);
    viewportWrap.append(this.emptyMsg, this.pageContainer);

    this.root.append(nav, this.fallbackBanner, viewportWrap);
    container.append(this.root);

    this.prevBtn.addEventListener('click', () => {
      if (this.currentPage > 1) void this.goTo({ page: this.currentPage - 1 });
    });
    this.nextBtn.addEventListener('click', () => {
      if (this.doc && this.currentPage < this.doc.numPages) void this.goTo({ page: this.currentPage + 1 });
    });
    this.zoomOutBtn.addEventListener('click', () => {
      if (!this.doc) return;
      this.scale = Math.max(0.5, Math.round((this.scale - 0.25) * 100) / 100);
      void this.goTo(this.lastTarget ?? { page: this.currentPage || 1 });
    });
    this.zoomInBtn.addEventListener('click', () => {
      if (!this.doc) return;
      this.scale = Math.min(3, Math.round((this.scale + 0.25) * 100) / 100);
      void this.goTo(this.lastTarget ?? { page: this.currentPage || 1 });
    });

    this.textLayer.addEventListener('mouseup', () => {
      if (!this.onTextSelect || this.currentPage < 1) return;
      const sel = window.getSelection()?.toString().trim() ?? '';
      if (sel.length > 0) this.onTextSelect(sel, this.currentPage);
    });
  }

  async load(
    bytes: Uint8Array,
    pages: readonly PageText[],
    cfg: Pick<Config, 'maxPdfPages'> = DEFAULTS
  ): Promise<void> {
    await this.closeDoc();
    this.pageTexts = new Map(pages.map((p) => [p.page, p]));
    this.doc = await this.openDocument(bytes, cfg);
    this.emptyMsg.hidden = true;
    this.pageContainer.hidden = false;
    this.zoomOutBtn.disabled = false;
    this.zoomInBtn.disabled = false;
    await this.goTo({ page: 1 });
  }

  async goTo(target: GoToTarget): Promise<GoToResult> {
    if (!this.doc) return { page: 0, highlighted: false, rectCount: 0 };
    const seq = ++this.renderSeq;
    const pageNum = Math.max(1, Math.min(this.doc.numPages, Math.floor(target.page)));
    this.currentPage = pageNum;
    this.lastTarget = { ...target, page: pageNum };
    this.updateNav();

    this.highlightLayer.replaceChildren();
    this.textLayer.replaceChildren();
    this.hideFallback();

    if (this.activeRender?.cancel) {
      try {
        this.activeRender.cancel();
      } catch {
        // ignore cancel races
      }
      this.activeRender = null;
    }

    const page = await this.doc.getPage(pageNum);
    if (seq !== this.renderSeq) return { page: pageNum, highlighted: false, rectCount: 0 };

    const viewport = page.getViewport({ scale: this.scale });
    this.pageContainer.style.width = `${viewport.width}px`;
    this.pageContainer.style.height = `${viewport.height}px`;
    this.canvas.width = Math.max(1, Math.ceil(viewport.width));
    this.canvas.height = Math.max(1, Math.ceil(viewport.height));

    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      const task = page.render({ canvasContext: ctx, viewport, canvas: this.canvas });
      this.activeRender = task;
      try {
        await task.promise;
      } catch (e) {
        if (seq !== this.renderSeq) return { page: pageNum, highlighted: false, rectCount: 0 };
        throw e;
      } finally {
        if (this.activeRender === task) this.activeRender = null;
      }
    }
    if (seq !== this.renderSeq) return { page: pageNum, highlighted: false, rectCount: 0 };

    const textContent = await page.getTextContent();
    if (seq !== this.renderSeq) return { page: pageNum, highlighted: false, rectCount: 0 };

    this.renderTextLayer(textContent, viewport.transform);

    const wantsHighlight = target.start !== undefined && target.end !== undefined;
    if (!wantsHighlight) {
      return { page: pageNum, highlighted: false, rectCount: 0 };
    }

    const pageText = this.pageTexts.get(pageNum);
    const spans =
      pageText && pageText.status === 'ok' && pageText.itemOffsets.length === textContent.items.length
        ? spanToItems(pageText.text, pageText.itemOffsets, target.start!, target.end!)
        : [];

    let rectCount = 0;
    let firstBox: HTMLDivElement | null = null;
    if (pageText && spans.length > 0) {
      const n = pageText.itemOffsets.length;
      for (const s of spans) {
        const iStart = pageText.itemOffsets[s.itemIndex] ?? 0;
        const iEnd = s.itemIndex + 1 < n ? (pageText.itemOffsets[s.itemIndex + 1] ?? pageText.text.length) : pageText.text.length;
        const rect = itemSpanToRect(textContent.items[s.itemIndex], s, iEnd - iStart, viewport.transform);
        if (!rect) continue;
        const box = el('div', {
          class: 'pdf-highlight',
          'data-testid': 'pdf-highlight',
          'data-item-index': String(s.itemIndex)
        });
        box.style.left = `${rect.left}px`;
        box.style.top = `${rect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        this.highlightLayer.append(box);
        if (!firstBox) firstBox = box;
        rectCount++;
      }
    }

    if (rectCount === 0) {
      // R9.5: still navigated to target page; show fallback banner with the quote.
      const fallbackQuote = target.quote?.trim() || (pageText ? pageText.text.slice(target.start!, target.end!).trim() : '');
      this.showFallback(pageNum, fallbackQuote);
      return { page: pageNum, highlighted: false, rectCount: 0 };
    }

    firstBox?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    return { page: pageNum, highlighted: true, rectCount };
  }

  getCurrentPage(): number {
    return this.currentPage;
  }

  getPageCount(): number {
    return this.doc?.numPages ?? 0;
  }

  async destroy(): Promise<void> {
    this.renderSeq++;
    await this.closeDoc();
    this.root.remove();
  }

  private renderTextLayer(textContent: TextContentLike, viewportTransform: readonly number[]): void {
    for (let i = 0; i < textContent.items.length; i++) {
      const item = textContent.items[i];
      if (!item?.str) continue;
      const rect = itemSpanToRect(item, { itemIndex: i, from: 0, to: item.str.length }, item.str.length, viewportTransform);
      if (!rect) continue;
      const span = el('span', { class: 'pdf-text-item' }, item.str);
      span.style.left = `${rect.left}px`;
      span.style.top = `${rect.top}px`;
      span.style.width = `${rect.width}px`;
      span.style.height = `${rect.height}px`;
      span.style.fontSize = `${Math.max(8, rect.height)}px`;
      this.textLayer.append(span);
    }
  }

  private updateNav(): void {
    const total = this.doc?.numPages ?? 0;
    this.pageInfo.textContent = total > 0 ? `Page ${this.currentPage} of ${total}` : 'No PDF loaded';
    this.prevBtn.disabled = this.currentPage <= 1;
    this.nextBtn.disabled = total === 0 || this.currentPage >= total;
  }

  private showFallback(page: number, quote: string): void {
    this.fallbackBanner.textContent = quote
      ? `Could not map exact highlight on page ${page}. Quote: “${quote}”`
      : `Could not map exact highlight on page ${page}.`;
    this.fallbackBanner.hidden = false;
  }

  private hideFallback(): void {
    this.fallbackBanner.textContent = '';
    this.fallbackBanner.hidden = true;
  }

  private async closeDoc(): Promise<void> {
    if (this.activeRender?.cancel) {
      try {
        this.activeRender.cancel();
      } catch {
        // ignore
      }
      this.activeRender = null;
    }
    if (this.doc) {
      const d = this.doc;
      this.doc = null;
      await d.destroy().catch(() => undefined);
    }
    this.currentPage = 0;
    this.lastTarget = null;
    this.updateNav();
  }
}
