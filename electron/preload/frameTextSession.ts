import { assert } from '../../shared/core/assert';
import {
  canvasTextFolded,
  canvasTextWithoutLineEnds,
  parseCanvasTextCatalog,
  type CanvasTextCatalog,
  type CanvasTextTarget,
  parseRichBlockRequest,
  type CanvasRichEditName,
} from '../../shared/properties/canvasText';
import { parseCanvasTextClose, parseCanvasTextFocus } from '../../shared/properties/canvasTextOverlay';
import { canvasTextSourceMatches, pathsOf } from './frameRegions';
import { createTextCarry, runInCatalog, type CarriedWords, type Carry } from './frameTextCarry';
import { matchCanvasText, textRunsAround, type TextMatch, type TextRun } from './frameTextMatch';
import { openNativeText, showTypedWords, type NativeTextResult, type TypedText } from './frameTextNative';
import { holdsInlineWords, openRichText, type RichTextKept, type RichTextPlace } from './frameRichText';
import { receiveRichImage } from './frameRichImages';
import { textEditorRoot, textSelection, type TextOffsets } from './frameTextSelection';

// The texts an open editor holds, as one catalog names them. Another catalog names them anew (`renew`).
interface TextBinding {
  readonly catalog: CanvasTextCatalog;
  readonly runs: readonly TextRun[];
  /** The run that was double clicked. */
  readonly opened: TextRun;
}

interface ActiveText {
  readonly binding: TextBinding;
  readonly editor: NonNullable<ReturnType<typeof openNativeText>>;
  readonly selection: ReturnType<typeof reportTextSelection>;
}

// How long after an editor opens the page's own movement (a scroll or resize the open itself caused: layout settling,
// the app resizing the frame to the page height) is not taken as the person leaving. A person scrolling or resizing
// takes longer than this to begin. Unverified against the reported case: a defensive bound, pinned by canvasSlotTextFocusChromium.test.js.
export const OPEN_SETTLE_MS = 400;

