// Loads the built extension into Chromium (Playwright, --load-extension) and checks the app page.
// Usage: node scripts/e2e-extension.mjs [--shots <dir>]
// Needs: `npm run build` and `npm run build:mock` first, and a Chromium that Playwright can find.
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const shotsIdx = process.argv.indexOf('--shots');
const shotsDir = shotsIdx > -1 ? resolve(process.argv[shotsIdx + 1]) : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function withExtension(dir, fn) {
  if (!existsSync(join(dir, 'manifest.json'))) throw new Error(`${dir} has no manifest.json (build first)`);
  const profile = mkdtempSync(join(tmpdir(), 'seance-e2e-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, '--no-sandbox']
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    const id = new URL(sw.url()).host;
    await fn(ctx, id, sw);
  } finally {
    await ctx.close();
  }
}

async function open(ctx, id, query = '') {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`chrome-extension://${id}/app/index.html${query}`);
  await page.waitForSelector('[data-testid="chip-firebase"]');
  return { page, errors };
}

const text = (page, id) => page.locator(`[data-testid="${id}"]`).innerText();
const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: join(shotsDir, name), fullPage: true }); };

const expectedFixtures = JSON.parse(readFileSync(resolve('test/fixtures/fixtures.expected.json'), 'utf8'));

// Local-file flow; proves the bundled pdf.js worker loads under the MV3 CSP. No permission prompt involved.
async function pdfChecks(ctx, id, flavor) {
  const { page, errors } = await open(ctx, id);
  const input = page.locator('[data-testid="pdf-file-input"]');
  const noText = page.locator('[data-testid="pdf-no-text-page"]');
  for (const name of ['mixed-scanned.pdf', 'harbor-lantern-minutes.pdf']) {
    const exp = expectedFixtures[name];
    await input.setInputFiles(resolve('test/fixtures', name));
    await page.waitForFunction((t) => document.querySelector('[data-testid="pdf-title"]')?.textContent === t, name, { timeout: 20000 });
    const pages = (await text(page, 'pdf-pages')).trim();
    check(`pdf: ${flavor}/${name} pages`, pages === `Pages: ${exp.pages}`, pages);
    const chunks = (await text(page, 'pdf-chunks')).trim();
    check(`pdf: ${flavor}/${name} chunks`, chunks === `Chunks: ${exp.chunkCountAtDefaultMax}`, chunks);
    const nt = (await noText.allInnerTexts()).map((t) => t.trim());
    const want = exp.noTextPages.map((n) => `Page ${n}: This page looks scanned (no text layer)`);
    check(`pdf: ${flavor}/${name} no-text entries`, JSON.stringify(nt) === JSON.stringify(want), JSON.stringify(nt));
    await shot(page, `pdf-${flavor}-${name}.png`);
  }
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('plain notes, not a pdf') });
  const err = page.locator('[data-testid="pdf-error"]');
  await err.waitFor({ state: 'visible', timeout: 10000 });
  const msg = await err.innerText();
  check(`pdf: ${flavor} non-PDF shows error`, /not a PDF/i.test(msg), msg);
  check(`pdf: ${flavor} non-PDF clears counts`, (await page.locator('[data-testid="pdf-pages"], [data-testid="pdf-chunks"]').count()) === 0);
  check(`pdf: ${flavor} no page/console errors`, errors.length === 0, errors.join(' | '));
  await page.close();
  await fontChecks(ctx, id, flavor);
  await cacheChecks(ctx, id, flavor);
}

