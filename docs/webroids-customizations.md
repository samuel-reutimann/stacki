# Webroids customizations

The branch `webroids/studio` in the Webroids fork is upstream Stacki plus the changes below. Every
client Studio that Webroids hosts is built from this branch, so a fix lands once for all clients
instead of once per project. Code that has no upstream equivalent is marked with the comment
«Webroids customization».

- **Base:** upstream release 1.4.32 (`5f73aea79`).
- **Updating:** merge the next upstream release into `webroids/studio`, run the full gate
  (`env -u ELECTRON_RUN_AS_NODE npm test`), then drop every entry below whose upstream status turned
  «merged» (its commit then conflicts or becomes empty).
- **Goal:** clients edit, Webroids reviews. Clients never see Git, our code pushes never block them,
  and Webroids decides what goes live.

## Patch set

| # | What | Why | How to check | Upstream |
| --- | --- | --- | --- | --- |
| 1 | Pull a repository with links; count changed lines on Git 2.39 (`gitWorkspaceMerge.ts`, `gitWorkspaceChanges.ts`) | Pull refused any repository holding a symbolic link («Publish requires regular files, not links»), and on Git 2.39 every status read failed with `rev-list … bad object` | `gitWorkspace` suite: «pull merges into local commits when the repository holds a link, and keeps the link»; on a hosted Studio, Pull from GitHub after a container restart | Cherry-picked from open PR [flowtricks/stacki#156](https://github.com/flowtricks/stacki/pull/156) |
| 2 | Role code check resolves Astro from the site first (`codeRuntimeCompiler.ts`) | The hosted image installs Studio with `--omit=dev`; every change by a role without code permission failed with «Cannot find module 'astro/package.json'» | `roleCodeAstroResolution` suite; on a hosted Studio, change a picture as a restricted role | Proposed upstream, see below |
| 3 | `&` in string props is not re-escaped (`source.ts`, `escapeAttribute`) | Studio reads attributes back raw, so `Fish & Chips` became `&amp;`, then `&amp;amp;` on every save | `source` suite: «a string prop with & survives saving what was read back, again and again» | Not proposed yet |
| 4 | Hosted workspace named after `SITE_NAME` (`projectDisplayName.ts`) | Every hosted Studio showed «Example site» | `projectDisplayName` suite; `/studio/api/project` returns the site's name | Webroids only (relies on the Lumos `src/consts.ts` convention) |

### Not needed any more

- **`enable_request_signal`** in `studio/cloudflare/wrangler.jsonc`: upstream ships it since 1.4.30.
  A project whose `wrangler.jsonc` predates 1.4.30 still has to add it by hand
  (`studio/docs/cloudflare.md`).
- **Runtime image on `node:22-trixie-slim`** (a client project switched to Debian trixie for Git
  2.47): not taken. The only Git call that stopped on 2.39 is the changed-lines count, which #1 fixes
  with `--ignore-missing`. The other `rev-list --missing=print` call (`gitWorkspaceObjects.ts`) lists
  trees on its command line, and a blobless clone always holds its trees, so 2.39 does not stop
  there. The image stays on upstream's `node:22-bookworm-slim`. Check: Pull from GitHub and the Git
  panel on a hosted Studio built from this branch after a container restart.
- **Pull skips links** (a client project patch): replaced by #1.

## Features

Listed here once they land on this branch, with the same columns.