export function createCanvasTextSession(post: (message: unknown) => void) {
  let catalog: CanvasTextCatalog | undefined;
  let active: ActiveText | undefined;
  // What is being typed in, and where: its words may no longer match the catalog's.
  let typing: { readonly key: string; readonly element: Element } | undefined;
  let focus: ReadonlySet<string> = new Set();
  let focusCopy: number | undefined;
  let openedAtMs = -Infinity;
  let rich: ReturnType<typeof openCanvasRich>;
  const finish = (action: 'apply' | 'cancel') => {
    rich?.finish(action);
    active?.editor.finish(action);
  };
  // Typed words that cannot be saved are given to the editor with the refusal, so they can be copied from there.
  const refuse = (words: readonly CarriedWords[]) => {
    assert(words.length > 0, 'Only typed words are refused');
    post({
      type: 'avb:text-refused',
      // i18n-ignore: the English fallback beside the stable `reason` code, which the editor words in the person's language (useCanvasText); a frame older than the editor sends only this text.
      message: 'The page changed while editing. The text was not saved; select it again.',
      reason: 'page-changed',
      unsaved: words.map(({ value }) => canvasTextWithoutLineEnds(value)).join('\n'),
    });
  };
  const carry = createTextCarry({
    found: (carried, runs) => {
      const current = catalog;
      assert(current !== undefined, 'Carried words are found in a catalog');
      if (carried.end.kind === 'type' && !active && rich === undefined && typeOn(carried, runs)) {
        return;
      }
      const words = runs.map((run, index) => ({ run, value: carried.words[index]?.value ?? run.target.value }));
      postTextSave(current.session, words, post);
      showCarried(words);
      post({ type: 'avb:text-inactive', session: current.session });
    },
    lost: ({ words, end }) => {
      // Typed words left standing would look saved, and on a twin's nodes they would look saved in the twin.
      if (end.kind === 'save') {
        end.takeBack();
      }
      refuse(words);
    },
  });
  // The catalog, once it is of the rendering on show: before that its paths may name other elements. The empty one the
  // host sends between two is of neither.
  const settled = () => (catalog && catalog.targets.length > 0 && canvasTextSourceMatches(catalog.file, catalog.checksum) ? catalog : undefined);
  // Somebody else's save made another catalog. An open editor goes on under it when its texts still say what they said.
  const renew = () => {
    const next = settled();
    if (!next) {
      return;
    }
    if (active && active.binding.catalog !== next) {
      const { binding, editor, selection } = active;
      const runs = binding.runs.map((run) => runInCatalog(binding.catalog, next, run, editor.pageWords));
      const found = runs.filter((run): run is TextRun => run !== undefined);
      const opened = runs[binding.runs.indexOf(binding.opened)];
      if (opened && found.length === runs.length) {
        const known = binding.catalog.session === next.session && binding.opened.target.key === opened.target.key;
        active = { binding: { catalog: next, runs: found, opened }, editor, selection };
        typing = { key: opened.target.key, element: opened.match.element };
        if (!known) {
          announce(active);
        }
      } else if (binding.runs.some(({ target }, index) => target.literal === true && runs[index] === undefined)) {
        // The page's own text is listed in the first catalog, so this one is changed, gone, or no longer told from its
        // twin. The editor does not stay open on it: a later catalog could seem to name it again, and name the twin.
        editor.hold();
        moveOn(active);
        return;
      }
    }
    carry.settle(next);
  };
  // Said when an editor opens, and again under each catalog that renews it: the host's cues belong to its own session.
  const announce = ({ binding, editor, selection }: ActiveText) => {
    const { session } = binding.catalog;
    const { key } = binding.opened.target;
    const box = binding.opened.match.element.getBoundingClientRect();
    post({ type: 'avb:text-active', session, key, rect: { x: box.left, y: box.top, w: box.width, h: box.height } });
    const typed = editor.typed().changes.find(({ run }) => binding.runs[run] === binding.opened);
    if (typed) {
      post({ type: 'avb:text-draft', session, key, value: canvasTextWithoutLineEnds(typed.value) });
    }
    selection.again();
  };
  // The page took the edited nodes away. Typed words go on in the nodes it drew instead; with none typed there is
  // nothing to lose, and the editor closes.
  const moveOn = ({ binding, editor }: ActiveText) => {
    const typed = editor.typed();
    editor.finish('leave');
    const words = carriedWords(binding.runs, typed.changes);
    if (words.length > 0) {
      carry.hold({ catalog: binding.catalog, words, wordsOf: (node) => node.data, end: { kind: 'type', opened: binding.opened, caret: typed.caret } });
      renew();
    }
  };
  const typeOn = (carried: Carry, runs: readonly TextRun[]): boolean => {
    const current = catalog;
    if (carried.end.kind !== 'type' || !current) {
      return false;
    }
    const opened = runInCatalog(carried.catalog, current, carried.end.opened, carried.wordsOf);
    const all = opened ? textRunsAround(current, opened) : [];
    const changes = runs.map((run, index) => ({
      run: all.findIndex(({ target }) => target.key === run.target.key),
      value: carried.words[index]?.value ?? run.target.value,
    }));
    if (!opened || changes.some(({ run }) => run < 0)) {
      return false;
    }
    return openPlain({ catalog: current, runs: all, opened }, { typed: { changes, caret: carried.end.caret } });
  };
  // `from`: the press that opened the text, or the words typed in it before the page changed.
  const openPlain = (binding: TextBinding, from: { readonly event: MouseEvent } | { readonly typed: TypedText }): boolean => {
    const { runs, opened } = binding;
    const space = { runs: runs.map((run) => run.match.nodes), primary: runs.indexOf(opened) };
    const bound = () => active?.binding ?? binding;
    const editor = openNativeText(
      opened.match,
      space,
      'event' in from ? from.event : undefined,
      {
        changed: (value) => {
          const now = bound();
          post({ type: 'avb:text-draft', session: now.catalog.session, key: now.opened.target.key, value: canvasTextWithoutLineEnds(value) });
        },
        refused: () =>
          // i18n-ignore: the English fallback beside the stable `reason` code, which the editor words in the person's language (useCanvasText); a frame older than the editor sends only this text.
          post({ type: 'avb:text-refused', message: 'This selection reaches text that cannot be changed along with it.', reason: 'selection-reaches' }),
        done: (result) => {
          const now = bound();
          active?.selection.stop();
          active = undefined;
          // Save precedes inactive so the panel can retain its draft until the
          // source acknowledges it, without flashing the old text on blur.
          commit(now, result);
          post({ type: 'avb:text-inactive', session: now.catalog.session });
        },
      },
      opened.target.breaks,
    );
    if (!editor) {
      return false;
    }
    openedAtMs = performance.now();
    const root = textEditorRoot(opened.match);
    active = { binding, editor, selection: reportTextSelection({ bound, root, editor }, post) };
    typing = { key: opened.target.key, element: opened.match.element };
    announce(active);
    if ('typed' in from) {
      editor.retype(from.typed);
    }
    return true;
  };
  const commit = (binding: TextBinding, result: NativeTextResult) => {
    const words = carriedWords(binding.runs, result.changes);
    if (words.length === 0) {
      return;
    }
    // A newer catalog, or a rendering whose catalog is still on its way: the words are saved under that one.
    if (result.restored && (catalog !== binding.catalog || !canvasTextSourceMatches(binding.catalog.file, binding.catalog.checksum))) {
      const page = new Map(binding.runs.flatMap(({ match }) => match.nodes).map((node) => [node, node.data]));
      const takeBack = showCommitted(binding, words, result);
      const shown = new Map(Array.from(page.keys(), (node) => [node, node.data]));
      // A node still showing the typed words stands for what the page rendered in it.
      carry.hold({
        catalog: binding.catalog,
        words,
        wordsOf: (node) => (node.data === shown.get(node) ? (page.get(node) ?? node.data) : node.data),
        end: { kind: 'save', takeBack },
      });
      renew();
      return;
    }
    if (!result.restored || !words.every(({ run }) => matchCanvasText(run.target, run.match.element))) {
      refuse(words);
      return;
    }
    postTextSave(binding.catalog.session, words, post);
    showCommitted(binding, words, result);
  };
  return {
    catalog: () => catalog,
    focus: () => focus, // The selected node's page path.
    focusCopy: () => focusCopy, // Which of its copies is selected; undefined when the selection is of every copy.
    editing: () => (active ? typing?.key : undefined),
    editingElement: () => (active ? typing?.element : undefined),
    contains: (event: MouseEvent) => (rich ? rich.contains(event) : (active?.editor.contains(event) ?? false)),
    dismiss: () => {
      finish('apply');
      carry.leave();
    },
    // A scroll or resize ends the plain text edit, unless it is the open's own settling. The block editor stays: its
    // own typing moves the page (Enter near the bottom scrolls to the caret, a new block grows the frame), so only its
    // `+` is placed again.
    dismissOnMovement: () => {
      assert(OPEN_SETTLE_MS > 0, 'The settle window is positive');
      if (rich) {
        rich.replus();
        return;
      }
      if (performance.now() - openedAtMs >= OPEN_SETTLE_MS) {
        finish('apply');
      }
    },
    // Before a new rendering is patched in: the page's own words stand in the nodes for as long as that takes.
    hold: () => active?.editor.hold(),
    // After it, or after a change the canvas shows ahead of one.
    reconcile: () => {
      const edited = active;
      if (!edited) {
        return;
      }
      if (edited.editor.resume()) {
        // The new rendering may move the page as it settles, as opening the editor may.
        openedAtMs = performance.now();
      } else {
        moveOn(edited);
      }
    },
    // The person left the page's window: nothing takes the caret back there.
    away: () => carry.leave(),
    // A rendering's source is known.
    rendered: renew,
    // The document goes (a reload the patch asked for): words still being typed are said to be unsaved.
    leaving: () => {
      const edited = active;
      const words = edited ? carriedWords(edited.binding.runs, edited.editor.typed().changes) : [];
      edited?.editor.finish('cancel');
      if (words.length > 0) {
        refuse(words);
      }
      carry.drop();
    },
    receive: (input: unknown) => {
      // A pasted image's answer reaches whichever editor waits for it, one already closed too.
      if (receiveRichImage(input)) {
        return;
      }
      if (isRichMessage(input, 'avb:rich-hold')) {
        rich?.hold();
        return;
      }
      const step = richHistoryStep(input);
      if (step !== undefined) {
        rich?.step(step);
        return;
      }
      if (isRichMessage(input, 'avb:rich-resume')) {
        rich?.resume();
        return;
      }
      const choice = readRichBlockRequest(input);
      if (choice !== undefined) {
        // Only an open rich text editor takes a choice, from whichever catalog of this file drew its `+`.
        rich?.choose(choice.choice);
        return;
      }
      const request = readCanvasTextRequest(input);
      if (!request) {
        return;
      }
      if (request.kind === 'focus') {
        focus = new Set(request.value.paths);
        focusCopy = request.value.occurrence;
        return;
      }
      if (request.kind === 'close') {
        if (active?.binding.catalog.session === request.value.session) {
          finish(request.value.action);
        }
        return;
      }
      // Rich text being typed outlives a catalog the host rebuilt for the same file (a rescan, a settings read): its blocks
      // are saved whole, by the instance, under whatever session is current when it finishes.
      const richGoesOn = rich !== undefined && catalog?.file === request.value.file;
      if (catalog !== undefined && catalog.file !== request.value.file) {
        // Another file is open: these words have no place in it.
        const edited = active;
        const words = edited ? carriedWords(edited.binding.runs, edited.editor.typed().changes) : [];
        finish('cancel');
        if (words.length > 0) {
          refuse(words);
        }
        carry.drop();
      }
      const renewed = richGoesOn && catalog?.session !== request.value.session;
      catalog = request.value;
      if (renewed) {
        rich?.announce();
      }
      renew();
    },
    open: (target: CanvasTextTarget, match: TextMatch, event: MouseEvent) => {
      finish('apply');
      const current = catalog;
      if (!current) {
        return;
      }
      // Text whose component allows breaks is edited as the browser edits a block (frameRichText.ts): Enter, ⌘/Ctrl Enter,
      // Backspace over a <br>, undo all behave as in any editor, and the whole content is saved as one edit.
      const place = canvasEditingPlace(target, match);
      if (place !== undefined) {
        const name = {
          id: crypto.randomUUID(),
          file: current.file,
          root: place.kind === 'rich' ? place.richRoot : target.path,
          breaks: place.kind,
        };
        // Set once the opening is defined: a later refusal opens it again, from the host's message, not from within itself.
        let reopen: ((kept: RichTextKept) => void) | undefined;
        const start = (kept?: RichTextKept): boolean => {
          const context = {
            session: () => catalog?.session ?? current.session,
            target,
            place,
            at: event,
            name,
            // Only while nothing else is being typed: the unsaved words stay on screen either way.
            again: (unsaved: RichTextKept) => {
              if (rich === undefined && !active) {
                reopen?.(unsaved);
              }
            },
            ...(kept === undefined ? {} : { kept }),
          };
          rich = openCanvasRich(context, post, () => {
            rich = undefined;
          });
          return rich !== undefined;
        };
        reopen = start;
        start();
        if (rich) {
          openedAtMs = performance.now();
          return;
        }
      }
      const opened = { target, match };
      if (!openPlain({ catalog: current, runs: textRunsAround(current, opened), opened }, { event })) {
        // i18n-ignore: the English fallback beside the stable `reason` code, which the editor words in the person's language (useCanvasText); a frame older than the editor sends only this text.
        post({ type: 'avb:text-refused', message: 'This text cannot be edited safely.', reason: 'unsafe' });
      }
    },
  };
}

