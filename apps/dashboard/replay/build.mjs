// Builds the static replay page into site/replay/ (esbuild for the bundle, Tailwind CLI for the CSS).
// replay.json is produced separately by scripts/record_judge_replay.py and is copied through unchanged.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../../../site/replay");
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(here, "main.tsx")],
  bundle: true,
  minify: true,
  format: "iife",
  jsx: "automatic",
  target: "es2020",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: path.join(out, "replay.js"),
});

const tailwindBin = path.resolve(here, "../node_modules/tailwindcss/lib/cli.js");
execFileSync(process.execPath, [tailwindBin, "-c", path.join(here, "tailwind.config.cjs"), "-i", path.resolve(here, "../src/app/globals.css"), "-o", path.join(out, "replay.css"), "--minify"], { stdio: "inherit" });

fs.writeFileSync(
  path.join(out, "index.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Parachute: recorded Judge Mode run</title>
<link rel="icon" href="../logo.svg" />
<link rel="stylesheet" href="./replay.css" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap" />
<style>:root{--font-geist-sans:"Geist";--font-geist-mono:"Geist Mono";--font-display:"Bricolage Grotesque"}</style>
</head>
<body class="min-h-screen bg-[var(--sky-bg)] text-[var(--sky-ink)] antialiased">
<main id="root">Loading the recorded run...</main>
<script src="./replay.js"></script>
</body>
</html>
`
);
console.log("replay page written to", out);
