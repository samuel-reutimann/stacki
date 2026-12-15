// Goal: a push of a work branch runs the suites its change is likely to break, and never a silent subset of a huge change.
// Method: hand the pure selection changed files and test texts, one case per way a suite is found
// (it changed, it names the module, its folder mirrors the file's), plus the cases that must find
// nothing and the two bounds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AFFECTED_LIMITS, affectedSuites, mirrorFolder, moduleText, type TestSource } from '#dist/scripts/gate/affectedSuites.js';

const TESTS: readonly TestSource[] = [
  { file: 'test/renderer/git/chip.test.js', text: "require(repoPath('src/features/git/GitChip'))" },
  { file: 'test/renderer/ui/button.test.js', text: "load('src/ui/Button.tsx')" },
  { file: 'test/shared/properties/roles.test.ts', text: "from 'shared/properties/projectRoles'" },
  { file: 'test/electron/far.test.ts', text: "require('shared/properties/projectRoles')" },
  { file: 'studio/test/publish.test.ts', text: "load('src/features/publishing/publish'); from './fixture'" },
];

function selected(changed: readonly string[]): readonly string[] {
  const result = affectedSuites(changed, TESTS);
  assert.equal(result.kind, 'suites');
  return result.kind === 'suites' ? [...result.desktop, ...result.studio] : [];
}

test('a suite is found by its own change, by the module it names, and by its folder', () => {
  assert.deepEqual(selected(['test/renderer/ui/button.test.js']), ['test/renderer/ui/button.test.js']);
  assert.deepEqual(selected(['shared/properties/projectRoles.ts']), ['test/shared/properties/roles.test.ts', 'test/electron/far.test.ts']);
  assert.deepEqual(selected(['src/features/git/other.ts']), ['test/renderer/git/chip.test.js']);
  assert.deepEqual(selected(['studio/src/features/publishing/publish.ts']), ['studio/test/publish.test.ts']);
  assert.deepEqual(selected(['studio/test/fixture.ts']), ['studio/test/publish.test.ts'], 'a changed helper');
});

test('files no suite reads select nothing', () => {
  assert.deepEqual(selected(['docs/contracts.md', '.agent.json']), []);
  assert.deepEqual(selected([]), []);
  assert.equal(moduleText('docs/contracts.md'), undefined);
});

test('the mirror is the nearest folder with suites, never the whole top folder', () => {
  const folders = new Set(['test/shared', 'test/shared/properties']);
  assert.equal(mirrorFolder('shared/properties/i18n/messages/de/git.ts', folders), 'test/shared/properties');
  assert.equal(mirrorFolder('shared/core/limits.ts', folders), undefined);
  assert.equal(mirrorFolder('docs/contracts.md', folders), undefined);
});

test('a change past either bound asks for the full gate', () => {
  const files = Array.from({ length: AFFECTED_LIMITS.changedFilesMax + 1 }, (_, index) => `docs/${index}.md`);
  assert.equal(affectedSuites(files, TESTS).kind, 'too-many');
  assert.equal(affectedSuites(files.slice(1), TESTS).kind, 'suites');
  const many = Array.from({ length: AFFECTED_LIMITS.suitesMax + 1 }, (_, index) => ({ file: `test/shared/core/${index}.test.ts`, text: '' }));
  assert.equal(affectedSuites(['shared/core/limits.ts'], many).kind, 'too-many');
  assert.equal(affectedSuites(['shared/core/limits.ts'], many.slice(1)).kind, 'suites');
});
