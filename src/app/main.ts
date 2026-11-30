import './styles.css';
import { mountHybridProbePanel } from './panels/HybridProbePanel';
import type { ProbeController } from './panels/HybridProbePanel';
import { mountOpenPdfPanel } from './panels/OpenPdfPanel';
import { loadAndIndex } from './loadAndIndex';
import type { IndexSummary } from './loadAndIndex';
import { downloadPredictions, runEvalExport } from './evalExport';
import { downloadDemoPayload, runConsoleDemo } from './consoleDemo';
import { createGraphView } from './graph/GraphView';
import { mountConsoleDemoPanel } from './panels/ConsoleDemoPanel';
import { PdfViewer } from './viewer/PdfViewer';
import type { GenerateLike } from '../ai/call';
import { DEFAULTS } from '../config/defaults';
import { loadPdfFromFile, loadPdfFromUrl, requestHostPermission } from '../pdf/loadPdf';
import { openPdf } from '../pdf/openPdf';
import { clearAll, getIndex, putIndex } from '../storage/indexCache';

let lastIndexed: IndexSummary | undefined;
let pdfViewer: PdfViewer | undefined;
const remember = (p: Promise<IndexSummary>): Promise<IndexSummary> =>
  p.then(async (s) => {
    lastIndexed = s;
    if (pdfViewer && s.bytes) {
      await pdfViewer.load(s.bytes, s.pageTexts, DEFAULTS).catch(() => undefined);
    }
    return s;
  });

function mountPdf(root: HTMLElement): void {
  const cfg = DEFAULTS;
  const permissions = chrome.permissions;
  const open = (bytes: Uint8Array) => openPdf(bytes, cfg);
  const cache = { getIndex: (id: string) => getIndex(id), putIndex: (i: Parameters<typeof putIndex>[0]) => putIndex(i) };
  const src = new URLSearchParams(location.search).get('src') ?? undefined;
  mountOpenPdfPanel(root, {
    cfg,
    ...(src ? { sourceUrl: src } : {}),
    indexFile: (file) => remember(loadAndIndex({ load: () => loadPdfFromFile(file, cfg), open, cache }, cfg)),
    indexUrl: (url) => remember(loadAndIndex({ load: () => loadPdfFromUrl(url, { fetch: (u, init) => fetch(u, init), permissions }, cfg), open, cache }, cfg)),
    requestPermission: (url) => requestHostPermission(permissions, url),
    clearCache: () => clearAll()
  });
}

async function boot(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;
  mountPdf(root);

  const graphCard = document.createElement('section');
  graphCard.className = 'card';
  graphCard.setAttribute('aria-labelledby', 'graph-heading');
  graphCard.setAttribute('data-testid', 'graph-card');
  const graphHeading = document.createElement('h2');
  graphHeading.id = 'graph-heading';
  graphHeading.textContent = 'Entity network';
  const graphSelection = document.createElement('p');
  graphSelection.className = 'meta';
  graphSelection.setAttribute('data-testid', 'graph-selection');
  graphCard.append(graphHeading, graphSelection);
  const graphView = createGraphView(graphCard, {
    thresholds: {
      mergeAutoThreshold: DEFAULTS.mergeAutoThreshold,
      mergeGhostThreshold: DEFAULTS.mergeGhostThreshold
    },
    onSelectNode: (n) => {
      graphSelection.textContent = `Selected node: ${n.label} (${n.type}, ${n.status}, ${n.mentions} mentions, ${n.evidenceCount} evidence)`;
      const first = n.evidence[0];
      if (first && pdfViewer) void pdfViewer.goTo(first);
    },
    onSelectLink: (l) => {
      graphSelection.textContent = `Selected link: ${l.label} (${l.evidenceCount} evidence)`;
      const first = l.evidence[0];
      if (first && pdfViewer) void pdfViewer.goTo(first);
    }
  });
  root.append(graphCard);

  const viewerCard = document.createElement('section');
  viewerCard.className = 'card';
  viewerCard.setAttribute('aria-labelledby', 'viewer-heading');
  viewerCard.setAttribute('data-testid', 'viewer-card');
  const viewerHeading = document.createElement('h2');
  viewerHeading.id = 'viewer-heading';
  viewerHeading.textContent = 'Source PDF viewer';
  viewerCard.append(viewerHeading);
  pdfViewer = new PdfViewer(viewerCard);
  root.append(viewerCard);

  let ctl: ProbeController & { evalModel?: () => GenerateLike; demoModel?: () => GenerateLike };
  if (import.meta.env.MODE === 'mock') {
    const { createMockController } = await import('../ai/mock/mockFirebase');
    ctl = createMockController(location.search);
  } else {
    const { createRealController } = await import('./realController');
    ctl = createRealController(import.meta.env);
  }
  const base = ctl;
  const demoModel = ctl.demoModel ?? ctl.evalModel;
  mountConsoleDemoPanel(root, {
    summon: async (onStatus) => {
      if (!base.firebaseOk || !demoModel) throw new Error('Firebase config missing: copy .env.example to .env.local and rebuild');
      if (!lastIndexed) throw new Error('Open a PDF before you Summon.');
      // R3.8: this runs inside the Summon click, so it may initialize the on-device model.
      let { availability } = await base.probeAvailability();
      if (availability === 'downloadable' || availability === 'downloading') {
        onStatus('Preparing on-device model…');
        await base.enableDevice((p) => onStatus(`Downloading on-device model: ${Math.round(p * 100)}%`));
        ({ availability } = await base.probeAvailability());
      }
      onStatus('Extracting on-device…');
      return runConsoleDemo(lastIndexed, {
        cfg: DEFAULTS, model: demoModel(),
        env: () => ({ localAvailability: availability, online: navigator.onLine, localChunksUsed: 0 }),
        onGraphUpdate: (g) => graphView.update(g)
      });
    },
    download: (p) => downloadDemoPayload(p)
  });
  const evalModel = ctl.evalModel;
  if (ctl.firebaseOk && evalModel) {
    const flavor = import.meta.env.MODE === 'mock' ? 'mock' : 'real';
    const sha = (import.meta.env as Record<string, unknown>).VITE_GIT_SHA;
    ctl = {
      ...ctl,
      exportEval: async (mode) => {
        if (!lastIndexed) throw new Error('Open the NHPRC PDF before exporting an eval run.');
        const { availability } = await ctl.probeAvailability();
        return runEvalExport(lastIndexed, mode, {
          cfg: DEFAULTS, model: evalModel(), flavor, gitSha: typeof sha === 'string' && sha ? sha : null,
          env: () => ({ localAvailability: availability, online: navigator.onLine, localChunksUsed: 0 })
        });
      },
      saveEval: (p) => downloadPredictions(p)
    };
  }
  mountHybridProbePanel(root, ctl);
}

void boot();
