# Archive Séance — #BuildHybridAI Submission Write-Up

> **Platform:** Web (Chrome Manifest V3 Extension)  
> **Repository:** https://github.com/alexxhchen-nu/archive-seance (Apache-2.0)

---

## Inspiration & Value Proposition

Investigative journalists, historians, and archivists routinely sift through hundreds of pages of public-archive PDFs—meeting minutes, declassified memos, commission reports—trying to map who is connected to whom. General-purpose chatbots fail this workflow in two ways:
1. **Privacy & custody:** Sensitive documents cannot be uploaded wholesale to a cloud API.
2. **Silent errors:** Unanchored extractions and aggressive entity merging quietly rewrite history when a model guesses that *"E. Marlow"* and *"Edith Marlow"* are the same person without showing proof.

**Archive Séance** turns any opened PDF into an interactive, source-linked entity-and-relation network directly inside a Chrome MV3 extension—keeping sensitive documents strictly on-device via Chrome's Prompt API (Gemini Nano) and using Firebase AI Logic hybrid inference to scale public-archive documents with explicit redaction and user consent.

---

## How Firebase AI Logic Is Used

Archive Séance uses the official **Firebase JS SDK (`firebase@13.4.0`, `firebase/ai`)** in the extension's self-contained app page (`src/app/main.ts`, never in the MV3 service worker):

- **Explicit Inference Modes (`src/ai/models.ts`, `src/ai/call.ts`):**
  - `InferenceMode.ONLY_ON_DEVICE` for all sensitive-document calls and local-route chunks. We never use `PREFER_ON_DEVICE` on sensitive documents so a silent cloud fallback is impossible.
  - `InferenceMode.PREFER_ON_DEVICE` for the hybrid probe.
  - `InferenceMode.ONLY_IN_CLOUD` (`gemini-3.5-flash-lite`, configurable) for public-archive overflow chunks, Stage B cross-page relation labeling, and public gray-zone adjudication.
- **User-Gesture On-Device Model Initialization (`src/ai/firebase.ts`, `src/app/main.ts`):**
  - `initializeDeviceModel()` is called only from a user click (**Summon** or **Enable on-device AI**) with download-progress reporting.
- **Unified Structured Output (`src/ai/schemas.ts`, `src/ai/validators.ts`):**
  - A single plain JSON Schema drives both `onDeviceParams.promptOptions.responseConstraint` (Gemini Nano) and `inCloudParams.generationConfig.responseSchema` + `responseMimeType: 'application/json'` (Gemini cloud). Every model output is validated in code at the boundary.
- **Per-Call Provenance (`response.inferenceSource`):**
  - Every call records `response.inferenceSource` (`on_device` vs `in_cloud`). Runtime assertions (`assertPrivacy`, `assertModeHonored`) throw `PrivacyInvariantError` if a sensitive document ever yields `in_cloud`.
- **Firebase App Check (`src/ai/firebase.ts`):**
  - App Check is initialized before any `GenerativeModel` is created, using the debug provider via an untracked build-time env var (`VITE_APPCHECK_DEBUG_TOKEN`). No reCAPTCHA remote script is bundled (enforced by CI via `npm run check:bundle-rhc` and `npm run check:secrets` to satisfy Chrome Web Store MV3 rules).
- **Firebase Remote Config + Local Settings (`src/config/remoteConfig.ts`, `src/config/validate.ts`, `src/app/panels/SettingsPanel.ts`):**
  - Guarded by `isSupported()` and a 3-second timeout, validating 8 parameters (routing budget, max chunk chars, cloud kill switch, merge thresholds) with automatic fallback to `DEFAULTS`. An always-available local **Settings** panel edits the same 8 validated keys in `chrome.storage.local`.

---

## Local vs. Cloud Hybrid Split

| Document / Task | Route | Privacy & Safeguards |
|---|---|---|
| **Sensitive PDF** (any task) | **100% On-device** (`ONLY_ON_DEVICE`) | Exhaustive router table + fast-check property test + runtime `PrivacyInvariantError`. Works fully offline. |
| **Public PDF — Stage A chunks** | **On-device first**, overflow to **Cloud** beyond local budget or max chunk size | Mid-run status chip flips to `cloud` when first cloud chunk queues. Redacted in code (`[EMAIL]`, `[PHONE]`, `[ID]`, `[ACCOUNT]` w/ Luhn, `[ADDRESS]`, `[DOB]`), consent-gated before sending, concurrency 3, 429 exponential backoff, App Check 401/403 circuit-breaker. |
| **Public PDF — Stage B cross-page relations** | **Cloud** (or `local_only` via config) | Only sentence-window snippets (±1 sentence, never whole pages), redacted AND pseudonymized (`PERSON_n` / `ORG_n` kept in memory only), gated by a verbatim **Consent dialog** ("Send redacted snippets") and logged in the **Outbound log** (metadata only; last approved payload inspectable in memory, never written to disk). |

