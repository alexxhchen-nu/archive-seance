# How Kiro Was Used — Archive Séance (Kiroween 2026)

> **Category:** Resurrection (resurrecting slow, manual archival index-card cross-referencing into a local-first, source-verified séance board for public-archive PDFs)  
> **Repository:** https://github.com/alexxhchen-nu/archive-seance (`.kiro/` tracked in full, never ignored)

---

## 1. Spec-Driven Development (`.kiro/specs/archive-seance/`)

Instead of ad-hoc vibe coding, every module in Archive Séance was built from a three-file Kiro spec committed from the start of the repository:

- **`requirements.md`:** 18 requirement groups (`R1`–`R18`) plus `NFR1`–`NFR5` written in **EARS syntax** (`WHEN ... THE SYSTEM SHALL ...` / `IF ... THEN THE SYSTEM SHALL ...`), with explicit failure modes and privacy invariants.
- **`design.md`:** Module boundaries, pure-vs-IO separation, JSON schemas, deterministic merge-confidence formula (§7), binary-search `spanMapper` contract (§8), redaction & consent rules (§6), and a 12-section test checklist including required `fast-check` properties.
- **`tasks.md`:** 50 numbered tasks (`T01`–`T50`) grouped into 6 phases and 3 verifiable milestones (`M1`, `M2`, `M3`), each mapped to `Req:` IDs and an explicit cut order (`design §7.4 breathing animation → R16 export → R15 multi-doc → R14 OCR → R11 Remote Config`).

### Spec-as-Source-of-Truth in Git History
When implementation or testing uncovered a spec ambiguity or defect, we updated the spec first (e.g., PR #5 updating §7.3 to hierarchical complete linkage and adding R3.4a name-in-quote check; PR #6 adding R17.1a author-review gate on `npm run eval`; PR #9 recording the T20 cut-order decision), then executed tasks in PR-sized increments (`PR #1` through `PR #17`, referencing `T01`–`T35`).

---

## 2. Steering Files (`.kiro/steering/`)

Three always-included steering files kept every generated change consistent across the entire build:
- **`product.md`:** Enforced source-grounding ("never fabricate a link without a stored quote"), transparent ghost nodes, and honest reporting ("no invented accuracy numbers").
- **`tech.md`:** Enforced Chrome MV3 hard rules—no UI framework, bundled `pdf.js` worker (no CDN), `ONLY_ON_DEVICE` for sensitive documents, no reCAPTCHA RHC in production bundles, and zero secrets in git.
- **`structure.md`:** Enforced one-concept-per-file layout and strict purity: domain logic (`src/ai/router.ts`, `src/graph/*`, `src/pdf/spanMapper.ts`, `src/privacy/*`, `src/config/validate.ts`) has zero imports from `src/app/`, `chrome.*`, or `firebase/*`, making it fast and deterministic to test in Node.

---

## 3. Agent Hooks (`.kiro/hooks/`)

Three hook definitions are committed under `.kiro/hooks/`:
- **`test-on-save.json`:** Runs targeted Vitest unit tests when source files change.
- **`merge-property-tests.json`:** Runs `FC_NUM_RUNS=500 npx vitest run test/property/graph --reporter=dot` whenever entity-merge logic is edited.
- **`secret-and-rules-guard.json`:** Runs `npm run check:secrets` and verifies `.kiro` is not ignored before commits.

*(Owner note: recreating the hook JSONs inside Kiro IDE and capturing the deliberate-mutation hook screenshot remain owner steps in `T08`/`T19`.)*

---

## 4. Property-Based Testing & Real Defects Caught (`docs/PBT_FINDINGS.md`)

Spec-driven `fast-check` properties caught **two genuine algorithmic defects** during development, both documented with shrunk counterexamples and regression tests in `docs/PBT_FINDINGS.md`:

1. **Finding 1 — Greedy clustering broke threshold monotonicity (`test/property/graph/merge.property.test.ts`):**
   - *Shrunk input:* 4 person candidates at `mergeGhostThreshold = 0.3816993464052288` vs. 1 ULP lower.
   - *Bug:* Lowering `mergeGhostThreshold` *split* an existing cluster `{k2, k3}` because greedy pair-order clustering depended on the threshold.
   - *Fix:* Replaced with standard agglomerative hierarchical complete linkage in `src/graph/cluster.ts` so merge order is independent of thresholds; updated `design.md` §7.3.
2. **Finding 2 — Adjacent SSN + Luhn card number broke `redact` idempotence (`test/property/privacy/redact.property.test.ts`):**
   - *Shrunk input:* `"123-45-6789 4532-0151-1283-0366"` (found after 28 runs, shrunk 2 times).
   - *Bug:* Pass 1 returned `"[ID] 4532-0151-1283-0366"` (missing the valid card number because the initial Luhn candidate regex spanned across the space from the SSN, failed Luhn, and skipped past the card prefix); Pass 2 returned `"[ID] [ACCOUNT]"`.
   - *Fix:* Reordered `SSN_RE` before `LUHN_CANDIDATE_RE` and constrained Luhn matching to bare 13–19 digit runs or standard card groupings in `src/privacy/redact.ts`, with a permanent regression test in `test/unit/privacy/redact.test.ts`.

Additional properties verify router privacy (`sensitive` never returns `cloud` across all generated `Env`/`Config`), `spanMapper` exact-once character coverage, `chunker` page boundaries, `locateQuote` anchoring, and `toGraph` evidence invariants.

---

## 5. MCP & Custom Agents

- **MCP:** Not used in this project (all verification ran through local Vitest, Playwright Chromium E2E, and GitHub Actions CI).
- **Git Traceability:** Every feature landed as a small, verified PR (`#1`–`#17`) with CI running `typecheck`, `lint`, `test`, `build`, `check:secrets`, and `check:bundle-rhc` on every push.
