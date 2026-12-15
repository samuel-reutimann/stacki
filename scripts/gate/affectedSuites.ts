// The suites a change is likely to break, for the push of a work branch (scripts/policy/pushChecks.mts).
//
// How a suite is found, from the changed files alone:
// - a changed test file is its own suite;
// - a suite that names a changed module, by import, require or path text, tests that module;
// - a suite in the folder that mirrors a changed file's folder (src/features/git → test/renderer/git).
// Why this is enough: it is a first answer, not the verdict. A change can break a suite that
// reaches it through other modules; the full gate, which must pass before the branch merges, runs
// every suite. Following every import instead would select nearly all of them for a shared module.
//
// `node dist/scripts/gate/affectedSuites.js <base> <commit>` prints the selection as JSON.

import childProcess = require('node:child_process');
import fs = require('node:fs');
import path = require('node:path');
import { discoverTestFiles, suitesFor, suitesInTier } from './testDiscovery';

export const AFFECTED_LIMITS = {
  /** Changed files one push may hold; a larger change runs the full gate. */
  changedFilesMax: 1_000,
  /** Suites (Desktop and Studio together) a push runs; beyond it the full gate costs about the same. */
  suitesMax: 400,
  gitOutputBytesMax: 8_000_000,
  gitTimeoutMs: 120_000,
} as const satisfies Record<string, number>;

export interface TestSource {
  readonly file: string;
  readonly text: string;
}

export type AffectedSelection =
  { readonly kind: 'suites'; readonly desktop: readonly string[]; readonly studio: readonly string[] } | { readonly kind: 'too-many'; readonly reason: string };

const CODE_FILE = /\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/;
const TEST_FOLDERS = ['studio/test/', 'test/'] as const;
// Source folders and the test folders that mirror them, most specific first.
const MIRRORS = [
  { source: 'src/features/', test: 'test/renderer/' },
  { source: 'src/', test: 'test/renderer/' },
  { source: 'shared/', test: 'test/shared/' },
  { source: 'electron/', test: 'test/electron/' },
  { source: 'scripts/', test: 'test/scripts/' },
] as const;

/** The text a suite holds when it names this file, or undefined for a file no import names. */
export function moduleText(file: string): string | undefined {
  if (!CODE_FILE.test(file)) {
    return undefined;
  }
  const module = file.replace(CODE_FILE, '');
  // Tests reach a helper by a relative path that can be as short as './name'.
  if (TEST_FOLDERS.some((folder) => file.startsWith(folder))) {
    return `/${path.posix.basename(module)}`;
  }
  // Studio's own tests write '../src/…', so the package folder is not part of the text.
  return module.replace(/^studio\//, '');
}

/** The test folder that mirrors a file's folder: the nearest one above it that holds suites. */
export function mirrorFolder(file: string, testFolders: ReadonlySet<string>): string | undefined {
  const mirror = MIRRORS.find((candidate) => file.startsWith(candidate.source));
  if (mirror === undefined) {
    return undefined;
  }
  let folder = path.posix.dirname(mirror.test + file.slice(mirror.source.length));
  const stop = path.posix.dirname(`${mirror.test}root`);
  // Each pass removes one folder from a finite path, so the loop ends at `stop`.
  while (folder.startsWith(`${stop}/`)) {
    if (testFolders.has(folder)) {
      return folder;
    }
    folder = path.posix.dirname(folder);
  }
  return undefined;
}

export function affectedSuites(changed: readonly string[], tests: readonly TestSource[]): AffectedSelection {
  if (changed.length > AFFECTED_LIMITS.changedFilesMax) {
    return { kind: 'too-many', reason: `${changed.length} changed files` };
  }
  const changedSet = new Set(changed);
  const texts = changed.map(moduleText).filter((text) => text !== undefined);
  const testFolders = new Set(tests.map((test) => path.posix.dirname(test.file)));
  const folders = new Set(changed.map((file) => mirrorFolder(file, testFolders)).filter((folder) => folder !== undefined));
  const selected = tests
    .filter((test) => changedSet.has(test.file) || folders.has(path.posix.dirname(test.file)) || texts.some((text) => test.text.includes(text)))
    .map((test) => test.file);
  if (selected.length > AFFECTED_LIMITS.suitesMax) {
    return { kind: 'too-many', reason: `${selected.length} affected suites` };
  }
  return {
    kind: 'suites',
    desktop: selected.filter((file) => file.startsWith('test/')),
    studio: selected.filter((file) => file.startsWith('studio/test/')),
  };
}

function changedFilesBetween(root: string, base: string, commit: string): readonly string[] {
  // Renames are listed as a deletion and an addition: a suite may still name the old path.
  const result = childProcess.spawnSync('git', ['diff', '--name-only', '--no-renames', '-z', base, commit], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: AFFECTED_LIMITS.gitOutputBytesMax,
    timeout: AFFECTED_LIMITS.gitTimeoutMs,
    shell: false,
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`affectedSuites: git diff failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout.split('\0').filter((file) => file.length > 0);
}

/** Every suite the full gate runs, with its text: the Desktop suites and Studio's own. */
function readTestSources(root: string): readonly TestSource[] {
  // The nightly suites stay out, as in the full gate.
  const desktop = suitesInTier(suitesFor(discoverTestFiles(root)), 'every-run').map((suite) => suite.file);
  const studio = fs
    .readdirSync(path.join(root, 'studio/test'))
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => `studio/test/${name}`);
  return [...desktop, ...studio].map((file) => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }));
}

function main(argumentsList: readonly string[]): number {
  const [base, commit] = argumentsList;
  if (base === undefined || commit === undefined) {
    console.error('usage: affectedSuites.js <base> <commit>');
    return 2;
  }
  const root = process.cwd();
  console.log(JSON.stringify(affectedSuites(changedFilesBetween(root, base, commit), readTestSources(root))));
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