interface CanvasRichContext {
  readonly session: () => string;
  readonly target: CanvasTextTarget;
  readonly place: RichTextPlace;
  readonly at: MouseEvent;
  readonly name: CanvasRichEditName;
  /** Opens the editor again on words that did not reach the page. */
  readonly again: (kept: RichTextKept) => void;
  readonly kept?: RichTextKept;
}

// The rich text editor over a component instance's blocks (frameRichText.ts): its `+` and its one save.
function openCanvasRich(context: CanvasRichContext, post: (message: unknown) => void, closed: () => void) {
  const editor = openRichText(
    context.place,
    context.at,
    {
      edit: context.name.id,
      plus: (rect) => post({ type: 'avb:rich-plus', session: context.session(), ...(rect ? { rect } : {}) }),
      draft: (html, caret) => post({ type: 'avb:rich-draft', session: context.session(), key: context.target.key, html, caret, edit: context.name }),
      done: (html, base) => {
        closed();
        if (html !== undefined) {
          post({ type: 'avb:rich-save', session: context.session(), key: context.target.key, html, base, edit: context.name });
        }
        post({ type: 'avb:text-inactive', session: context.session() });
      },
      images: (images, dropped) => post({ type: 'avb:rich-images', session: context.session(), edit: context.name, images, dropped }),
      later: (html, base) => post({ type: 'avb:rich-save', session: context.session(), key: context.target.key, html, base, edit: context.name }),
      unsaved: context.again,
      unconfirmed: () =>
        // i18n-ignore: the English fallback beside the stable `reason` code, which the editor words in the person's language (useCanvasText); a frame older than the editor sends only this text.
        post({ type: 'avb:text-refused', message: 'The page changed while editing. The text was not saved; select it again.', reason: 'page-changed' }),
    },
    context.kept,
  );
  if (!editor) {
    return undefined;
  }
  // Said when the editor opens, and again under each catalog the host rebuilds meanwhile: the host's editing cues (the
  // name tag hidden, the source cue) belong to its current session, as plain text editing has them.
  const announce = () => {
    const box = editor.container.getBoundingClientRect();
    const rect = { x: box.left, y: box.top, w: box.width, h: box.height };
    post({ type: 'avb:text-active', session: context.session(), key: context.target.key, rect, blocks: true });
    editor.replus();
  };
  announce();
  return { ...editor, announce };
}