// Bundled pdf.js standard fonts and CMaps load under the MV3 CSP.
async function fontChecks(ctx, id, flavor) {
  const { page, errors } = await open(ctx, id);
  const input = page.locator('[data-testid="pdf-file-input"]');
  for (const name of ['times-roman-plain.pdf', 'cjk-unigb.pdf']) {
    await input.setInputFiles(resolve('test/fixtures', name));
    await page.waitForFunction((t) => document.querySelector('[data-testid="pdf-title"]')?.textContent === t, name, { timeout: 20000 });
    const pages = (await text(page, 'pdf-pages')).trim();
    check(`pdf-fonts: ${flavor}/${name} pages`, pages === `Pages: ${expectedFixtures[name].pages}`, pages);
  }
  check(`pdf-fonts: ${flavor} no page/console errors`, errors.length === 0, errors.join(' | '));
  await page.close();
}

// IndexedDB page index survives a reload in the same persistent profile.
async function cacheChecks(ctx, id, flavor) {
  const name = 'mixed-scanned.pdf';
  const exp = expectedFixtures[name];
  const { page, errors } = await open(ctx, id);
  const cached = page.locator('[data-testid="pdf-cached"]');
  const load = async () => {
    await page.locator('[data-testid="pdf-file-input"]').setInputFiles(resolve('test/fixtures', name));
    await page.waitForFunction((t) => document.querySelector('[data-testid="pdf-title"]')?.textContent === t, name, { timeout: 20000 });
  };
  // Start from an empty cache: the earlier fixture loop already indexed this file.
  await page.click('[data-testid="btn-clear-cache"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="pdf-status"]')?.textContent === 'Cleared cached documents.');
  await load();
  check(`pdf-cache: ${flavor} first load not from cache`, !(await cached.isVisible()));
  await page.reload();
  await page.waitForSelector('[data-testid="pdf-file-input"]');
  await load();
  await cached.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  check(`pdf-cache: ${flavor} second load pages`, (await text(page, 'pdf-pages')).trim() === `Pages: ${exp.pages}`);
  check(`pdf-cache: ${flavor} second load chunks`, (await text(page, 'pdf-chunks')).trim() === `Chunks: ${exp.chunkCountAtDefaultMax}`);
  const nt = (await page.locator('[data-testid="pdf-no-text-page"]').allInnerTexts()).map((t) => t.trim());
  const want = exp.noTextPages.map((n) => `Page ${n}: This page looks scanned (no text layer)`);
  check(`pdf-cache: ${flavor} second load no-text entries`, JSON.stringify(nt) === JSON.stringify(want), JSON.stringify(nt));
  const label = (await cached.isVisible()) ? (await cached.innerText()).trim() : '';
  check(`pdf-cache: ${flavor} second load "Served from cache"`, label === 'Served from cache', label);
  await shot(page, `pdf-${flavor}-cached.png`);
  await page.click('[data-testid="btn-clear-cache"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="pdf-status"]')?.textContent === 'Cleared cached documents.');
  await page.reload();
  await page.waitForSelector('[data-testid="pdf-file-input"]');
  await load();
  check(`pdf-cache: ${flavor} after clear not from cache`, !(await cached.isVisible()));
  check(`pdf-cache: ${flavor} no page/console errors`, errors.length === 0, errors.join(' | '));
  await page.close();
}

