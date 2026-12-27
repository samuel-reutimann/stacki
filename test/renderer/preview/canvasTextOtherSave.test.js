// Goal: words a person is still typing on the canvas are never lost silently when somebody else saves the same page.
// Text that still says what it said keeps the typed words and the caret, and saves under the new catalog; text the
// other person changed or removed is left as they made it, and the typed words are offered for copying. Escape still
// discards, and a person's own save still saves once.
//
// Why this exists: in the hosted Studio, editor A typed in a paragraph while editor B changed a property on the page
// and saved. The host closed A's editor as it rebuilt the catalog, the frame cancelled it again on the new session, and
// A's words were gone with no message.
//
// Method: the editor's real hook (useCanvasText) in one jsdom window and the frame's real text editing
// (installCanvasText, the marker regions and the page patcher) in another, joined by their messages. "B saves" is what
// a save by anyone is to A: a new source for the hook and a new rendering for the frame, in either order. jsdom lays
// nothing out, so every text box holds the click; native input is a beforeinput event, as Chromium sends it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { buildSync } = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');
const { parsePage } = require('#dist/electron/parse/astroParser.js');

const FILE = 'src/pages/index.astro';
const PREVIEW_URL = 'http://localhost:4321/';
const WAIT_TICKS_MAX = 400;

const from = (file) => JSON.stringify(repoPath(file));
const HOST = bundle(`
import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { useCanvasText } from ${from('src/features/preview/useCanvasText.ts')};
import { subscribeErrorToasts } from ${from('src/ui/errorNotices.ts')};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function Harness({ document, post }) {
  const frame = useRef(globalThis.document.getElementById('canvas'));
  useCanvasText({ document, frame, url: ${JSON.stringify(PREVIEW_URL)}, post, subscribeLoad: () => () => {} });
  return null;
}
globalThis.host = { React, createRoot, act, Harness, subscribeErrorToasts };
`);
const FRAME = bundle(`
import { installCanvasText } from ${from('electron/preload/frameText.ts')};
import { announceMapped, canvasTextSourceMatches, collectRegions } from ${from('electron/preload/frameRegions.ts')};
import { patchChildren } from ${from('electron/previewClient/morphPatch.ts')};
globalThis.frame = { installCanvasText, announceMapped, canvasTextSourceMatches, collectRegions, patchChildren };
`);

function bundle(contents) {
  const { outputFiles } = buildSync({
    stdin: { contents, resolveDir: repoPath('.'), loader: 'tsx' },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    logLevel: 'silent',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"test"' },
  });
  return outputFiles[0].text;
}

class TimerChannel {
  constructor() {
    this.port1 = { onmessage: undefined };
    this.port2 = { postMessage: () => setTimeout(() => this.port1.onmessage?.({ data: undefined }), 0) };
  }
}

const checksumOf = (source) => createHash('sha256').update(source).digest('hex');
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(read, what) {
  for (let tick = 0; tick < WAIT_TICKS_MAX; tick += 1) {
    const value = read();
    if (value) {
      return value;
    }
    await pause();
  }
  return assert.fail(`never happened: ${what}`);
}

// Every message on its way and every catalog and digest being made has landed.
async function quiet() {
  for (let tick = 0; tick < 40; tick += 1) {
    await pause();
  }
}

function windowOf(html, url) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url });
  Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
  window.TextEncoder = TextEncoder;
  window.MessageChannel = TimerChannel;
  return window;
}