// What the host says about its `+`: pressed (the blur that press caused is not the person leaving), or closed with
// nothing chosen.
function isRichMessage(input: unknown, type: 'avb:rich-hold' | 'avb:rich-resume'): boolean {
  return typeof input === 'object' && input !== null && 'type' in input && input.type === type;
}

// The menu's undo or redo, for the rich text being typed.
function richHistoryStep(input: unknown): 'undo' | 'redo' | undefined {
  if (typeof input !== 'object' || input === null || !('type' in input) || input.type !== 'avb:rich-history' || !('step' in input)) {
    return undefined;
  }
  return input.step === 'undo' || input.step === 'redo' ? input.step : undefined;
}

function readRichBlockRequest(input: unknown) {
  try {
    return parseRichBlockRequest(input);
  } catch {
    // Not a `+` choice, or a malformed one: nothing is edited.
    return undefined;
  }
}

const INLINE_TAGS_SET: ReadonlySet<string> = new Set(['STRONG', 'EM', 'B', 'I', 'A', 'SPAN', 'SUP', 'SUB', 'CODE', 'SMALL', 'MARK', 'U', 'S']);

// Where text that allows breaks is edited: a rich text instance's blocks, or the element holding a line of words (when
// it holds nothing but the instance's inline words; otherwise the run editor below types the break as before).
function canvasEditingPlace(target: CanvasTextTarget, match: TextMatch): RichTextPlace | undefined {
  if (target.breaks === 'rich' && target.richRoot !== undefined) {
    return { kind: 'rich', block: match.element, richRoot: target.richRoot };
  }
  // The whole line of words: past the inline markup the words sit in (`<strong>` in a <p>) to the block holding them,
  // which is what the save writes over.
  let container = target.breaks === 'line' ? textEditorRoot(match) : undefined;
  for (let depth = 0; container?.parentElement && INLINE_TAGS_SET.has(container.tagName) && depth < 16; depth++) {
    container = container.parentElement;
  }
  return container !== undefined && holdsInlineWords(container) ? { kind: 'line', container } : undefined;
}

