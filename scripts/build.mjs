import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url)),
  output = path.join(root, "dist");

// Build cleanup removes only the generated dist/; never touch sibling data/ or
// A symlinked dist root (plugin-authoring guide, package-and-installation).
try {
  if (fs.lstatSync(output).isSymbolicLink()) {
    throw new Error("Refusing to build into a symlinked dist directory.");
  }
  try {
    fs.lstatSync(path.join(output, "data"));
    throw new Error("Refusing to build over misplaced dist/data; preserve it outside dist first.");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
} catch (error) {
  if (error.code !== "ENOENT") {
    throw error;
  }
}
fs.rmSync(output, { force: true, recursive: true });
fs.mkdirSync(output, { recursive: true });

const common = {
    absWorkingDir: root,
    bundle: true,
    logLevel: "warning",
    metafile: true,
    minify: false,
    sourcemap: false,
    target: "es2022",
  },
  frontend = await build({
    ...common,
    entryPoints: ["src/main.ts"],
    format: "esm",
    outfile: path.join(output, "main.js"),
    platform: "browser",
  }),
  backend = await build({
    ...common,
    entryPoints: ["src/backend.ts"],
    format: "cjs",
    outfile: path.join(output, "backend.cjs"),
    platform: "node",
  });

for (const result of [frontend, backend]) {
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.startsWith("src/")) {
      throw new Error(`Unexpected runtime input: ${input}`);
    }
  }
}

// Manifest version follows package.json — changesets bumps the package, the
// Build syncs the plugin manifest so there is one source of truth.
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")),
  { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
manifest.version = version;
fs.writeFileSync(path.join(output, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
fs.copyFileSync(path.join(root, "src/styles.css"), path.join(output, "styles.css"));

console.log(`Built glossary plugin into ${output}`);