function openFrame(page, toHost) {
  const window = windowOf(`<!doctype html><body>${page.html}</body>`, `${PREVIEW_URL}#avb-design`);
  const { document } = window;
  window.CSSStyleSheet = class {
    replaceSync() {}
  };
  document.adoptedStyleSheets = [];
  const everywhere = () => new window.DOMRect(0, 0, 100, 20);
  window.Range.prototype.getBoundingClientRect = everywhere;
  window.Range.prototype.getClientRects = () => [everywhere()];
  document.caretRangeFromPoint = () => undefined;
  window.eval(FRAME);
  const { frame } = window;
  const stamp = (source) => document.appendChild(document.createComment(`avb-d:${checksumOf(source)}:${FILE}`));
  let shown = page;
  let mark = stamp(page.source);
  frame.installCanvasText(
    toHost,
    () => true,
    () => {},
  );
  // Registered after the text editing, as the preload does it.
  document.addEventListener('avb:morphed', () => {
    frame.collectRegions();
    frame.announceMapped();
  });
  frame.collectRegions();
  frame.announceMapped();
  const bodyOf = (html) => new window.DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  return {
    window,
    document,
    receive: (data) => window.dispatchEvent(new window.MessageEvent('message', { data, source: window })),
    shows: (source) => frame.canvasTextSourceMatches(FILE, checksumOf(source)),
    // One rendering, patched in as morphClient.ts does: the difference between the last one and this one.
    render: (next) => {
      const incoming = bodyOf(next.html);
      incoming.appendChild(incoming.createComment(`avb-d:${checksumOf(next.source)}:${FILE}`));
      document.dispatchEvent(new window.CustomEvent('avb:before-morph', { detail: incoming }));
      frame.patchChildren(document.body, bodyOf(shown.html).body, bodyOf(next.html).body);
      mark.remove();
      mark = stamp(next.source);
      shown = next;
      document.dispatchEvent(new window.CustomEvent('avb:after-patch', { detail: incoming }));
      document.dispatchEvent(new window.CustomEvent('avb:morphed', { detail: incoming }));
    },
    edited: () => document.querySelector('[data-avb-text-editor]') ?? undefined,
    open: (selector) => {
      const element = document.querySelector(selector);
      element.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    },
    caret: (node, offset) => window.getSelection().collapse(node, offset),
    input: (inputType, data) => {
      const event = new window.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data });
      event.getTargetRanges = () => [];
      document.querySelector('[data-avb-text-editor]').dispatchEvent(event);
    },
    key: (key) => document.querySelector('[data-avb-text-editor]').dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    leave: () => document.querySelector('#away').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 500, clientY: 500 })),
  };
}

function openHost(toFrame) {
  const window = windowOf('<!doctype html><iframe id="canvas"></iframe><div id="root"></div>', 'http://localhost:3000/');
  window.avb = { onCmsChanged: () => () => {} };
  window.eval(HOST);
  const { host } = window;
  const root = host.createRoot(window.document.getElementById('root'));
  const toasts = [];
  const reports = [];
  const applied = [];
  host.subscribeErrorToasts(
    (notice) => toasts.push(notice),
    () => {},
  );
  const canvas = window.document.getElementById('canvas').contentWindow;
  return {
    toasts,
    reports,
    applied,
    copied: async () => {
      const written = [];
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => void written.push(text) } });
      assert.equal(toasts.length, 1, 'the person is told once');
      assert.equal(toasts[0].recovery.length, 1, 'the words can be copied');
      await toasts[0].recovery[0].run();
      return written[0];
    },
    receive: (data) => window.dispatchEvent(new window.MessageEvent('message', { data, origin: new URL(PREVIEW_URL).origin, source: canvas })),
    follow: async ({ source, content = [] }) => {
      const parsed = parsePage(source, { locs: true });
      assert.equal(parsed.editable, true);
      const document = {
        projectPath: '/fixture',
        file: FILE,
        source,
        nodes: parsed.model.nodes,
        pathFor: (id) => id.replace(/^n/, ''),
        apply: async (next) => void applied.push(next),
        report: (message) => reports.push(message),
        loadContent: async () => {
          await pause();
          return content;
        },
      };
      await host.act(async () => root.render(host.React.createElement(host.Harness, { document, post: toFrame })));
    },
    close: async () => {
      await host.act(async () => root.unmount());
      window.close();
    },
  };
}

/** Editor A on `page`, with the text at `selector` open and `typed` written at the end of its words. */
async function typing(page, { selector = '#text', typed }, check) {
  let frame;
  const toFrame = [];
  const host = openHost((message) => {
    toFrame.push(message);
    setTimeout(() => frame.receive(message), 0);
  });
  const toHost = [];
  frame = openFrame(page, (message) => {
    toHost.push(message);
    setTimeout(() => host.receive(message), 0);
  });
  const catalogOf = (source) =>
    toFrame.filter((message) => message.type === 'avb:text-catalog' && message.targets.length > 0 && message.checksum === checksumOf(source));
  const saves = {
    frame: async (next) => {
      frame.render(next);
      await until(() => frame.shows(next.source), 'the rendering is known');
    },
    host: async (next) => {
      await host.follow(next);
      await until(() => catalogOf(next.source).length > 0, 'the next catalog');
      await quiet();
    },
  };
  try {
    await host.follow(page);
    await until(() => catalogOf(page.source).length > 0 && frame.shows(page.source), 'the page is ready for editing');
    await quiet();
    frame.open(selector);
    const element = await until(() => frame.edited(), 'the editor opens');
    const words = Array.from(element.childNodes).find((node) => node.nodeType === 3 && node.data.trim() !== '');
    frame.caret(words, words.length);
    if (typed !== undefined) {
      frame.input('insertText', typed);
    }
    await quiet();
    await check({ frame, host, toHost, toFrame, element, words, saves });
  } finally {
    frame.window.close();
    await host.close();
  }
}

