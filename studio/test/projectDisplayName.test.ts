// Goal: a hosted workspace shows the site's own name, never "Example site" when the site declares one.
// Method: write throwaway workspaces with and without `src/consts.ts`, read the name, and feed the pure parser the
// spellings a consts module uses, plus the ones it must refuse.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectDisplayName, siteNameIn } from '../src/features/project/projectDisplayName';

async function workspace(context: TestContext, consts: string | undefined): Promise<string> {
  const parent = await mkdtemp(path.join(tmpdir(), 'studio-project-name-'));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'workspace');
  await mkdir(path.join(root, 'src'), { recursive: true });
  if (consts !== undefined) {
    await writeFile(path.join(root, 'src/consts.ts'), consts);
  }
  return root;
}

test('a hosted workspace is named after SITE_NAME', async (context) => {
  const root = await workspace(context, `export const SITE_TITLE = 'Home';\nexport const SITE_NAME = "Tailor & Sons Ltd";\n`);
  assert.equal(await projectDisplayName(root), 'Tailor & Sons Ltd');
});

test('a hosted workspace without consts keeps the sample name', async (context) => {
  assert.equal(await projectDisplayName(await workspace(context, undefined)), 'Example site');
});

test('a hosted workspace whose consts declare no SITE_NAME keeps the sample name', async (context) => {
  assert.equal(await projectDisplayName(await workspace(context, `export const TITLE = 'x';\n`)), 'Example site');
});

test('a local project keeps its folder name, whatever its consts say', async (context) => {
  const parent = await mkdtemp(path.join(tmpdir(), 'studio-project-name-'));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'my-site');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src/consts.ts'), `export const SITE_NAME = 'Other';\n`);
  assert.equal(await projectDisplayName(root), 'my-site');
});

test('SITE_NAME is read in every quote style and with a type annotation', () => {
  assert.equal(siteNameIn(`export const SITE_NAME = 'Single';`), 'Single');
  assert.equal(siteNameIn(`export const SITE_NAME = "Double";`), 'Double');
  assert.equal(siteNameIn('export const SITE_NAME = `Back`;'), 'Back');
  assert.equal(siteNameIn(`export const SITE_NAME: string = 'Typed';`), 'Typed');
});

test('SITE_NAME that is not a plain string literal is refused', () => {
  assert.equal(siteNameIn(`export const SITE_NAME = process.env.NAME;`), undefined);
  assert.equal(siteNameIn(`export const SITE_NAME = 'Mixed";`), undefined);
  assert.equal(siteNameIn(`export const SITE_NAME = '   ';`), undefined);
  assert.equal(siteNameIn(`const SITE_NAME = 'Not exported';`), undefined);
});

test('a relative root is a programmer error', async () => {
  await assert.rejects(projectDisplayName('workspace'), /Assertion failed: The project root is absolute/);
});
