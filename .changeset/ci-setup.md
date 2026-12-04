---
"learnharness-glossary": patch
---

CI and changesets release automation: typecheck+build on every push/PR, backend smoke on main with a cached embedding model, and installable `glossary-<version>.zip` assets on GitHub Releases. `dist/manifest.json`'s version is now synced from `package.json` at build time (single source of truth).