const PAGE = {
  source: '<h1 class="a">Title</h1>\n<p id="text">Hello</p>\n<p id="away">Away</p>',
  html: '<h1 data-avb-p="0" class="a">Title</h1><p data-avb-p="1" id="text">Hello</p><p data-avb-p="2" id="away">Away</p>',
};
const replaced = (page, before, after) => ({
  ...page,
  source: page.source.replace(before, after),
  html: page.html.replace(before, after),
});
/** Somebody else changed a property of the heading. */
const PROPERTY = replaced(PAGE, 'class="a"', 'class="b"');
/** Somebody else changed the very text being typed in. */
const SAME_TEXT = replaced(PAGE, 'Hello', 'Goodbye');
const REMOVED = {
  source: '<h1 class="a">Title</h1>\n<p id="away">Away</p>',
  html: '<h1 data-avb-p="0" class="a">Title</h1><p data-avb-p="1" id="away">Away</p>',
};

for (const order of [
  ['host', 'frame'],
  ['frame', 'host'],
]) {
  const arrives = `${order[0]} first`;

  test(`typed words and the caret survive somebody else's save, and are saved on theirs (${arrives})`, async () => {
    await typing(PAGE, { typed: ' world' }, async ({ frame, host, element, words, saves }) => {
      frame.caret(words, 8);
      for (const side of order) {
        await saves[side](PROPERTY);
      }
      assert.equal(frame.document.querySelector('h1').className, 'b', "the other person's change is on the page");
      assert.equal(frame.edited(), element, 'the editor is still open');
      assert.equal(words.data, 'Hello world');
      const selection = frame.window.getSelection();
      assert.deepEqual([selection.anchorNode === words, selection.anchorOffset], [true, 8], 'the caret has not moved');
      frame.input('insertText', '!');
      assert.equal(words.data, 'Hello wo!rld', 'typing goes on');
      frame.leave();
      await until(() => host.applied.length > 0, 'the save');
      await quiet();
      assert.deepEqual(host.applied, [PROPERTY.source.replace('Hello', 'Hello wo!rld')], 'one save, over their version');
      assert.deepEqual([host.toasts, host.reports], [[], []]);
    });
  });

  test(`text somebody else changed is not written over, and the typed words are offered (${arrives})`, async () => {
    await typing(PAGE, { typed: ' world' }, async ({ frame, host, saves }) => {
      for (const side of order) {
        await saves[side](SAME_TEXT);
      }
      await until(() => host.toasts.length > 0, 'the person is told');
      assert.equal(frame.edited(), undefined);
      assert.equal(frame.document.querySelector('#text').textContent, 'Goodbye', 'the page shows their words');
      assert.equal(await host.copied(), 'Hello world');
      assert.deepEqual(host.applied, []);
    });
  });

  test(`text somebody else removed is said to be unsaved (${arrives})`, async () => {
    await typing(PAGE, { typed: ' world' }, async ({ host, saves }) => {
      for (const side of order) {
        await saves[side](REMOVED);
      }
      await until(() => host.toasts.length > 0, 'the person is told');
      assert.equal(await host.copied(), 'Hello world');
      assert.deepEqual(host.applied, []);
    });
  });

  test(`words left between the two halves of somebody else's save are saved once both are in (${arrives})`, async () => {
    await typing(PAGE, { typed: ' world' }, async ({ frame, host, saves }) => {
      await saves[order[0]](PROPERTY);
      frame.leave();
      await quiet();
      assert.equal(frame.edited(), undefined);
      assert.deepEqual(host.applied, [], 'not before its text is known again');
      await saves[order[1]](PROPERTY);
      await until(() => host.applied.length > 0, 'the save');
      await quiet();
      assert.deepEqual(host.applied, [PROPERTY.source.replace('Hello', 'Hello world')]);
      assert.equal(frame.document.querySelector('#text').textContent, 'Hello world', 'shown until their rendering');
      assert.deepEqual([host.toasts, host.reports], [[], []]);
    });
  });
}