// The selected words, as offsets into the text that holds them and a box,
// whenever they change — so the host can offer formatting over them. Only a
// change is posted: dragging a selection fires selectionchange on every pixel.
//
// The words may sit in the opened text or in other literal text of the same
// editor that inline markup sets apart: "visually" in `Edit <strong>visually</strong>`
// is its own text, and selecting it must offer the bar with Bold lit, or bold
// words could never be unbolded on the canvas. Nothing is offered once words
// changed in a run the press would not save: a press closes the editor and
// saves the selected text alone, which would lose them.
function reportTextSelection(
  context: {
    /** The texts as the catalog of the moment names them. */
    readonly bound: () => TextBinding;
    readonly root: HTMLElement | undefined;
    readonly editor: { readonly spread: () => boolean; readonly edited: () => boolean };
  },
  post: (message: unknown) => void,
): { readonly stop: () => void; readonly again: () => void } {
  let last = '';
  let lastKey = context.bound().opened.target.key;
  const report = () => {
    const { session } = context.bound().catalog;
    const selection = window.getSelection();
    const held = selectedText(context);
    let range = undefined;
    if (held && selection?.rangeCount) {
      // Offsets cross folded (canvasTextFolded): the host's text may differ
      // from this one in whitespace alone.
      const text = held.nodes.map((node) => node.data).join('');
      const start = canvasTextFolded(text, held.offsets.start);
      const end = canvasTextFolded(text, held.offsets.end);
      if (start < end) {
        const box = selection.getRangeAt(0).getBoundingClientRect();
        range = { start, end, rect: { x: box.left, y: box.top, w: box.width, h: box.height } };
      }
    }
    const key = held && range ? held.key : lastKey;
    const next = range ? JSON.stringify({ key, range }) : 'none';
    if (next !== last) {
      last = next;
      lastKey = key;
      post({ type: 'avb:text-selection', session, key, ...(range ? { range } : {}) });
    }
  };
  document.addEventListener('selectionchange', report);
  return {
    stop: () => {
      document.removeEventListener('selectionchange', report);
      if (last !== '' && last !== 'none') {
        post({ type: 'avb:text-selection', session: context.bound().catalog.session, key: lastKey });
      }
    },
    // Under another catalog: the words selected are said again, by the name they have there.
    again: () => {
      const said = last !== '' && last !== 'none';
      lastKey = context.bound().opened.target.key;
      last = '';
      if (said) {
        report();
      }
    },
  };
}

