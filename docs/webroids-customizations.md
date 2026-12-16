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
| 2 | Role code check resolves Astro from the site first (`codeRuntimeCompiler.ts`) | The hosted image installs Studio with `--omit=dev`; every change by a role without code permission failed with «Cannot find module 'astro/package.json'» | `roleCodeAstroResolution` suite; on a hosted Studio, change a picture as a restricted role | PR [flowtricks/stacki#161](https://github.com/flowtricks/stacki/pull/161) |
| 3 | `&` in string props is not re-escaped (`source.ts`, `escapeAttribute`) | Studio reads attributes back raw, so `Fish & Chips` became `&amp;`, then `&amp;amp;` on every save | `source` suite: «a string prop with & survives saving what was read back, again and again» | Not proposed yet |
| 4 | Hosted workspace named after `SITE_NAME` (`projectServer.ts`, `projectDisplayName`) | Every hosted Studio showed «Example site» | `projectDisplayName` suite; `/studio/api/project` returns the site's name | Webroids only (relies on the Lumos `src/consts.ts` convention) |
| 11 | Vendored package tarballs (`vendor/*.tgz`) go into the image with the site's manifests (`studio/scripts/siteCache.ts`) | A site can depend on a private package it carries itself (webroids.com: Pünktli). The image cannot fetch it from GitHub, so its `npm ci` failed | `siteCache` suite; the container build of a site with `file:vendor/…tgz` succeeds | Not proposed yet |
| 12 | The bare Studio host opens the editor (`studio/src/cloudflare/worker.ts`) | Someone who typed only `studio.<domain>` got the site preview instead of the editor | `githubWebhook` suite: «the bare Studio host opens the editor»; hosted: open the Studio host without a path | Not proposed yet |
| 13 | Following GitHub works before anyone opened the Git panel (`gitWorkspace.ts` `initialize`, `featureRoutes.ts` `followFor`, `publish.ts` `submitReview`) | Without a Git workspace only the older file sync ran. It refuses a push outside `src/` (a readme, package.json), so sending for review failed until a container restart; and the first workspace took GitHub's current head as already known | `gitWorkspaceFollow` suite: «a draft without a Git workspace …»; `publishReview` suite: «a review follows GitHub before …»; hosted: on a fresh Studio push a readme change, then send a text for review | Belongs to [flowtricks/stacki#158](https://github.com/flowtricks/stacki/issues/158) |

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

| # | What | Why | How to check | Upstream |
| --- | --- | --- | --- | --- |
| 5 | Follow GitHub before publishing or sending for review (`gitWorkspaceActions.ts` `followGitHub`, `publish.ts` `followBeforePublish`) | A code push to `main` made every later publish fail with «GitHub changed», and only an admin pull fixed it. Now Studio takes the new commits in first when they touch no file with unsaved changes. When they do, nothing is discarded: a direct publish becomes a review request (a pull request), so Webroids is told and merges by hand | `gitWorkspaceFollow` suite; hosted: push a code change to `main`, then change a text and publish without pulling | PR [flowtricks/stacki#162](https://github.com/flowtricks/stacki/pull/162), issue [flowtricks/stacki#158](https://github.com/flowtricks/stacki/issues/158) |
| 6 | «Get from GitHub» button in the sync notice for publishing roles (`SyncNotice.tsx`, `/studio/api/sync` `{ follow: true }`) | Lets a publisher take a push in without the Git panel. Overlaps are listed by file, never merged | Hosted: push to `main`, wait for the notice, press the button | PR [flowtricks/stacki#164](https://github.com/flowtricks/stacki/pull/164), part of [flowtricks/stacki#158](https://github.com/flowtricks/stacki/issues/158) |
| 7 | GitHub push webhook (`/studio/webhook/github`, `cloudflare/gitWorkspaceRoutes.ts` `githubWebhookRoute`, `worker.ts` `githubPushRoute`, container `/studio/api/github-push`) | A push to the published branch is taken in at once, also while nobody has Studio open, so the next editor starts on the current code | `githubWebhook` suite; hosted: GitHub → Settings → Webhooks → Recent deliveries shows 202, and the Worker log shows «Studio followed GitHub» | PR [flowtricks/stacki#166](https://github.com/flowtricks/stacki/pull/166), issue [flowtricks/stacki#160](https://github.com/flowtricks/stacki/issues/160) |

| 8 | Role permission `publish:review` (`shared/properties/projectRoles.ts` `publishAction`, `publishRoutes.ts`, `PublishControl.tsx`) | A client role sends its changes for review: Studio opens a pull request and Webroids decides what goes live. Roles with `publish` keep publishing directly | `publishRoles` and `publishReview` suites, renderer `publishControl`; hosted: as the content role, change a text, press «Zur Prüfung senden», a pull request appears | PR [flowtricks/stacki#163](https://github.com/flowtricks/stacki/pull/163), issue [flowtricks/stacki#159](https://github.com/flowtricks/stacki/issues/159) |
| 9 | Plain wording when the site changed under an open editor (`git.studio.sharedBranchChanged`, `…Save`, 18 locales) | Clients saw «Der gemeinsame Branch hat sich geändert», Git language they do not know | `catalogParity` suite; hosted: edit while a push is followed, the message speaks of the site | Not proposed yet |
| 10 | A push to a work branch runs the static checks and the affected suites, not the full gate (`scripts/policy/pushChecks.mts`, `scripts/gate/affectedSuites.ts`) | The full gate takes 15 to 20 minutes and ran on every push and again before the merge | `pushChecks` and `affectedSuites` suites; `agent check <pr>` still runs the full gate before a merge | Webroids only (upstream has no full gate before a merge) |

### Setting up `publish:review` (#8)

1. In `.stacki/roles.json`, give the client role `publish:review` instead of `publish`.
2. The project's GitHub App needs **Pull requests: Read and write** besides Contents. GitHub asks the
   installation owner to accept the new permission before it applies.
3. Check: as that role, change a text and press «Zur Prüfung senden». A pull request opens on a
   `stacki/review-…` branch; the live site does not change until it is merged.

### Setting up the webhook (#7)

1. Make a secret and store it only in the Worker:
   `openssl rand -hex 32 | npx wrangler secret put GITHUB_WEBHOOK_SECRET` (in `studio/cloudflare`).
   Without the secret the route answers 404.
2. In the GitHub repository: Settings → Webhooks → Add webhook. Payload URL
   `https://<studio host>/studio/webhook/github`, content type `application/json`, the same secret,
   «Just the push event».
3. If Cloudflare Access guards the Studio host, add a bypass application for the path
   `/studio/webhook/github` only. The delivery carries no Access cookie; its HMAC signature is its proof.
4. Check: the ping delivery answers 204. A push to another branch answers 202 «Ignored push» and wakes
   nothing.

Only one follow runs at a time. Pushes that arrive meanwhile make it run once more, never more. A
sleeping container is woken so its stored copy is current for the next editor.