test('an element added above moves the path, not the words', async () => {
  const added = {
    source: `<p>Hi</p>\n${PAGE.source}`,
    html: '<p data-avb-p="0">Hi</p><h1 data-avb-p="1" class="a">Title</h1><p data-avb-p="2" id="text">Hello</p><p data-avb-p="3" id="away">Away</p>',
  };
  await typing(PAGE, { typed: ' world' }, async ({ frame, host, saves }) => {
    await saves.host(added);
    await saves.frame(added);
    frame.leave();
    await until(() => host.applied.length > 0 || host.toasts.length > 0, 'an answer');
    assert.deepEqual(host.toasts, []);
    assert.deepEqual(host.applied, [added.source.replace('Hello', 'Hello world')]);
  });
});

test('nodes the page drew anew take the typed words and the caret', async () => {
  const page = {
    source: '<p id="text">Hello<br />there</p>\n<p id="away">Away</p>',
    html: '<p data-avb-p="0" id="text">Hello<br data-avb-p="0.1">there</p><p data-avb-p="1" id="away">Away</p>',
  };
  const neighbour = replaced(page, 'there', 'you');
  await typing(page, { typed: ' world' }, async ({ frame, host, words, saves }) => {
    frame.caret(words, 7);
    await saves.host(neighbour);
    await saves.frame(neighbour);
    const element = await until(() => frame.edited(), 'the editor is open again');
    assert.equal(element.textContent, 'Hello worldyou', 'both changes stand');
    const selection = frame.window.getSelection();
    assert.deepEqual([selection.anchorNode.data, selection.anchorOffset], ['Hello world', 7]);
    frame.leave();
    await until(() => host.applied.length > 0, 'the save');
    assert.deepEqual(host.applied, [neighbour.source.replace('Hello', 'Hello world')]);
    assert.deepEqual(host.toasts, []);
  });
});

test('text traced from data after the page is listed is waited for', async () => {
  const written = [];
  const entry = (key) => ({
    target: { kind: 'element', key, path: '1.0', parent: '1', value: 'Hello', label: 'Shared CMS text', nested: false, tag: 'p', siblings: [] },
    apply: async (value) => void written.push(value),
  });
  const bound = (page) => ({ ...page, source: page.source.replace('Hello', '{entry.data.title}'), content: [entry('title')] });
  await typing(bound(PAGE), { typed: ' world' }, async ({ frame, host, element, saves }) => {
    await saves.host(bound(PROPERTY));
    await saves.frame(bound(PROPERTY));
    assert.equal(frame.edited(), element);
    frame.leave();
    await until(() => written.length > 0, 'the save');
    assert.deepEqual(written, ['Hello world']);
    assert.deepEqual([host.toasts, host.applied], [[], []]);
  });
});

test('Escape after somebody else saved discards the words, with nothing said', async () => {
  await typing(PAGE, { typed: ' world' }, async ({ frame, host, saves }) => {
    await saves.host(PROPERTY);
    await saves.frame(PROPERTY);
    frame.key('Escape');
    await quiet();
    assert.equal(frame.document.querySelector('#text').textContent, 'Hello');
    assert.deepEqual([host.applied, host.toasts, host.reports], [[], [], []]);
  });
});

test('an editor nothing was typed in closes quietly when its text changed', async () => {
  await typing(PAGE, {}, async ({ frame, host, saves }) => {
    await saves.host(SAME_TEXT);
    await saves.frame(SAME_TEXT);
    await quiet();
    assert.equal(frame.edited(), undefined);
    assert.equal(frame.document.querySelector('#text').textContent, 'Goodbye');
    assert.deepEqual([host.applied, host.toasts, host.reports], [[], [], []]);
  });
});

test("a person's own save is written once, and their page follows it", async () => {
  await typing(PAGE, { typed: ' world' }, async ({ frame, host, toHost, saves }) => {
    frame.leave();
    await until(() => host.applied.length > 0, 'the save');
    const own = replaced(PAGE, 'Hello', 'Hello world');
    assert.deepEqual(host.applied, [own.source]);
    await saves.host(own);
    await saves.frame(own);
    await quiet();
    assert.equal(frame.document.querySelector('#text').textContent, 'Hello world');
    assert.equal(toHost.filter((message) => message.type === 'avb:text-save').length, 1);
    assert.deepEqual([host.applied.length, host.toasts, host.reports], [1, [], []]);
  });
});

