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