interface SelectedText {
  readonly key: string;
  readonly nodes: readonly Text[];
  readonly offsets: TextOffsets;
}

// Which literal text holds the whole selection, and where in it. The opened
// text first; otherwise another text inside the editor, found the way a
// double click finds one, and only while nothing has been typed.
function selectedText(context: Parameters<typeof reportTextSelection>[0]): SelectedText | undefined {
  const { editor } = context;
  const { opened, catalog } = context.bound();
  const own = textSelection(opened.match.nodes);
  if (own) {
    return editor.spread() ? undefined : { key: opened.target.key, nodes: opened.match.nodes, offsets: own };
  }
  if (editor.edited()) {
    return undefined;
  }
  const selection = window.getSelection();
  const container = selection?.rangeCount ? selection.getRangeAt(0).startContainer : undefined;
  if (!(container instanceof Text) || !container.parentElement || !context.root?.contains(container)) {
    return undefined;
  }
  const target = innerTextTarget(catalog, container);
  if (!target) {
    return undefined;
  }
  assert(target.match.nodes.includes(container), 'The found text holds the selection start');
  const offsets = textSelection(target.match.nodes);
  return offsets ? { key: target.target.key, nodes: target.match.nodes, offsets } : undefined;
}

// The literal catalog text whose words include `node`. The catalog is bounded
// by its parser and the ancestor walk by a fixed depth.
function innerTextTarget(catalog: CanvasTextCatalog, node: Text): TextRun | undefined {
  const element = node.parentElement;
  assert(element !== null, 'A selected text sits in an element');
  const ancestors = new Set<string>();
  let current: Element | undefined = element;
  for (let depth = 0; current && depth < 32; depth++) {
    pathsOf(current).forEach((path) => ancestors.add(path));
    current = current.parentElement ?? undefined;
  }
  for (const target of catalog.targets) {
    if (target.literal !== true || !ancestors.has(target.parent)) {
      continue;
    }
    if (target.scope !== undefined && !ancestors.has(target.scope)) {
      continue;
    }
    const match = matchCanvasText(target, element);
    if (match?.nodes.includes(node)) {
      return { target, match };
    }
  }
  return undefined;
}

