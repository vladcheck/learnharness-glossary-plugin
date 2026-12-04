#!/usr/bin/env node
// Cut a release: build dist (version-synced), stage glossary/dist + README,
// Zip, and create a GitHub Release v<package-version> with the zip attached.
// Gh tags the default-branch HEAD. Env: RELEASE_DRY_RUN=1 stages the zip and
// Skips tag + release creation (safe locally and in CI rehearsals).
import fs from "node:fs";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url)),
  dryRun = process.env.RELEASE_DRY_RUN === "1",
  run = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: "inherit", ...opts }),
  { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
  tag = `v${version}`,
  existing = spawnSync(
    "gh",
    [
      "release",
      "view",
      tag,
      "--repo",
      process.env.GITHUB_REPOSITORY ?? "vladcheck/learnharness-glossary-plugin",
    ],
    { encoding: "utf8" },
  );
if (existing.status === 0) {
  console.log(`Release ${tag} already exists; nothing to do.`);
  process.exit(0);
}

run("pnpm run build");

const staging = path.join(root, "out");
fs.rmSync(staging, { force: true, recursive: true });
fs.mkdirSync(path.join(staging, "glossary", "dist"), { recursive: true });
fs.cpSync(path.join(root, "dist"), path.join(staging, "glossary", "dist"), { recursive: true });
fs.copyFileSync(path.join(root, "README.md"), path.join(staging, "glossary", "README.md"));

const zip = path.join(staging, `glossary-${version}.zip`);
run(`zip -rq ${JSON.stringify(`glossary-${version}.zip`)} glossary`, { cwd: staging });
console.log(`Staged ${zip} (${fs.statSync(zip).size} bytes)`);

if (dryRun) {
  console.log("DRY RUN: skipping tag + release creation.");
  process.exit(0);
}

run(
  `gh release create ${JSON.stringify(tag)} --title ${JSON.stringify(tag)} --generate-notes ${JSON.stringify(`glossary-${version}.zip`)}`,
  { cwd: staging },
);
console.log(`Released ${tag}`);