test('a page that reloads under the editor hands the typed words over', async () => {
  await typing(PAGE, { typed: ' world' }, async ({ frame, host }) => {
    frame.window.dispatchEvent(new frame.window.Event('pagehide'));
    await until(() => host.toasts.length > 0, 'the person is told');
    assert.equal(await host.copied(), 'Hello world');
  });
});

// Two cards that say the same: once one of them is gone, or a third is there, the words alone no longer tell which card
// was typed in. The patch does not tell either: it may keep the first card's nodes for the second one.
const cards = (...texts) => ({
  source: [...texts.map((text) => `<div><p>${text}</p></div>`), '<p id="away">Away</p>'].join('\n'),
  html: [
    ...texts.map((text, index) => `<div data-avb-p="${index}"><p data-avb-p="${index}.0">${text}</p></div>`),
    `<p data-avb-p="${texts.length}" id="away">Away</p>`,
  ].join(''),
});
const TWINS = cards('Learn more', 'Learn more');
const FIRST_CARD = 'div:nth-of-type(1) p';
const SECOND_CARD = 'div:nth-of-type(2) p';
const cardTexts = (frame) => Array.from(frame.document.querySelectorAll('div > p'), (element) => element.textContent);

for (const order of [
  ['host', 'frame'],
  ['frame', 'host'],
]) {
  const arrives = `${order[0]} first`;
  for (const [change, next, shown] of [
    ['removed', cards('Learn more'), ['Learn more']],
    ['added', cards('Learn more', 'Learn more', 'Learn more'), ['Learn more', 'Learn more', 'Learn more']],
  ]) {
    for (const selector of [FIRST_CARD, SECOND_CARD]) {
      test(`with a twin ${change}, words typed in ${selector} are saved nowhere and offered (${arrives})`, async () => {
        await typing(TWINS, { selector, typed: ' now' }, async ({ frame, host, saves }) => {
          for (const side of order) {
            await saves[side](next);
          }
          await until(() => host.toasts.length > 0, 'the person is told, without leaving the text first');
          await quiet();
          assert.equal(frame.edited(), undefined, 'no editor stays open on a text that may be the other one');
          assert.equal(await host.copied(), 'Learn more now');
          assert.deepEqual(host.applied, []);
          assert.deepEqual(cardTexts(frame), shown, 'the page shows its own words');
        });
      });
    }
  }

  test(`words left before a twin is removed are saved nowhere and offered (${arrives})`, async () => {
    await typing(TWINS, { selector: FIRST_CARD, typed: ' now' }, async ({ frame, host, saves }) => {
      const next = cards('Learn more');
      await saves[order[0]](next);
      frame.leave();
      await saves[order[1]](next);
      await until(() => host.toasts.length > 0 || host.applied.length > 0, 'an answer');
      assert.deepEqual(host.applied, []);
      assert.equal(await host.copied(), 'Learn more now');
      assert.deepEqual(cardTexts(frame), ['Learn more']);
    });
  });

  test(`a twin that only says something else now leaves no doubt (${arrives})`, async () => {
    await typing(TWINS, { selector: SECOND_CARD, typed: ' now' }, async ({ frame, host, saves }) => {
      const next = cards('Read on', 'Learn more');
      for (const side of order) {
        await saves[side](next);
      }
      assert.notEqual(frame.edited(), undefined, 'the editor is still open');
      frame.leave();
      await until(() => host.applied.length > 0 || host.toasts.length > 0, 'an answer');
      assert.deepEqual(host.toasts, []);
      assert.deepEqual(host.applied, [cards('Read on', 'Learn more now').source]);
    });
  });
}

test('twins somebody else left alone stay apart', async () => {
  const next = replaced(TWINS, 'id="away"', 'id="away" class="b"');
  await typing(TWINS, { selector: SECOND_CARD, typed: ' now' }, async ({ frame, host, saves }) => {
    await saves.host(next);
    await saves.frame(next);
    frame.leave();
    await until(() => host.applied.length > 0 || host.toasts.length > 0, 'an answer');
    assert.deepEqual(host.toasts, []);
    assert.deepEqual(host.applied, [replaced(cards('Learn more', 'Learn more now'), 'id="away"', 'id="away" class="b"').source]);
  });
});