// The texts whose words changed, with what was typed. A change that is only an empty line's held-open space is none.
function carriedWords(runs: readonly TextRun[], changes: NativeTextResult['changes']): readonly CarriedWords[] {
  return changes.flatMap(({ run, value }) => {
    const changed = runs[run];
    assert(changed !== undefined, 'A changed run is one of the editor runs');
    return canvasTextWithoutLineEnds(value) === changed.target.value ? [] : [{ run: changed, value }];
  });
}

// One message for every run: they are one edit, and must land or fail together.
function postTextSave(session: string, words: readonly CarriedWords[], post: (message: unknown) => void): void {
  const [first, ...also] = words.map(({ run, value }) => ({ key: run.target.key, value: canvasTextWithoutLineEnds(value) }));
  assert(first !== undefined, 'A save holds typed words');
  post({ type: 'avb:text-save', session, ...first, ...(also.length ? { also } : {}) });
}

// Typed line breaks are saved as markup: the rendered `<br>` and its words arrive as new nodes, beside which kept words
// would show twice. Any other words the page keeps showing as typed until the preview renders the saved source.
function showsAsTyped(words: readonly CarriedWords[]): boolean {
  return !words.some(({ run, value }) => run.target.breaks !== undefined && canvasTextWithoutLineEnds(value).includes('\n'));
}

function showCommitted(binding: TextBinding, words: readonly CarriedWords[], result: NativeTextResult): () => void {
  if (!showsAsTyped(words)) {
    return () => {};
  }
  return showTypedWords(
    binding.runs.flatMap((run) => run.match.nodes),
    result.keep,
  );
}

// The rendering the words waited for took them back; they show again until their own.
function showCarried(words: readonly CarriedWords[]): void {
  if (!showsAsTyped(words)) {
    return;
  }
  for (const { run, value } of words) {
    const { nodes } = run.match;
    const [first, ...rest] = nodes;
    // Still showing them: the rendering was there already, and only its catalog was awaited.
    if (first === undefined || nodes.map((node) => node.data).join('') === value) {
      continue;
    }
    showTypedWords(nodes, () => {
      first.data = value;
      for (const node of rest) {
        node.data = '';
      }
    });
  }
}

function readCanvasTextRequest(input: unknown) {
  try {
    const focus = parseCanvasTextFocus(input);
    if (focus) {
      return { kind: 'focus', value: focus } as const;
    }
    const close = parseCanvasTextClose(input);
    if (close) {
      return { kind: 'close', value: close } as const;
    }
    return { kind: 'catalog', value: parseCanvasTextCatalog(input) } as const;
  } catch {
    // Ignore other protocols and malformed data before running trusted control flow.
    return undefined;
  }
}
