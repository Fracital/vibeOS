# Deploying vibeOS

https://vibeos.fracit.al is the `vibeos` Cloudflare Worker: static assets only,
no script, with the custom domain attached in the Cloudflare dashboard. It
serves the full build (`dist/`, docs/BUILD_VARIANTS.md).

```bash
npm run deploy
```

`tooling/deploy.mjs` does the whole deploy and stops at the first failed step:

1. It refuses uncommitted changes to tracked files, so what goes live is
   exactly a commit (`--allow-dirty` overrides this). The deploy message names
   the branch and commit.
2. `npm run build`, with estrogen protection and the leak gate
   (`--skip-build` reuses an existing `dist/`).
3. It copies `dist/` to a temporary folder without `_redirects` and checks the
   copy: the same file count as `dist/` minus that file, `index.html` and
   `_headers` present, every file under 25 MiB, fewer than 20,000 files.
4. `wrangler deploy` (npx, pinned to `wrangler@4.167.0`, not a dependency) with
   `tooling/wrangler.deploy.jsonc` pointed at the copy.
5. It checks the live site: the page, a deep link, the COOP and COEP headers,
   and `/native/session/manifest.json`.

`npm run deploy:dry` runs steps 1 to 4 with `wrangler deploy --dry-run`, which
uploads nothing.

Wrangler uses the login on the machine (`npx wrangler@4.167.0 login`) or
`CLOUDFLARE_API_TOKEN`. The account is set in the config.

## Differences from Cloudflare Pages

- Workers rejects the catch-all `/* /index.html 200` rule in
  `public/_redirects` ("Infinite loop detected"), so the deploy copy leaves the
  file out and `not_found_handling = "single-page-application"` serves
  `index.html` for deep links instead.
- Workers redirects `.../index.html` to `.../` (307). The native session frame
  (`/native/session/index.html?wm=1`) boots through that redirect:
  `tooling/smoke-vibeos-native.mjs` passed 19 of 19 against the live site on
  2026-11-23.
- `_headers` (COOP `same-origin`, COEP `credentialless`) works as on Pages.

## Caching

`public/_headers` sets how long a browser keeps each file:

- `/_astro/*`: `public, max-age=31536000, immutable`. The protection step names
  every file there after the SHA-256 of its final served bytes, not Vite's pre-protection hash.
- `/native/v/<16 hex>/*`: the same. `npm run build` runs
  `tooling/version-native.mjs` before the final protected-output check, which refreshes the native manifest and
  hashes the protected bytes of
  `dist/native/session/`, links every file into `dist/native/v/<hash>/` and
  writes `/native/session.json` (`{"base": "/native/v/<hash>/"}`).
  `src/dom/nativeSession.ts` reads that file (`no-cache`) and loads the
  session frame from the folder it names. The session's loaders fetch
  relative to the frame, so a loader and its `.wasm` always come from the
  same build. The leak gate accepts a script there only when it is
  byte-identical to its listed `native/session/` original.
- `/immutable-manifest.json`: revalidated. Before uploading, deploy compares
  its new immutable URL digests with the previous release manifest; a reused
  URL with different bytes fails the deploy.
- Everything else under `/native/`: `no-cache`, revalidated on every load.
  `/native/session/` stays for the tooling that checks it
  (`tooling/deploy.mjs`, the smoke tests) and for tabs of an earlier deploy:
  a tab whose folder is gone after a deploy starts its next session from
  `/native/session/`. A session already running in such a tab fails to start
  a program it has not loaded yet, until the tab is reloaded.

`src/dom/nativeHost.ts` and `src/dom/nativeApplications.ts` fetch
`programs.json`, `rootfs.json` and `rootfs.data` before the lookup answers,
so they still read those from `/native/session/` and revalidate them.

Measured 2026-11-25, headless Chromium 1255 and Firefox 153, 3 repeat visits
each, interleaved: the live site (fixed folder) revalidated 50 to 73 files in
Chromium and 106 to 136 in Firefox before the native shell was up; this build
(served by `check-production.mjs --serve` on devbox) revalidated 49 and 44
to 50, and loaded 81 to 84 session files from `/native/v/` with no request
to the server. On the live site with `/native/session/*` stored as immutable
(rewritten on the first visit), Firefox brought the native shell up 1.4 to
5.4 s sooner than with the fixed folder.

## Rolling back

```bash
npx -y wrangler@4.167.0 deployments list --name vibeos
```

```bash
npx -y wrangler@4.167.0 rollback --name vibeos
```

## The Git build

The Worker also has a Cloudflare Git build ("Workers Builds: vibeos") that runs
on every push to master. It has failed on every commit since at least
`82b9988`; its log is not readable with the wrangler login. A build on
Cloudflare's side cannot make the full build anyway: the native runtimes in
`public/native/` are staged from local wasm builds that are not in git. Deploy
with `npm run deploy` from a machine that has them, and turn the Git build off
in the dashboard (Workers, vibeos, Settings, Builds) so its failures stop
showing on commits.
