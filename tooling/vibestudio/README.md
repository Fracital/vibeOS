# Standalone Windows Studio runtime bundle

Builds the standalone browser bundle served at `https://roblox.in.net/vibestudio-runtime/` for `/studiowin`.

## Build command

Run from the repository root (no npm):

```bash
node tooling/vibestudio/build-runtime.mjs
```

## Outputs

Writes directly to `dist/vibestudio-runtime/`:

- `dist/vibestudio-runtime/vibestudio-runtime.js`
- `dist/vibestudio-runtime/vibestudio-runtime.css`

The bundle sets `window.__RBX_STUDIO_RUNTIME__.buildId` and `#studio-stage[data-build-id]` to `VIBESTUDIO_BUILD_ID` defined in `tooling/vibestudio/entry.ts`.
