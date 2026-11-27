// Headless browser smoke test using the system Chrome via Playwright.
// Requires the dev server running on :5173. Run: node scripts/e2e-check.mjs [shots-dir]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2] ?? 'e2e-shots';
mkdirSync(OUT, { recursive: true });

const errors = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.screenshot({ path: join(OUT, '01-landing.png') });

// load the big sample
await page.getByText('Try large sample').click();
await page.getByRole('button', { name: 'Explore the tree' }).waitFor({ timeout: 30000 });
await page.screenshot({ path: join(OUT, '02-summary.png') });

const summary = await page.evaluate(() => {
  const s = window.__kingraph.useStore.getState();
  return {
    phase: s.phase,
    people: s.summary?.people,
    parseMs: s.summary?.parseMs,
    layoutMs: s.layoutMs,
    nodes: s.layout?.nodes.length,
    edges: s.layout?.edges.length,
    focus: s.focusId,
  };
});
console.log('after load:', JSON.stringify(summary));

await page.getByRole('button', { name: 'Explore the tree' }).click();
await page.waitForTimeout(1200); // camera fit tween
await page.screenshot({ path: join(OUT, '03-far-dots.png') });

// zoom into the focus person region (screen center) → LOD should change
await page.mouse.move(800, 475);
for (let i = 0; i < 6; i++) {
  await page.mouse.wheel(0, -480);
  await page.waitForTimeout(120);
}
await page.screenshot({ path: join(OUT, '04-mid.png') });
for (let i = 0; i < 6; i++) {
  await page.mouse.wheel(0, -480);
  await page.waitForTimeout(120);
}
await page.waitForTimeout(500);
await page.screenshot({ path: join(OUT, '05-cards.png') });

// select the focus person programmatically → details panel with stats
await page.evaluate(() => {
  const s = window.__kingraph.useStore.getState();
  s.select(s.focusId);
});
await page.waitForTimeout(400);
await page.screenshot({ path: join(OUT, '06-details.png') });

// expand a spouse's family of origin
const expandInfo = await page.evaluate(() => {
  const s = window.__kingraph.useStore.getState();
  const spouse = s.layout.nodes.find((n) => n.expandable);
  if (!spouse) return null;
  const before = s.layout.nodes.length;
  s.toggleExpand(spouse.personId);
  const after = window.__kingraph.useStore.getState();
  return { spouse: spouse.personId, before, after: after.layout.nodes.length, layoutMs: after.layoutMs };
});
console.log('spouse expansion:', JSON.stringify(expandInfo));
await page.waitForTimeout(600);

// inspect the expanded band: jump the camera to the expanded spouse and zoom
// out a little so the lane-routed descent lines are visible
if (expandInfo) {
  await page.evaluate((id) => {
    window.__kingraph.treeRendererRef.current.focusOnPerson(id);
  }, expandInfo.spouse);
  await page.waitForTimeout(700);
  await page.mouse.move(800, 475);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, '09-expanded-lanes.png') });
}

// search for a person
await page.getByPlaceholder('Search people…').fill('Pickering');
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, '07-search.png') });

// pedigree collapse: refocus on someone with multi-path ancestry and jump there
const collapseInfo = await page.evaluate(() => {
  const s = window.__kingraph.useStore.getState();
  const merged = s.layout.nodes.filter((n) => (n.pathCount ?? 0) >= 2);
  const ghosts = s.layout.nodes.filter((n) => n.ghost);
  return { merged: merged.length, ghosts: ghosts.length };
});
console.log('collapse in view:', JSON.stringify(collapseInfo));

// dark mode
await page.evaluate(() => window.__kingraph.useStore.getState().setTheme('dark'));
await page.waitForTimeout(400);
await page.screenshot({ path: join(OUT, '08-dark.png') });

console.log(errors.length ? `ERRORS (${errors.length}):\n${errors.join('\n')}` : 'no console/page errors');
await browser.close();
process.exit(errors.length ? 1 : 0);
