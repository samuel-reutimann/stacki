# Webroids customizations

The branch `webroids/studio` in the Webroids fork is upstream Stacki plus the changes below. Every
client Studio that Webroids hosts is built from this branch, so a fix lands once for all clients
instead of once per project. Code that has no upstream equivalent is marked with the comment
«Webroids customization».

- **Base:** upstream release 1.4.34 (`65d8750e2`), merged 2026-12-22. Upstream carries #1, #2, #5, #6, #7 and #8 since
  1.4.33; what is left to keep is #3, #4, #9, #10, #11, #12, #13, #14, #15 and #16.
- **Updating:** merge the next upstream release into `webroids/studio`, run the full gate
  (`env -u ELECTRON_RUN_AS_NODE npm test`), then drop every entry below whose upstream status turned
  «merged» (its commit then conflicts or becomes empty).
- **Goal:** clients edit, Webroids reviews. Clients never see Git, our code pushes never block them,
  and Webroids decides what goes live.

## Patch set

| # | What | Why | How to check | Upstream |
| --- | --- | --- | --- | --- |
| 3 | `&` in string props is not re-escaped (`source.ts`, `escapeAttribute`) | Studio reads attributes back raw, so `Fish & Chips` became `&amp;`, then `&amp;amp;` on every save | `source` suite: «a string prop with & survives saving what was read back, again and again» | Not proposed yet |
| 4 | Hosted workspace named after `SITE_NAME` (`projectServer.ts`, `projectDisplayName`) | Every hosted Studio showed «Example site» | `projectDisplayName` suite; `/studio/api/project` returns the site's name | Webroids only (relies on the Lumos `src/consts.ts` convention) |
| 9 | Plain wording when the site changed under an open editor (`git.studio.sharedBranchChanged`, `…Save`, 18 locales) | Clients saw «Der gemeinsame Branch hat sich geändert», Git language they do not know | `catalogParity` suite; hosted: edit while a push is followed, the message speaks of the site | Not proposed yet |
| 10 | A push to a work branch runs the static checks and the affected suites, not the full gate (`scripts/policy/pushChecks.mts`, `scripts/gate/affectedSuites.ts`) | The full gate takes 15 to 20 minutes and ran on every push and again before the merge | `pushChecks` and `affectedSuites` suites; `agent check <pr>` still runs the full gate before a merge | Webroids only (upstream has no full gate before a merge) |
| 11 | Vendored package tarballs (`vendor/*.tgz`) go into the image with the site's manifests (`studio/scripts/siteCache.ts`) | A site can depend on a private package it carries itself (webroids.com: Pünktli). The image cannot fetch it from GitHub, so its `npm ci` failed | `siteCache` suite; the container build of a site with `file:vendor/…tgz` succeeds | Not proposed yet |
| 12 | The bare Studio host opens the editor (`studio/src/cloudflare/worker.ts`) | Someone who typed only `studio.<domain>` got the site preview instead of the editor | `githubWebhook` suite: «the bare Studio host opens the editor»; hosted: open the Studio host without a path | Not proposed yet |
| 13 | Following GitHub works before anyone opened the Git panel (`gitWorkspace.ts` `initialize`, `featureRoutes.ts` `followFor`, `publish.ts` `submitReview`) | Without a Git workspace only the older file sync ran. It refuses a push outside `src/` (a readme, package.json), so sending for review failed until a container restart; and the first workspace took GitHub's current head as already known | `gitWorkspaceFollow` suite: «a draft without a Git workspace …»; `publishReview` suite: «a review follows GitHub before …»; hosted: on a fresh Studio push a readme change, then send a text for review | Not in 1.4.33: upstream's `followFor` still returns «current» without a Git workspace, and its review still asks the older file sync first. Belongs to [flowtricks/stacki#158](https://github.com/flowtricks/stacki/issues/158) |
| 14 | Asset allowance 900 files and 500 MB instead of 200 and 100 MB (`assetStorage.ts` `ASSET_ALLOWANCE`, `assets.error.allowance` in 18 locales) | The allowance counts every picture the site has committed, not only uploads. webroids.com (232 files, 146 MB) and C-Pictures (314 files) could not take one upload, not even from an admin | `budget` suite: «a site with many committed pictures still takes an upload»; hosted: upload a picture in the Assets panel | Not proposed yet |
| 15 | «Send for review» always goes to GitHub and never opens the publish settings (`PublishControl.tsx`) | A site without `.stacki/publish.json`, or with two linked hosts, showed a client the publish settings instead of sending the change | `publishControl` suite: «Send for review never opens the publish settings …»; hosted: as Content on a site without `publish.json`, press «Send for review» | Not proposed yet |
| 16 | Text being typed on the canvas survives somebody else's save (`frameTextCarry.ts`, `frameTextSession.ts` `renew`, `frameTextNative.ts` `hold`/`resume`, `useCanvasText.ts`, `canvasTextOverlay.ts`) | A client typed in a paragraph while an admin saved a property on the same page: the typed words vanished with no message. Now they go on under the new version; words whose text was changed or removed meanwhile, or can no longer be told from another text with the same words, are refused with a «Copy my text» button (`preview.text.copyTyped` in 18 locales) | `canvasTextOtherSave` suite; hosted: two editors on one page, one types without clicking away, the other saves a property | Not proposed yet |

### Not needed any more

Merged upstream in 1.4.33; the upstream version is used unchanged:

| # | What | Upstream |
| --- | --- | --- |
| 1 | Pull a repository with links; count changed lines on Git 2.39 | [#156](https://github.com/flowtricks/stacki/pull/156) |
| 2 | Role code check resolves Astro from the site first | [#161](https://github.com/flowtricks/stacki/pull/161) |
| 5 | Follow GitHub before publishing or sending for review | [#166](https://github.com/flowtricks/stacki/pull/166) (holds [#162](https://github.com/flowtricks/stacki/pull/162)) |
| 6 | «Get from GitHub» in the sync notice; upstream shows it to `publish:review` roles too | [#164](https://github.com/flowtricks/stacki/pull/164) |
| 7 | GitHub push webhook; upstream's `githubFollowLoop.ts` never drops a push that arrives during a follow | [#166](https://github.com/flowtricks/stacki/pull/166) |
| 8 | Role permission `publish:review` | [#163](https://github.com/flowtricks/stacki/pull/163) |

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

## Setup of features that are upstream now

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

Only one follow runs at a time. Pushes that arrive meanwhile make the running one follow again, so none is lost. A
sleeping container is woken so its stored copy is current for the next editor.
