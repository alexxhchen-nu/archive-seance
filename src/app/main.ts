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
import { createGhostCard } from './panels/GhostCard';
import { createSeanceTopBar } from './panels/SeanceTopBar';
import { createSettingsPanel } from './panels/SettingsPanel';
import { PdfViewer } from './viewer/PdfViewer';
import type { GenerateLike } from '../ai/call';
import { DEFAULTS } from '../config/defaults';
import type { Config } from '../config/defaults';
import type { ConfigSource } from '../config/remoteConfig';
import { matchSelectionToNode } from '../graph/matchSelection';
import { buildEntities } from '../graph/merge';
import { toGraph } from '../graph/toGraph';
import type { Graph, GraphNode } from '../graph/toGraph';
import { loadPdfFromFile, loadPdfFromUrl, requestHostPermission } from '../pdf/loadPdf';
import { openPdf } from '../pdf/openPdf';
import type { RelationCandidate } from '../pipeline/runExtraction';
import { createOutboundLog } from '../privacy/outboundLog';
import { createDecisionStore } from '../storage/decisionStore';
import { clearAll, getIndex, putIndex } from '../storage/indexCache';
import type { Entity, Mention, MergeDecision } from '../types';

let lastIndexed: IndexSummary | undefined;
let pdfViewer: PdfViewer | undefined;
let latestGraph: Graph | undefined;
let latestMentions: Mention[] = [];
let latestEntities: Entity[] = [];
let latestRelations: RelationCandidate[] = [];

