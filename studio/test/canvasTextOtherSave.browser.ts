// Goal: words a person is still typing on the canvas survive another person's save.
// Method: two separate browsers open one page of a disposable Astro project. The first
// types without leaving the text while the second saves other or the same words; the
// source file, the open editor and the message are then checked for real.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startStyleFixture } from './stylePanelFixture';

const page = `<html><head><title>Other save</title></head><body>
<main><h1>Shared heading</h1><p id="typed">Original words</p></main>
</body></html>`;
const fixture = await startStyleFixture({ page });
const file = path.join(fixture.root, 'src/pages/index.astro');
const browser = await chromium.launch({
  executablePath:
    process.env['CHROME_PATH'] ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : chromium.executablePath()),
  headless: true,
});
try {
  const first = await openStudio(browser);
  const second = await openStudio(browser);
  await keepsTyping(first, second);
  await reportsConflict(first, second);
  console.log('Canvas typing survives another save.');
} finally {
  await browser.close();
  await fixture.stop();
}

async function keepsTyping(first: Page, second: Page) {
  const editor = await openText(first);
  await first.keyboard.press('End');
  await first.keyboard.type(' and more');
  await saveText(second, 'h1', 'Changed heading');
  await sourceIncludes('Changed heading');
  await preview(first).locator('h1').filter({ hasText: 'Changed heading' }).waitFor();
  // Rendering and the new catalog both follow the save: typing must outlast them.
  await first.waitForTimeout(1500);
  assert.equal(await editor.innerText(), 'Original words and more');
  await first.keyboard.type(' still');
  assert.equal(await editor.innerText(), 'Original words and more still', 'The caret stays after the typed words');
  await first.keyboard.press('Enter');
  await sourceIncludes('Original words and more still');
  await sourceIncludes('Changed heading');
}

async function reportsConflict(first: Page, second: Page) {
  await first.waitForTimeout(1500);
  await openText(first);
  await first.keyboard.press('End');
  await first.keyboard.type(' mine');
  // The text is locked while the first person edits it: only taking over allows a clash.
  await preview(second).locator('#typed').click();
  await second.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await second.getByRole('button', { name: 'Take over', exact: true }).click();
  await saveText(second, '#typed', 'Their words');
  await sourceIncludes('Their words');
  await first.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await first.getByRole('button', { name: 'Copy my text', exact: true }).click();
  assert.equal(await first.evaluate(() => navigator.clipboard.readText()), 'Original words and more still mine');
  const source = await readFile(file, 'utf8');
  assert.ok(source.includes('Their words') && !source.includes('mine'), 'The other save is not overwritten');
}

function preview(studio: Page) {
  return studio.frameLocator('iframe[title="Site preview"]');
}

async function openStudio(host: Browser) {
  const context = await host.newContext({ viewport: { width: 1440, height: 1000 } });
  const studio = await context.newPage();
  studio.setDefaultTimeout(15_000);
  await studio.addInitScript(() => Reflect.set(window, '__name', (value: unknown) => value));
  studio.on('pageerror', (error) => console.error('Studio browser error:', error.message));
  await studio.goto(fixture.url);
  await preview(studio).locator('h1').waitFor();
  await studio.waitForTimeout(1000);
  return studio;
}

async function openText(studio: Page, selector = '#typed') {
  const editor = preview(studio).locator('[data-avb-text-editor]');
  for (let attempt = 0; attempt < 5; attempt++) {
    await preview(studio).locator(selector).dblclick();
    await studio.waitForTimeout(700);
    if ((await editor.count()) === 1) {
      return editor;
    }
  }
  throw new Error(`Canvas text did not become editable: ${selector}`);
}

async function saveText(studio: Page, selector: string, words: string) {
  await openText(studio, selector);
  await studio.keyboard.press('ControlOrMeta+a');
  await studio.keyboard.type(words);
  await studio.keyboard.press('Enter');
}

async function sourceIncludes(words: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await readFile(file, 'utf8')).includes(words)) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Saved source did not include ${words}`);
}
