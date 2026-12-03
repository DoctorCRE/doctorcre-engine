import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from './browser-harness.mjs';
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

const markup = await readFile(new URL('../client-portal.html', import.meta.url));

async function open(t, width = 390) {
  const server = await startFixtureServer(); t.after(server.stop);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route(url => url.pathname === '/client-portal', route => route.fulfill({ contentType: 'text/html', body: markup }));
  const response = await page.goto(`${server.url}/client-portal`);
  assert.equal(response.status(), 200);
  return page;
}

test('keyboard unlock focuses the client view in both themes and viewport sizes', async t => {
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const page = await open(t, width);
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await page.getByLabel('Portal name').fill('demo-practice');
    await page.getByLabel('Portal password').fill('demo-portal');
    await page.keyboard.press('Enter');
    const heading = page.getByRole('heading', { name: 'Your client view' });
    await heading.waitFor();
    assert.equal(await heading.evaluate(element => element === document.activeElement), true);
    assert.equal(await heading.getAttribute('tabindex'), '-1');
    assert.equal(await page.getByLabel('Portal password').inputValue(), '');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('#portalContent input, #portalContent button, #portalContent textarea').count(), 0);
    await mkdir('out/test-artifacts/client-portal', { recursive: true });
    await page.screenshot({ path: `out/test-artifacts/client-portal/${width}-${theme}-focus.png`, fullPage: true });
  }
});

test('fixture portal hides automatic phases and renders shared text at phone and desktop widths', async t => {
  for (const width of [390, 1440]) {
    const page = await open(t, width);
    await page.getByLabel('Portal name').fill('demo-practice');
    await page.getByLabel('Portal password').fill('demo-portal');
    await page.getByRole('button', { name: 'Open portal', exact: true }).click();
    await page.getByRole('heading', { name: 'Your client view' }).waitFor();
    assert.equal(await page.locator('[aria-current="step"]').count(),0);
    assert.equal(await page.locator('#portalPhases li').count(), 0);
    assert.match(await page.getByRole('region', { name: 'Shared material' }).innerText(), /Demo tour summary/);
    assert.equal(await page.getByLabel('Portal password').inputValue(), '');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await mkdir('out/test-artifacts/client-portal', { recursive: true });
    await page.screenshot({ path: `out/test-artifacts/client-portal/${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Lock portal' }).click();
    assert.equal(await page.locator('#portalContent').innerText(), '');
    assert.equal(await page.getByLabel('Portal password').inputValue(), '');
    await page.getByLabel('Portal password').fill('demo-portal');
    await page.getByRole('button', { name: 'Open portal', exact: true }).click();
    await page.getByRole('heading', { name: 'Your client view' }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('doctorcre-session-invalidated')));
    assert.equal(await page.locator('#portalContent').innerText(), '');
    assert.equal(await page.getByLabel('Portal password').inputValue(), '');
  }
});

test('the retired portal bookmark shows where client websites moved without exposing a password form', async t => {
  const server = await startFixtureServer();
  t.after(server.stop);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${server.url}/client-portal?mode=live`);
  await page.getByRole('heading', { name: "Client websites", exact: true }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
});