---

## Key Features

- **Zero-Hallucination Source Grounding:** The model never outputs character offsets—only verbatim quotes. Code locates each quote in the normalized PDF page text (`src/pdf/locateQuote.ts`), drops unanchored items, and maps offsets to `pdf.js` text-layer rectangles via binary search (`src/pdf/spanMapper.ts`). Clicking any node, edge, or evidence item highlights the exact passage in the embedded `PdfViewer`; selecting text in the PDF highlights the matching node in the graph.
- **Transparent Ghost Nodes:** Entity merging uses deterministic hierarchical complete-linkage clustering (`src/graph/cluster.ts`, `src/graph/confidence.ts`) with optional gray-zone adjudication capped at 0.15 weight. Uncertain merges render as translucent dashed **ghost nodes** with a `?` glyph; clicking a ghost opens its weakest-link score breakdown, active thresholds + source, and **Confirm same / Split / Not sure** buttons persisted by PDF SHA-256 hash.
- **Incremental D3 Force Network:** Nodes and edges appear as chunks complete (`src/app/graph/GraphView.ts`), with circle=person / square=org, size=mentions, route badges (`on-device` / `cloud` / `on-device + cloud`), search/filters, legend, keyboard entity list, and Canvas fallback above 400 nodes.

---

## Verification & Honesty

- **Automated Verification:** TypeScript strict (`tsc --noEmit`), ESLint, **800+ Vitest unit & fast-check property tests**, **71/71 Playwright Chrome extension E2E checks**, `npm run check:secrets`, and `npm run check:bundle-rhc` all pass in CI.
- **Real Defects Caught by Property-Based Testing:** Documented in `docs/PBT_FINDINGS.md` (hierarchical clustering monotonicity fix; adjacent SSN + Luhn card redaction idempotence fix).
- **Evaluation Status (`docs/EVAL.md`):** The human-reviewed NHPRC gold fixture and `npm run eval` scoring CLI are wired and tested; live precision/recall and wall-clock timings remain marked **"not yet measured"** until exported from a live Chrome Gemini Nano run (no synthetic or estimated numbers are claimed).

---

## Judge Testing Instructions (≤ 10 Steps)

1. Clone `https://github.com/alexxhchen-nu/archive-seance` and run `npm ci`.
2. **Quick offline/mock check (no Firebase project needed):** Run `npm run build:mock`, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist-mock/`.
3. Click the **Archive Séance** toolbar icon, open `test/fixtures/eval/harbor-eval-minutes.pdf`, and click **Summon**.
4. Observe the D3 network grow with solid and ghost nodes, click a node to highlight its exact sentence in the PDF viewer, and click a ghost node to test **Confirm same / Split**.
5. **Real Firebase AI Logic build:** Copy `.env.example` to `.env.local`, fill in your Firebase web app config (AI Logic enabled with Gemini Developer API + App Check enforced) and your registered `VITE_APPCHECK_DEBUG_TOKEN`.
6. Run `npm run build` and load `dist/` unpacked in Chrome ≥ 139 (with Prompt API / Gemini Nano enabled for on-device runs).
7. Open a public-archive PDF from `docs/DEMO_SOURCES.md` and run **Summon** (see `src/ai/firebase.ts` and `src/ai/call.ts` for the Firebase AI Logic call sites).

---

## Demo Video Description (Copy-Paste for YouTube)

> **Archive Séance** — Chrome MV3 extension turning public-archive PDFs into source-linked entity networks with **Firebase AI Logic** hybrid inference (Gemini Nano on-device + Gemini cloud), deterministic PII redaction, and transparent ghost-node merging.
>
> - GitHub (Apache-2.0): https://github.com/alexxhchen-nu/archive-seance
> - Demo video crafted with `video-shotcraft` by [@VincentWei93](https://x.com/VincentWei93) (Douyin: [@Vincent](https://www.douyin.com/user/MS4wLjABAAAAK1pkjBxilk2Oi_9h_vFyD-lTAu9CTlvhmOtkosDvvxg) · Xiaohongshu: [@Vincent](https://xhslink.cn/m/At9iP2d5C1V))

