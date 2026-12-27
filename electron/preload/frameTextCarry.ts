// Typed words between two versions of the page. Somebody else saved while a person was typing: the catalog that text
// was opened under is gone, and the next one, and the rendering it is of, each arrive in their own time. The words wait
// here until both are in, then go on in the text that says what theirs said, or are handed back as not saved.
//
// Why a text is found by its words and not by its path alone: a path is an index, so an element added above moves it
// onto another text. Words that stand in the same nodes are the same text; anywhere else, only one text may say them.
// Where several texts say the same, one of them coming or going leaves neither words nor nodes to tell them apart by (the
// patch may keep the nodes of a removed card for its twin): then nothing is saved, unless the text has kept its place.

import type { CanvasTextCatalog, CanvasTextTarget } from '../../shared/properties/canvasText';
import { assert } from '../../shared/core/assert';
import { elementsWithPath } from './frameRegions';
import { matchCanvasText, type TextRun, type WordsOf } from './frameTextMatch';
import type { TextOffsets } from './frameTextSelection';

/** One text that was typed in: where it was, and what it says now. */
export interface CarriedWords {
  readonly run: TextRun;
  readonly value: string;
}

/**
 * `save`: the person has left the text; `takeBack` puts the page's own words where it shows the typed ones meanwhile.
 * `type`: they are still typing in it, with the caret there.
 */
export type CarryEnd =
  { readonly kind: 'save'; readonly takeBack: () => void } | { readonly kind: 'type'; readonly opened: TextRun; readonly caret: TextOffsets };

export interface Carry {
  /** The catalog the words were typed under. */
  readonly catalog: CanvasTextCatalog;
  readonly words: readonly CarriedWords[];
  readonly end: CarryEnd;
  readonly wordsOf: WordsOf;
}

/** The bound on waiting for the next catalog and its rendering: what the canvas allows a rendering (frameTextNative.ts). */
export const CARRY_MS_MAX = 20_000;
/** Text from data, a prop or a CMS entry is traced after the page's own text is listed, so it may come a little later. */
export const CARRY_TRACE_MS_MAX = 3_000;

/** The text of `next` that `run`, a text of `before`, is; undefined when no text, or more than one, could be it. */
export function runInCatalog(before: CanvasTextCatalog, next: CanvasTextCatalog, run: TextRun, wordsOf: WordsOf): TextRun | undefined {
  const { nodes } = run.match;
  assert(nodes.length > 0, 'runInCatalog: a run has words');
  const same = textsThatMayBe(before, next, run.target);
  const element = nodes[0]?.parentElement ?? undefined;
  if (element && nodes.every((node) => node.isConnected)) {
    for (const target of same) {
      const match = matchCanvasText(target, element, wordsOf);
      if (match?.nodes.length === nodes.length && match.nodes.every((node, index) => node === nodes[index])) {
        return { target, match };
      }
    }
  }
  // The page drew other nodes for it: they are found when a single text says these words.
  const [target] = same;
  if (target === undefined || same.length !== 1) {
    return undefined;
  }
  for (const parent of elementsWithPath(target.parent)) {
    const match = matchCanvasText(target, parent, wordsOf);
    if (match) {
      return { target, match };
    }
  }
  return undefined;
}

// The texts of `next` that say what `text` said. With as many of them as before, all are still there. With more or fewer,
// `text` may be the one that went, or its twin the one that came: only the text in its old place is it, and only on a page
// where nothing else moved.
function textsThatMayBe(before: CanvasTextCatalog, next: CanvasTextCatalog, text: CanvasTextTarget): readonly CanvasTextTarget[] {
  const same = next.targets.filter((target) => saysTheSame(target, text));
  const count = before.targets.filter((target) => saysTheSame(target, text)).length;
  if (same.length === count) {
    return same;
  }
  const place = placeOf(text);
  if (before.targets.filter((target) => placeOf(target) === place).length !== 1) {
    return [];
  }
  return before.checksum === next.checksum || onlyTwinsChanged(before, next, text) ? same.filter((target) => placeOf(target) === place) : [];
}

// Every text of the same sort is where it was and says what it said, but for twins of `text` that say something else now,
// or texts that have become one. Traced texts are not compared with the page's own: they are listed later.
function onlyTwinsChanged(before: CanvasTextCatalog, next: CanvasTextCatalog, text: CanvasTextTarget): boolean {
  const was = before.targets.filter((target) => target.literal === text.literal);
  const is = next.targets.filter((target) => target.literal === text.literal);
  return (
    was.length === is.length &&
    was.every((target, index) => {
      const now = is[index];
      if (now === undefined || placeOf(now) !== placeOf(target)) {
        return false;
      }
      return now.value === target.value || saysTheSame(target, text) || saysTheSame(now, text);
    })
  );
}

const placeOf = ({ path, parent, scope, segment, copy }: CanvasTextTarget): string =>
  JSON.stringify([path, parent, scope, segment, copy?.path, copy?.index, copy?.of]);

// The same words from the same sort of source: words that became a shared value meanwhile are not this text any more.
function saysTheSame(target: CanvasTextTarget, before: CanvasTextTarget): boolean {
  return target.value === before.value && target.kind === before.kind && target.from === before.from && target.literal === before.literal;
}

/**
 * Holds one set of typed words at a time until `settle` finds their text. `found` gets the texts in the order of the
 * words; `lost` gets words whose text is not there any more, or that waited out their bound.
 */
export function createTextCarry(callbacks: { readonly found: (carry: Carry, runs: readonly TextRun[]) => void; readonly lost: (carry: Carry) => void }) {
  let current: Carry | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tracing = false;
  const take = () => {
    clearTimeout(timer);
    const taken = current;
    current = undefined;
    tracing = false;
    return taken;
  };
  const drop = () => {
    const taken = take();
    if (taken) {
      callbacks.lost(taken);
    }
  };
  return {
    drop,
    hold: (carry: Carry) => {
      assert(carry.words.length > 0, 'A carry holds typed words');
      // Two at once would be two edits racing for one source: the earlier one is said to be unsaved.
      drop();
      current = carry;
      timer = setTimeout(drop, CARRY_MS_MAX);
    },
    /** The person went elsewhere: what they typed is saved, and no editor opens under them again. */
    leave: () => {
      if (current?.end.kind === 'type') {
        // The nodes hold the page's own words since its rendering took them over.
        current = { ...current, end: { kind: 'save', takeBack: () => {} } };
      }
    },
    /** Asked whenever a catalog or a rendering arrives; `catalog` is one the page on show was rendered from. */
    settle: (catalog: CanvasTextCatalog) => {
      if (!current) {
        return;
      }
      const carry = current;
      const runs = carry.words.map(({ run }) => runInCatalog(carry.catalog, catalog, run, carry.wordsOf));
      const found = runs.filter((run): run is TextRun => run !== undefined);
      if (found.length === runs.length) {
        take();
        callbacks.found(carry, found);
      } else if (carry.words.some(({ run }, index) => run.target.literal === true && runs[index] === undefined)) {
        // The page's own text is listed in the first catalog: not there means changed or removed.
        drop();
      } else if (!tracing) {
        tracing = true;
        clearTimeout(timer);
        timer = setTimeout(drop, CARRY_TRACE_MS_MAX);
      }
    },
  };
}
