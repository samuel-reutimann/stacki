// Goal: the image's dependency cache holds what `npm ci` needs, packages the site carries itself included, and nothing else.
// Method: write a throwaway site, run the real preparation from a throwaway Studio folder, and read what it copied.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareSiteCache } from '../scripts/siteCache';

async function site(context: TestContext): Promise<{ readonly root: string; readonly cache: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-site-cache-'));
  const studio = path.join(root, 'studio');
  await mkdir(studio);
  await writeFile(path.join(root, 'package.json'), '{"name":"site"}');
  await writeFile(path.join(root, 'package-lock.json'), '{}');
  const previous = { directory: process.cwd(), root: process.env['STUDIO_PROJECT_ROOT'] };
  process.chdir(studio);
  delete process.env['STUDIO_PROJECT_ROOT'];
  context.after(async () => {
    process.chdir(previous.directory);
    if (previous.root !== undefined) {
      process.env['STUDIO_PROJECT_ROOT'] = previous.root;
    }
    await rm(root, { recursive: true, force: true });
  });
  return { root, cache: path.join(studio, '.studio-image/site') };
}

test('vendored package tarballs travel with the manifests, other vendored files do not', async (context) => {
  const { root, cache } = await site(context);
  await mkdir(path.join(root, 'vendor'));
  await writeFile(path.join(root, 'vendor/private-1.0.0.tgz'), 'tarball');
  await writeFile(path.join(root, 'vendor/notes.md'), 'source');
  await prepareSiteCache();
  assert.equal(await readFile(path.join(cache, 'vendor/private-1.0.0.tgz'), 'utf8'), 'tarball');
  assert.deepEqual(await readdir(path.join(cache, 'vendor')), ['private-1.0.0.tgz']);
  await rm(path.join(root, 'vendor'), { recursive: true });
  await prepareSiteCache();
  assert.deepEqual((await readdir(cache)).sort(), ['package-lock.json', 'package.json'], 'a tarball the site dropped leaves the cache');
});

test('a site without vendored packages gets only its manifests', async (context) => {
  const { cache } = await site(context);
  await prepareSiteCache();
  assert.deepEqual((await readdir(cache)).sort(), ['package-lock.json', 'package.json']);
});
