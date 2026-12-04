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

## Commands

```sh
npm install
npm run build      # esbuild: src/main.ts -> dist/main.js, src/backend.ts -> dist/backend.cjs, copies manifest + styles
npm run typecheck  # tsc --noEmit
```

## Storage (backend)

Under `ctx.dataDirectory`: `terms.json` (versioned term list), `cache/<chatId>.json`
(message embedding cache), `settings.json`, and `exports/` for generated exports.
All writes are atomic (tmp file + rename).
