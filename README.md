# Glossary (LearnHarness plugin)

Personal glossary: define terms from lessons with their context; browse, search,
export, and see which terms are active in a chat.

- Plugin id: `glossary` — API v1, `minAppVersion` 0.7.0.
- Layout: source in `src/`, build output (the installed layout) in `dist/`:
  `manifest.json`, `main.js` (browser ESM), `backend.cjs` (Node CJS), `styles.css`.
- The LearnHarness plugin API is vendored as **type-only** declarations in
  `vendor/plugin-api-types/`, mapped to `learnharness-plugin-api` in
  `tsconfig.json` (`paths`). Never import it at runtime; the SDK's peer
  dependencies are not installed, so type checking runs with `skipLibCheck`.
- No hot reload in the app: after code changes, rebuild (`npm run build`) and
  restart LearnHarness. Build output `dist/` is what gets installed as
  `<pluginsDir>/glossary/dist/`.
- Install from an outside workspace: `npm run install:local -- "<pluginsDir>"`
  (stages `dist/` atomically, preserves the sibling `data/`). Enable in
  Settings → Community plugins.
- **Restart after enabling a fresh install.** Backend activation is once per
  server, so a plugin enabled while the app is already running has no backend
  yet — tab calls then fail with "Invalid plugin operation id or handler"
  until the next app restart. Frontend code changes also need a window refresh.
- First Activity scan downloads the embedding model (~150 MB, multilingual
  MiniLM, ONNX quantized) into the plugin's data dir; runs fully offline after.
  Rare stalled HuggingFace fetches can be recovered by re-running the scan.

## Commands

```sh
npm install
npm run build      # esbuild: src/main.ts -> dist/main.js, src/backend.ts -> dist/backend.cjs, copies manifest + styles
npm run typecheck  # tsc --noEmit
```

## CI & releases

- **CI** (`.github/workflows/ci.yml`): typecheck + build on every push/PR; the
  backend smoke runs on pushes to `main`, with the ~150 MB embedding model
  cached between runs (cache key follows the lockfile).
- **Releases** (`.github/workflows/release.yml`): [changesets](https://github.com/changesets/changesets).
  PRs that change user-facing behavior carry a changeset file (`.changeset/*.md`)
  declaring the bump level. On merge to `main`, the changesets bot opens a
  **Version Packages** PR; merging it bumps `package.json`, writes
  `CHANGELOG.md`, and the release workflow builds `dist/`, syncs
  `manifest.json`'s version from `package.json`, zips `glossary/`, and
  publishes GitHub Release `v<version>` with the zip attached.
- **CI/infra-only PRs carry no changeset** — no changeset means no version
  bump and no release; end users don't see CI churn. Without a changeset the
  release workflow no-ops (`release.mjs` skips if the current version's
  release already exists).
- Local cut of the current checkout: `npm run release`
  (`RELEASE_DRY_RUN=1` stages the zip without tagging or publishing).

## Storage (backend)

Under `ctx.dataDirectory`: `terms.json` (versioned term list), `cache/<chatId>.json`
(message embedding cache), `settings.json`, and `exports/` for generated exports.
All writes are atomic (tmp file + rename).
