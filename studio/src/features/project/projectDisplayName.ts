// The name Studio shows for the project in its header.
//
// Webroids customization (docs/webroids-customizations.md): a hosted workspace is always the folder `workspace`, which
// upstream shows as "Example site". It is named after the site's own `SITE_NAME` in `src/consts.ts` instead, the
// constant the Lumos boilerplate declares; a site without one keeps the old name.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert } from '../../../vendor/stacki/shared/core/assert';

// i18n-ignore: the sample project's own name (project data, not interface text).
const SAMPLE_NAME = 'Example site';
// One line, one kind of quote: a plain string literal, never an expression Studio would have to run.
const SITE_NAME = /export const SITE_NAME\s*(?::\s*string\s*)?=\s*(["'`])([^"'`\n]+)\1/;

export async function projectDisplayName(root: string): Promise<string> {
  assert(path.isAbsolute(root), 'The project root is absolute');
  if (path.basename(root) !== 'workspace') {
    return path.basename(root);
  }
  // The name is only a label: a missing or unreadable file falls back to the sample name rather than failing the
  // whole project read.
  const consts = await readFile(path.join(root, 'src/consts.ts'), 'utf8').catch(() => '');
  const name = siteNameIn(consts) ?? SAMPLE_NAME;
  assert(name.length > 0, 'The project name is never empty');
  assert(!name.includes('\n'), 'The project name is one line');
  return name;
}

/** The `SITE_NAME` a consts module declares as a plain string literal, or undefined. */
export function siteNameIn(source: string): string | undefined {
  const name = SITE_NAME.exec(source)?.[2]?.trim();
  if (name === undefined) {
    return undefined;
  }
  if (name.length === 0) {
    return undefined;
  }
  return name;
}
