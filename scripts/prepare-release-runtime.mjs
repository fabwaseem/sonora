/**
 * Prepare `runtime-protected/` for the Tauri release bundle, then build the UI.
 *
 * Wired as `beforeBuildCommand` so every `pnpm desktop:build` / `pnpm release`
 * ships Nuitka-compiled backend modules instead of readable `.py` sources.
 *
 * Escape hatch: `SONORA_SKIP_PROTECT=1` copies sources without compiling
 * (no Visual Studio Build Tools / faster local smoke builds).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: process.env,
    ...opts,
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

const skip = ["1", "true", "yes"].includes(
  String(process.env.SONORA_SKIP_PROTECT || "").toLowerCase()
);

const protectArgs = ["scripts/protect_backend.py"];
if (skip) protectArgs.push("--skip-compile");

// Prefer `py -3.12` on Windows when available (matches desktop CPython), else `python`.
const pyCandidates =
  process.platform === "win32"
    ? [
        ["py", ["-3.12", ...protectArgs]],
        ["py", ["-3", ...protectArgs]],
        ["python", protectArgs],
      ]
    : [["python3", protectArgs], ["python", protectArgs]];

let didProtect = false;
for (const [cmd, args] of pyCandidates) {
  const probe = spawnSync(cmd, ["--version"], {
    cwd: root,
    shell: process.platform === "win32",
    encoding: "utf8",
  });
  if (probe.status !== 0) continue;
  console.log(`\n▶ Protecting backend with ${cmd} ${args.filter((a) => a.startsWith("-") || a.endsWith(".py")).join(" ")}…`);
  run(cmd, args);
  didProtect = true;
  break;
}

if (!didProtect) {
  console.error("✖ No Python found to run scripts/protect_backend.py");
  process.exit(1);
}

console.log("\n▶ Building frontend…");
run("pnpm", ["build"]);