// T20 console demo: open a synthetic fixture, Summon, check solid + ghost entities and the JSON dump.
async function consoleDemoChecks(ctx, id) {
  const { page, errors } = await open(ctx, id, '?device=available');
  await page.locator('[data-testid="pdf-file-input"]').setInputFiles(resolve('test/fixtures/eval/harbor-eval-minutes.pdf'));
  await page.waitForFunction(() => document.querySelector('[data-testid="pdf-title"]')?.textContent === 'harbor-eval-minutes.pdf', null, { timeout: 20000 });
  await page.click('[data-testid="btn-summon"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="demo-entity"]').length > 0 || (document.querySelector('[data-testid="demo-error"]')?.textContent ?? '').length > 0, null, { timeout: 20000 });
  const solid = await page.locator('[data-testid="demo-entity"].solid').count();
  const ghost = await page.locator('[data-testid="demo-entity"].ghost').count();
  check('demo: mock Summon renders solid entities', solid > 0, `${solid}`);
  check('demo: mock Summon renders ghost entities', ghost > 0, `${ghost}`);
  let dump = null;
  try { dump = JSON.parse(await text(page, 'demo-json')); } catch { /* reported below */ }
  const ents = dump?.entities ?? [];
  const okEntity = (e) => typeof e.label === 'string' && ['solid', 'ghost'].includes(e.status) && typeof e.confidence === 'number' &&
    Array.isArray(e.evidence) && e.evidence.length > 0 && e.evidence.every((x) => Number.isInteger(x.page) && typeof x.quote === 'string' && x.quote.length > 0);
  check('demo: JSON dump matches schema', dump?.schema === 'archive-seance/console-demo@1' && ents.length > 0 && ents.every(okEntity) &&
    dump.thresholds?.mergeAutoThreshold === 0.92 && dump.thresholds?.mergeGhostThreshold === 0.6);
  check('demo: JSON has solid and ghost', ents.some((e) => e.status === 'solid') && ents.some((e) => e.status === 'ghost'));
  check('demo: JSON statuses match rendered classes', ents.filter((e) => e.status === 'solid').length === solid && ents.filter((e) => e.status === 'ghost').length === ghost);
  const gNodes = await page.locator('[data-testid="graph-node"]').count();
  const gGhost = await page.locator('[data-testid="graph-node"].ghost').count();
  check('graph: mock Summon renders D3 SVG nodes', gNodes === ents.length, `${gNodes} vs ${ents.length}`);
  check('graph: ghost node rendered with dashed ring', gGhost === ghost && (await page.locator('[data-testid="graph-node"].ghost .ghost-ring').count()) === ghost);
  check('graph: legend rendered', await page.locator('[data-testid="graph-legend"]').isVisible());
  await page.fill('[data-testid="graph-search"]', 'Marlow');
  const filteredNodes = await page.locator('[data-testid="graph-node"]').count();
  check('graph: search filter narrows nodes', filteredNodes > 0 && filteredNodes < gNodes, `${filteredNodes}/${gNodes}`);
  await page.fill('[data-testid="graph-search"]', '');
  check('viewer: shows loaded page info', /Page \d+ of \d+/.test(await text(page, 'pdf-page-info')));
  await page.locator('[data-testid="graph-node"]').first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="pdf-highlight"]').length > 0, null, { timeout: 10000 });
  const hiCount = await page.locator('[data-testid="pdf-highlight"]').count();
  check('viewer: clicking graph node highlights quote in PDF', hiCount > 0, `${hiCount} rect(s)`);
  const evItems = await page.locator('[data-testid="evidence-item"]').count();
  check('evidence: clicking graph node populates evidence panel', evItems > 0, `${evItems} item(s)`);
  if (evItems > 1) {
    const secondPage = await page.locator('[data-testid="evidence-item"]').nth(1).getAttribute('data-page');
    await page.locator('[data-testid="evidence-item"]').nth(1).click();
    await page.waitForFunction(
      (p) => (document.querySelector('[data-testid="pdf-page-info"]')?.textContent ?? '').includes(`Page ${p} of`),
      secondPage,
      { timeout: 10000 }
    );
    check('evidence: clicking evidence item jumps viewer to its page', true, `p. ${secondPage}`);
  }
  await page.locator('[data-testid="graph-node"].ghost').first().click();
  await page.waitForSelector('[data-testid="ghost-card"]:not([hidden])');
  check('ghost-card: clicking ghost node opens GhostCard with thresholds', /Thresholds:/.test(await text(page, 'ghost-card-thresholds')));
  await page.click('[data-testid="btn-ghost-confirm"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="graph-node"].ghost').length === 0, null, { timeout: 5000 });
  check('ghost-card: Confirm same turns ghost node solid', (await page.locator('[data-testid="graph-node"].ghost').count()) === 0);
  await shot(page, 'mock-console-demo.png');
  check('demo: no page/console errors', errors.length === 0, errors.join(' | '));
  await page.close();
}