async function boot(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  let activeCfg: Config = { ...DEFAULTS };
  let activeConfigSource: ConfigSource = 'defaults';
  let activeDecisions: MergeDecision[] = [];
  const decisionStore = createDecisionStore();
  const outboundLog = createOutboundLog();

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

  // Top bar (T31 + T33)
  const summonRef: { run?: () => Promise<void> } = {};
  const topBar = createSeanceTopBar(root, {
    onSensitivityChange: () => {
      // Sensitivity state already updated inside topBar; next Summon uses it.
    },
    onSummon: () => {
      void summonRef.run?.();
    },
    onEnableDevice: () => {
      void (async () => {
        topBar.update({ runSummary: 'Downloading on-device model…' });
        try {
          await base.enableDevice((p) => topBar.update({ runSummary: `Downloading on-device model: ${Math.round(p * 100)}%` }));
          const { availability } = await base.probeAvailability();
          topBar.update({ availability, runSummary: 'On-device model ready.' });
        } catch (e) {
          topBar.update({ runSummary: e instanceof Error ? e.message : String(e) });
        }
      })();
    }
  });

  // Three-pane séance workspace (T31 + T35)
  const workspace = document.createElement('div');
  workspace.className = 'seance-workspace';
  workspace.setAttribute('data-testid', 'seance-workspace');
  const leftPane = document.createElement('aside');
  leftPane.className = 'pane pane-left';
  leftPane.setAttribute('aria-label', 'Entities, ghost details, and evidence');
  const centerPane = document.createElement('section');
  centerPane.className = 'pane pane-center';
  centerPane.setAttribute('aria-label', 'Entity network graph');
  const rightPane = document.createElement('section');
  rightPane.className = 'pane pane-right';
  rightPane.setAttribute('aria-label', 'Source PDF viewer');
  workspace.append(leftPane, centerPane, rightPane);

  // Left pane: keyboard-accessible Entity list (NFR4) + GhostCard (T32) + EvidencePanel (T24)
  const entityListCard = document.createElement('section');
  entityListCard.className = 'card';
  entityListCard.setAttribute('aria-labelledby', 'entity-list-heading');
  const entityListHeading = document.createElement('h2');
  entityListHeading.id = 'entity-list-heading';
  entityListHeading.textContent = 'Entities (keyboard list)';
  const entityListEl = document.createElement('ul');
  entityListEl.className = 'kb-entity-list';
  entityListEl.setAttribute('data-testid', 'entity-list');
  entityListCard.append(entityListHeading, entityListEl);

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

  const ghostCard = createGhostCard(leftPane, {
    onDecision: (action, ctx) => {
      if (action === 'unsure') return;
      void (async () => {
        activeDecisions = await decisionStore.saveDecision({
          docId: ctx.docId,
          aMentionKey: ctx.aMentionKey,
          bMentionKey: ctx.bMentionKey,
          decision: action,
          at: new Date().toISOString()
        });
        recomputeFromMentions();
        ghostCard.hide();
      })();
    }
  });
  leftPane.append(entityListCard, evidenceCard);

  // Center pane: D3 GraphView (T22)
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

  const selectGraphNode = (n: GraphNode): void => {
    graphSelection.textContent = `Selected node: ${n.label} (${n.type}, ${n.status}, ${n.mentions} mentions, ${n.evidenceCount} evidence)`;
    evidencePanel.showNode(n, 0);
    const first = n.evidence[0];
    if (first && pdfViewer) void pdfViewer.goTo(first);

    const ent = latestEntities.find((e) => e.id === n.entityId);
    if (n.status === 'ghost' && ent && lastIndexed) {
      ghostCard.show({
        docId: lastIndexed.docId,
        entity: ent,
        mentions: latestMentions,
        thresholds: {
          mergeAutoThreshold: activeCfg.mergeAutoThreshold,
          mergeGhostThreshold: activeCfg.mergeGhostThreshold
        },
        thresholdSource: activeConfigSource
      });
    } else {
      ghostCard.hide();
    }
  };

  const graphView = createGraphView(graphCard, {
    thresholds: {
      mergeAutoThreshold: activeCfg.mergeAutoThreshold,
      mergeGhostThreshold: activeCfg.mergeGhostThreshold
    },
    onSelectNode: selectGraphNode,
    onSelectLink: (l) => {
      ghostCard.hide();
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
  centerPane.append(graphCard);

  function renderKeyboardEntityList(graph: Graph): void {
    entityListEl.replaceChildren();
    for (const node of graph.nodes) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `kb-entity-btn ${node.status}`;
      btn.setAttribute('data-testid', 'kb-entity-btn');
      btn.setAttribute('data-node-id', node.id);
      btn.textContent = `${node.status === 'ghost' ? '? ' : ''}${node.label} (${node.type}, ${node.mentions})`;
      btn.addEventListener('click', () => {
        graphView.selectNode(node.id);
        selectGraphNode(node);
      });
      li.append(btn);
      entityListEl.append(li);
    }
  }

  function recomputeFromMentions(): void {
    if (latestMentions.length === 0) return;
    latestEntities = buildEntities(latestMentions, { cfg: activeCfg, decisions: activeDecisions });
    latestGraph = toGraph(latestEntities, latestMentions, latestRelations);
    graphView.update(latestGraph);
    renderKeyboardEntityList(latestGraph);
  }

  // Right pane: PdfViewer (T23)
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
      selectGraphNode(hit);
    }
  });
  rightPane.append(viewerCard);

  // Open PDF panel (mounted above workspace so file input is immediately accessible)
  const remember = (p: Promise<IndexSummary>): Promise<IndexSummary> =>
    p.then(async (s) => {
      lastIndexed = s;
      activeDecisions = await decisionStore.getDecisions(s.docId);
      topBar.update({ title: s.title });
      if (pdfViewer && s.bytes) {
        await pdfViewer.load(s.bytes, s.pageTexts, DEFAULTS).catch(() => undefined);
      }
      return s;
    });

  const permissions = chrome.permissions;
  const open = (bytes: Uint8Array) => openPdf(bytes, DEFAULTS);
  const cache = { getIndex: (id: string) => getIndex(id), putIndex: (i: Parameters<typeof putIndex>[0]) => putIndex(i) };
  const src = new URLSearchParams(location.search).get('src') ?? undefined;
  mountOpenPdfPanel(root, {
    cfg: DEFAULTS,
    ...(src ? { sourceUrl: src } : {}),
    indexFile: (file) => remember(loadAndIndex({ load: () => loadPdfFromFile(file, DEFAULTS), open, cache }, DEFAULTS)),
    indexUrl: (url) => remember(loadAndIndex({ load: () => loadPdfFromUrl(url, { fetch: (u, init) => fetch(u, init), permissions }, DEFAULTS), open, cache }, DEFAULTS)),
    requestPermission: (url) => requestHostPermission(permissions, url),
    clearCache: () => clearAll()
  });

  root.append(workspace);

  // Secondary cards below workspace: Privacy/Consent, Settings, Console Demo, Hybrid Probe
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

  const settingsCard = document.createElement('section');
  settingsCard.className = 'card';
  settingsCard.setAttribute('aria-labelledby', 'settings-heading');
  settingsCard.setAttribute('data-testid', 'settings-card');
  const settingsHeading = document.createElement('h2');
  settingsHeading.id = 'settings-heading';
  settingsHeading.textContent = 'Thresholds & routing settings';
  settingsCard.append(settingsHeading);
  const settingsPanel = createSettingsPanel(settingsCard, {
    onChange: (cfg, source) => {
      activeCfg = cfg;
      activeConfigSource = source;
      topBar.update({ cloudEnabled: cfg.cloudEnabled, configSource: source });
      graphView.setThresholds({
        mergeAutoThreshold: cfg.mergeAutoThreshold,
        mergeGhostThreshold: cfg.mergeGhostThreshold
      });
      recomputeFromMentions();
    }
  });
  await settingsPanel.load();

  root.append(consentCard, settingsCard);

  const summonPipeline = async (onStatus: (msg: string) => void) => {
    if (!base.firebaseOk || !demoModel) throw new Error('Firebase config missing: copy .env.example to .env.local and rebuild');
    if (!lastIndexed) throw new Error('Open a PDF before you Summon.');
    activeDecisions = await decisionStore.getDecisions(lastIndexed.docId);
    // R3.8: runs inside the Summon click, so it may initialize the on-device model.
    let { availability } = await base.probeAvailability();
    if (availability === 'downloadable' || availability === 'downloading') {
      onStatus('Preparing on-device model…');
      await base.enableDevice((p) => {
        topBar.setProgress(p);
        onStatus(`Downloading on-device model: ${Math.round(p * 100)}%`);
      });
      ({ availability } = await base.probeAvailability());
    }
    topBar.update({ availability });
    topBar.setProgress(null);
    onStatus('Extracting on-device…');
    evidencePanel.clear();
    ghostCard.hide();
    const payload = await runConsoleDemo(lastIndexed, {
      cfg: activeCfg,
      model: demoModel(),
      decisions: activeDecisions,
      env: () => ({ localAvailability: availability, online: navigator.onLine, localChunksUsed: 0 }),
      onProgress: ({ done, total }) => topBar.setProgress(total > 0 ? done / total : null),
      onGraphUpdate: (g, ms, ents, rels) => {
        latestGraph = g;
        latestMentions = ms;
        latestEntities = ents;
        latestRelations = rels;
        graphView.update(g);
        renderKeyboardEntityList(g);
      }
    });
    const solid = payload.entities.filter((e) => e.status === 'solid').length;
    topBar.update({
      runSummary: `${payload.entities.length} entities (${solid} solid, ${payload.entities.length - solid} ghost) · ` +
        `chunks local ${payload.chunks.local}/${payload.chunks.total} · pending cloud ${payload.chunks.pendingCloud}`
    });
    return payload;
  };

  const runSummonPipeline = async (onStatus: (msg: string) => void) => {
    try {
      return await summonPipeline(onStatus);
    } finally {
      topBar.clearProgress();
    }
  };

  summonRef.run = async () => {
    topBar.setBusy(true);
    try {
      await runSummonPipeline((m) => topBar.update({ runSummary: m }));
    } catch (e) {
      topBar.update({ runSummary: e instanceof Error ? e.message : String(e) });
    } finally {
      topBar.setBusy(false);
    }
  };

  mountConsoleDemoPanel(root, {
    summon: (onStatus) => runSummonPipeline(onStatus),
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
          cfg: activeCfg, model: evalModel(), flavor, gitSha: typeof sha === 'string' && sha ? sha : null,
          env: () => ({ localAvailability: availability, online: navigator.onLine, localChunksUsed: 0 })
        });
      },
      saveEval: (p) => downloadPredictions(p)
    };
  }
  mountHybridProbePanel(root, ctl);

  // Sync initial availability & online state into TopBar
  const initAvail = await base.probeAvailability().catch(() => ({ availability: 'unavailable' as const }));
  topBar.update({
    availability: initAvail.availability,
    firebaseOk: base.firebaseOk,
    online: navigator.onLine,
    cloudEnabled: activeCfg.cloudEnabled,
    configSource: activeConfigSource
  });
  window.addEventListener('online', () => topBar.update({ online: true }));
  window.addEventListener('offline', () => topBar.update({ online: false }));
}

void boot();
