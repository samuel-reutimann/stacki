import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Docker receives only dependency manifests, never local site drafts or credentials.
export async function prepareSiteCache() {
  const root = path.resolve(process.env['STUDIO_PROJECT_ROOT'] ?? '..');
  const destination = '.studio-image/site';
  await mkdir(destination, { recursive: true });
  await copyVendoredPackages(path.join(root, 'vendor'), path.join(destination, 'vendor'));
  try {
    await readFile(path.join(root, 'package-lock.json'));
    await copyFile(path.join(root, 'package.json'), path.join(destination, 'package.json'));
    await copyFile(path.join(root, 'package-lock.json'), path.join(destination, 'package-lock.json'));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
    await rm(path.join(destination, 'package-lock.json'), { force: true });
    await writeFile(path.join(destination, 'package.json'), '{"private":true}');
  }
}

/**
 * Webroids customization: a site may depend on packages it carries itself (`file:vendor/name.tgz`), such as private ones
 * the image cannot fetch. Their tarballs travel with the manifests, or `npm ci` in the image fails. Only tarballs: a
 * site's other vendored files are source, which the image must not hold.
 */
async function copyVendoredPackages(from: string, to: string) {
  await rm(to, { recursive: true, force: true });
  const names = await readdir(from).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  });
  for (const name of names.filter((entry) => entry.endsWith('.tgz'))) {
    await cp(path.join(from, name), path.join(to, name));
  }
}
