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
import { createConsentPanel } from './panels/ConsentPanel';
import { createEvidencePanel } from './panels/EvidencePanel';
import { createSettingsPanel } from './panels/SettingsPanel';
import { PdfViewer } from './viewer/PdfViewer';
import type { GenerateLike } from '../ai/call';
import { DEFAULTS } from '../config/defaults';
import type { Config } from '../config/defaults';
import { matchSelectionToNode } from '../graph/matchSelection';
import type { Graph } from '../graph/toGraph';
import { loadPdfFromFile, loadPdfFromUrl, requestHostPermission } from '../pdf/loadPdf';
import { openPdf } from '../pdf/openPdf';
import { createOutboundLog } from '../privacy/outboundLog';
import { clearAll, getIndex, putIndex } from '../storage/indexCache';
import type { Mention } from '../types';

let lastIndexed: IndexSummary | undefined;
let pdfViewer: PdfViewer | undefined;
let latestGraph: Graph | undefined;
let latestMentions: Mention[] = [];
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

  let activeCfg: Config = { ...DEFAULTS };

  const outboundLog = createOutboundLog();
  const consentCard = document.createElement('section');
  consentCard.className = 'card';
  consentCard.setAttribute('aria-labelledby', 'consent-heading');
  consentCard.setAttribute('data-testid', 'consent-card');
  const consentHeading = document.createElement('h2');
  consentHeading.id = 'consent-heading';
  consentHeading.textContent = 'Privacy, consent & outbound log';
  const routeChip = document.createElement('span');
  routeChip.className = 'chip';
  routeChip.setAttribute('data-testid', 'chip-active-route');
  routeChip.textContent = 'Route: on-device';
  consentCard.append(consentHeading, routeChip);
  const consentPanel = createConsentPanel(consentCard, {
    onReopenLast: () => outboundLog.getLastApprovedPayload(),
    onClearLog: async () => {
      await outboundLog.clear();
      consentPanel.renderLog(await outboundLog.list(), false);
    }
  });
  consentPanel.renderLog(await outboundLog.list(), false);

  const evidenceCard = document.createElement('section');
  evidenceCard.className = 'card';
  evidenceCard.setAttribute('aria-labelledby', 'evidence-heading');
  evidenceCard.setAttribute('data-testid', 'evidence-card');
  const evidenceHeading = document.createElement('h2');
  evidenceHeading.id = 'evidence-heading';
  evidenceHeading.textContent = 'Evidence passages';
  evidenceCard.append(evidenceHeading);
  const evidencePanel = createEvidencePanel(evidenceCard, {
    onSelectEvidence: (ev) => {
      if (pdfViewer) void pdfViewer.goTo(ev);
    }
  });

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
      mergeAutoThreshold: activeCfg.mergeAutoThreshold,
      mergeGhostThreshold: activeCfg.mergeGhostThreshold
    },
    onSelectNode: (n) => {
      graphSelection.textContent = `Selected node: ${n.label} (${n.type}, ${n.status}, ${n.mentions} mentions, ${n.evidenceCount} evidence)`;
      evidencePanel.showNode(n, 0);
      const first = n.evidence[0];
      if (first && pdfViewer) void pdfViewer.goTo(first);
    },
    onSelectLink: (l) => {
      const nodeLabel = (id: string): string | undefined => latestGraph?.nodes.find((x) => x.id === id)?.label;
      graphSelection.textContent = `Selected link: ${l.label} (${l.evidenceCount} evidence)`;
      const sourceLabel = nodeLabel(l.source);
      const targetLabel = nodeLabel(l.target);
      evidencePanel.showLink(
        l,
        {
          ...(sourceLabel !== undefined ? { sourceLabel } : {}),
          ...(targetLabel !== undefined ? { targetLabel } : {})
        },
        0
      );
      const first = l.evidence[0];
      if (first && pdfViewer) void pdfViewer.goTo(first);
    }
  });

  const settingsCard = document.createElement('section');
  settingsCard.className = 'card';
  settingsCard.setAttribute('aria-labelledby', 'settings-heading');
  settingsCard.setAttribute('data-testid', 'settings-card');
  const settingsHeading = document.createElement('h2');
  settingsHeading.id = 'settings-heading';
  settingsHeading.textContent = 'Thresholds & routing settings';
  settingsCard.append(settingsHeading);
  const settingsPanel = createSettingsPanel(settingsCard, {
    onChange: (cfg) => {
      activeCfg = cfg;
      graphView.setThresholds({
        mergeAutoThreshold: cfg.mergeAutoThreshold,
        mergeGhostThreshold: cfg.mergeGhostThreshold
      });
    }
  });
  await settingsPanel.load();

  root.append(graphCard, evidenceCard, consentCard, settingsCard);

  const viewerCard = document.createElement('section');
  viewerCard.className = 'card';
  viewerCard.setAttribute('aria-labelledby', 'viewer-heading');
  viewerCard.setAttribute('data-testid', 'viewer-card');
  const viewerHeading = document.createElement('h2');
  viewerHeading.id = 'viewer-heading';
  viewerHeading.textContent = 'Source PDF viewer';
  viewerCard.append(viewerHeading);
  pdfViewer = new PdfViewer(viewerCard, {
    onTextSelect: (selectedText, page) => {
      const hit = matchSelectionToNode(selectedText, page, latestGraph, latestMentions);
      if (!hit) return;
      graphView.selectNode(hit.id);
      graphSelection.textContent = `Selected node from PDF: ${hit.label} (${hit.type}, ${hit.status})`;
      const idx = Math.max(0, hit.evidence.findIndex((e) => e.page === page));
      evidencePanel.showNode(hit, idx);
    }
  });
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
      evidencePanel.clear();
      return runConsoleDemo(lastIndexed, {
        cfg: activeCfg, model: demoModel(),
        env: () => ({ localAvailability: availability, online: navigator.onLine, localChunksUsed: 0 }),
        onGraphUpdate: (g, ms) => {
          latestGraph = g;
          latestMentions = ms;
          graphView.update(g);
        }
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