// 1) Mock flavor: scripted Firebase AI Logic layer
await withExtension(resolve('dist-mock'), async (ctx, id, sw) => {
  check('mock: service worker registered', sw.url().endsWith('/background/sw.js'), sw.url());

  let { page, errors } = await open(ctx, id, '?device=available');
  check('mock: MOCK banner visible', (await page.content()).includes('MOCK'));
  check('mock: firebase chip says mock', /mock/i.test(await text(page, 'chip-firebase')));
  await page.click('[data-testid="btn-run-device"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="path-badge"]')?.textContent ?? '').trim().length > 0);
  check('mock/available: on-device run -> "Ran on-device"', (await text(page, 'path-badge')).trim() === 'Ran on-device');
  check('mock/available: requested mode shown', /only_on_device/i.test(await text(page, 'mode-requested')));
  await shot(page, 'mock-available-on-device.png');
  await page.click('[data-testid="btn-run-cloud"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="path-badge"]')?.textContent?.trim() === 'Ran in cloud');
  check('mock/available: cloud run -> "Ran in cloud"', true);
  await shot(page, 'mock-available-cloud.png');
  check('mock/available: no page errors', errors.length === 0, errors.join(' | '));
  await page.close();

  ({ page } = await open(ctx, id, '?device=unavailable'));
  await page.click('[data-testid="btn-run-hybrid"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="path-badge"]')?.textContent?.trim() === 'Ran in cloud');
  check('mock/unavailable: hybrid (prefer on-device) falls back -> "Ran in cloud"', true);
  await shot(page, 'mock-unavailable-hybrid-fallback.png');
  await page.click('[data-testid="btn-run-device"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="probe-error"]')?.textContent ?? '').trim().length > 0);
  const err = await text(page, 'probe-error');
  check('mock/unavailable: on-device-only shows error, no silent cloud', /on-device/i.test(err), err);
  await shot(page, 'mock-unavailable-device-only-error.png');
  await page.close();

  ({ page } = await open(ctx, id, '?device=downloadable'));
  check('mock/downloadable: chip shows downloadable', /downloadable/i.test(await text(page, 'chip-device')));
  await page.click('[data-testid="btn-enable-device"]');
  await page.waitForFunction(() => /available/i.test(document.querySelector('[data-testid="chip-device"]')?.textContent ?? '') && !/downloadable/i.test(document.querySelector('[data-testid="chip-device"]')?.textContent ?? ''));
  check('mock/downloadable: Enable on-device AI -> chip becomes available', true);
  await shot(page, 'mock-downloadable-enabled.png');
  await page.close();

  await consoleDemoChecks(ctx, id);
  await pdfChecks(ctx, id, 'mock');
});

// 2) Real build, no Firebase config: must render and explain what is missing, never call out
await withExtension(resolve('dist'), async (ctx, id) => {
  const { page, errors } = await open(ctx, id);
  const html = await page.content();
  check('real: no MOCK banner', !html.includes('MOCK'));
  const chip = await text(page, 'chip-firebase');
  check('real: firebase chip reports missing config', /missing/i.test(chip), chip);
  for (const b of ['btn-run-device', 'btn-run-hybrid', 'btn-run-cloud']) {
    check(`real: ${b} disabled without config`, await page.locator(`[data-testid="${b}"]`).isDisabled());
  }
  await page.click('[data-testid="btn-summon"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="demo-error"]')?.textContent ?? '').length > 0);
  const demoErr = await text(page, 'demo-error');
  check('real: Summon without config explains missing config', /config missing/i.test(demoErr), demoErr);
  await shot(page, 'real-no-config.png');
  check('real: no page errors', errors.length === 0, errors.join(' | '));
  await page.close();

  await pdfChecks(ctx, id, 'real');
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
