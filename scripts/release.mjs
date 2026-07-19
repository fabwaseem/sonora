#!/usr/bin/env node
/**
 * One-shot release for Sonora
 *
 * Private source (fabwaseem/sonora) → public binaries (fabwaseem/sonora-releases)
 *
 * What it does:
 *  1. Bumps version (optional) across package.json / tauri.conf.json / Cargo.toml / runtime/VERSION
 *  2. Builds *signed* Tauri NSIS + updater artifacts (.nsis.zip + .sig)
 *  3. Writes latest.json for the auto-updater endpoint
 *  4. Commits version bump, tags, pushes the private repo
 *  5. Creates a GitHub Release on the *public* releases repo and uploads artifacts
 *
 * Auth (first match wins):
 *  - RELEASES_GITHUB_TOKEN  (recommended — same secret name as Actions)
 *  - GH_TOKEN / GITHUB_TOKEN
 *  - gh auth login session
 *
 * Signing (required for auto-updates):
 *  - %USERPROFILE%\.tauri\sonora.key  (or TAURI_SIGNING_PRIVATE_KEY)
 *  - Public key already in tauri.conf.json → plugins.updater.pubkey
 *
 * Local tip: put RELEASES_GITHUB_TOKEN=… in a gitignored `.env` at the repo root.
 *
 * Usage:
 *   pnpm release
 *   pnpm release -- --bump patch
 *   pnpm release -- --bump minor --notes "Engine polish"
 *   pnpm release -- --version 0.3.4
 *   pnpm release -- --skip-build
 *   pnpm release -- --skip-git
 *   pnpm release -- --draft
 *   pnpm release -- --dry-run
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const SOURCE_REPO = process.env.SOURCE_REPO || "fabwaseem/sonora";
const RELEASES_REPO =
  process.env.RELEASES_REPO || "fabwaseem/sonora-releases";
const DEFAULT_KEY = path.join(os.homedir(), ".tauri", "sonora.key");

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1];
  }
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function log(msg) {
  console.log(`\n▶ ${msg}`);
}

function fail(msg, code = 1) {
  console.error(`\n✖ ${msg}`);
  process.exit(code);
}

function quoteWin(value) {
  if (value === "") return '""';
  if (!/[\s"&<>|^%]/.test(value)) return value;
  return `"${String(value).replace(/"/g, '""')}"`;
}

function loadDotEnv() {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
  console.log("Loaded .env");
}

/** Prefer release PAT, then generic GH tokens (gh CLI reads GH_TOKEN). */
function resolveGhToken() {
  return (
    process.env.RELEASES_GITHUB_TOKEN ||
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    ""
  );
}

function applyGhToken() {
  const token = resolveGhToken();
  if (!token) return false;
  process.env.GH_TOKEN = token;
  process.env.GITHUB_TOKEN = token;
  // Avoid accidental use of a weaker login when a PAT is present
  delete process.env.GH_ENTERPRISE_TOKEN;
  return true;
}

function spawnOk(cmd, args, opts = {}) {
  const stdio = opts.stdio ?? "inherit";
  const encoding = opts.encoding;
  const env = { ...process.env, ...(opts.env || {}) };
  const isCmdShim =
    process.platform === "win32" && ["pnpm", "npm", "npx"].includes(cmd);

  if (isCmdShim) {
    const line = [cmd, ...args.map(quoteWin)].join(" ");
    return spawnSync(line, {
      cwd: root,
      stdio,
      encoding,
      shell: true,
      env,
    });
  }

  return spawnSync(cmd, args, {
    cwd: root,
    stdio,
    encoding,
    shell: false,
    env,
  });
}

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const res = spawnOk(cmd, args, opts);
  if (res.status !== 0) {
    fail(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function runCapture(cmd, args) {
  const res = spawnOk(cmd, args, { stdio: "pipe", encoding: "utf8" });
  if (res.status !== 0) {
    fail(
      `Command failed (${res.status}): ${cmd} ${args.join(" ")}\n${res.stderr || res.stdout}`,
    );
  }
  return (res.stdout || "").trim();
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

function bumpSemver(version, kind) {
  const m = String(version).match(/^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/);
  if (!m) fail(`Invalid semver: ${version}`);
  let [, major, minor, patch] = m.map(Number);
  if (kind === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function setVersions(next) {
  const pkgPath = path.join(root, "package.json");
  const confPath = path.join(root, "src-tauri", "tauri.conf.json");
  const cargoPath = path.join(root, "src-tauri", "Cargo.toml");
  const runtimeVersionPath = path.join(root, "runtime", "VERSION");
  const pyprojectPath = path.join(root, "runtime", "backend", "pyproject.toml");

  const pkg = readJson(pkgPath);
  pkg.version = next;
  writeJson(pkgPath, pkg);

  const conf = readJson(confPath);
  conf.version = next;
  writeJson(confPath, conf);

  let cargo = fs.readFileSync(cargoPath, "utf8");
  cargo = cargo.replace(/^version\s*=\s*"[^"]+"/m, `version = "${next}"`);
  fs.writeFileSync(cargoPath, cargo);

  fs.writeFileSync(runtimeVersionPath, `${next}\n`);

  if (fs.existsSync(pyprojectPath)) {
    let pyproject = fs.readFileSync(pyprojectPath, "utf8");
    pyproject = pyproject.replace(/^version\s*=\s*"[^"]+"/m, `version = "${next}"`);
    fs.writeFileSync(pyprojectPath, pyproject);
  }

  console.log(`Version → ${next}`);
}

function ensureGh() {
  const res = spawnOk("gh", ["--version"], { stdio: "pipe", encoding: "utf8" });
  if (res.status !== 0) {
    fail(
      [
        "GitHub CLI (gh) is required for releases.",
        "Install: winget install --id GitHub.cli",
        "Then either:",
        "  - set RELEASES_GITHUB_TOKEN in .env, or",
        "  - run: gh auth login",
      ].join("\n"),
    );
  }
  console.log((res.stdout || "").split("\n")[0]);

  const who = spawnOk("gh", ["auth", "status"], {
    stdio: "pipe",
    encoding: "utf8",
  });
  // auth status prints to stderr; token-only setups still work for API calls
  if (who.status !== 0 && !resolveGhToken()) {
    fail(
      [
        "Not authenticated to GitHub.",
        "Add RELEASES_GITHUB_TOKEN to .env (Contents: write on sonora-releases),",
        "or run: gh auth login",
      ].join("\n"),
    );
  }

  // Prove the token can see the public releases repo
  const probe = spawnOk(
    "gh",
    ["api", `repos/${RELEASES_REPO}`, "--jq", ".full_name"],
    { stdio: "pipe", encoding: "utf8" },
  );
  if (probe.status !== 0) {
    fail(
      [
        `Cannot access ${RELEASES_REPO}.`,
        "Check RELEASES_GITHUB_TOKEN has Contents: write on that repo.",
        (probe.stderr || probe.stdout || "").trim(),
      ].join("\n"),
    );
  }
  console.log(`Releases target: ${(probe.stdout || "").trim()}`);
}

function ensureSigningEnv() {
  const existing =
    process.env.TAURI_SIGNING_PRIVATE_KEY ||
    process.env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  const keyPath = existing && fs.existsSync(existing) ? existing : DEFAULT_KEY;

  if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
    if (fs.existsSync(keyPath)) {
      process.env.TAURI_SIGNING_PRIVATE_KEY = keyPath;
      process.env.TAURI_SIGNING_PRIVATE_KEY_PATH = keyPath;
      console.log(`Using signing key: ${keyPath}`);
    } else {
      fail(
        [
          "Missing Tauri updater signing key.",
          `Expected: ${DEFAULT_KEY}`,
          "Or set TAURI_SIGNING_PRIVATE_KEY to the key path/contents.",
          "Generate once:",
          "  pnpm tauri signer generate -w %USERPROFILE%\\.tauri\\sonora.key",
          "Then put the printed public key into tauri.conf.json → plugins.updater.pubkey",
        ].join("\n"),
      );
    }
  } else {
    console.log("Using TAURI_SIGNING_PRIVATE_KEY from environment");
  }

  if (process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  }
}

function githubDownloadName(localName) {
  return localName.replace(/ /g, ".");
}

/**
 * Collect installer / updater artifacts for this version only.
 */
function findInstallers(version) {
  const bundleRoot = path.join(root, "src-tauri", "target", "release", "bundle");
  const dirs = ["nsis", "msi"];
  const token = `_${version}_`;
  const files = [];

  for (const dir of dirs) {
    const fullDir = path.join(bundleRoot, dir);
    if (!fs.existsSync(fullDir)) continue;
    for (const name of fs.readdirSync(fullDir)) {
      if (!name.includes(token)) continue;
      if (name.endsWith(".sig")) continue;
      const full = path.join(fullDir, name);
      if (!fs.statSync(full).isFile()) continue;
      const ok =
        name.endsWith("-setup.exe") ||
        name.endsWith(".exe") ||
        name.endsWith(".msi") ||
        name.endsWith(".nsis.zip");
      if (!ok) continue;
      const sig = `${full}.sig`;
      files.push({
        name,
        githubName: githubDownloadName(name),
        full,
        sig: fs.existsSync(sig) ? sig : null,
      });
    }
  }

  return { bundleRoot, files };
}

function writeLatestJson(version, notes, artifact) {
  if (!artifact.sig) {
    fail(
      `Missing signature for ${artifact.name}. Build with the signing key enabled.`,
    );
  }
  const signature = fs.readFileSync(artifact.sig, "utf8").trim();
  const asset = artifact.githubName;
  const url = `https://github.com/${RELEASES_REPO}/releases/download/v${version}/${asset}`;
  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature,
        url,
      },
    },
  };
  const outPath = path.join(root, "latest.json");
  writeJson(outPath, manifest);
  console.log(`Wrote ${outPath}`);
  console.log(`  updater url → ${url}`);
  return outPath;
}

function assertCleanEnough(skipGit) {
  if (skipGit) return;
  const status = runCapture("git", ["status", "--porcelain"]);
  if (!status) return;
  const noisy = status
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => {
      // version files / lockfiles we may touch are fine to warn about later
      const file = l.replace(/^[A-Z?]{1,2}\s+/, "").replace(/^.* -> /, "");
      return ![
        "package.json",
        "src-tauri/tauri.conf.json",
        "src-tauri/Cargo.toml",
        "src-tauri/Cargo.lock",
        "runtime/VERSION",
        "runtime/backend/pyproject.toml",
      ].includes(file);
    });
  if (noisy.length) {
    console.warn(
      "⚠ Working tree has unrelated changes — they will NOT be committed:\n" +
        noisy.map((l) => `  ${l}`).join("\n"),
    );
  }
}

function main() {
  loadDotEnv();
  applyGhToken();

  const dryRun = hasFlag("dry-run");
  const skipBuild = hasFlag("skip-build");
  const skipGit = hasFlag("skip-git");
  const draft = hasFlag("draft");
  const forceTag = hasFlag("force-tag");
  const bump = arg("bump");
  const explicitVersion = arg("version");
  const notes = arg("notes") || process.env.RELEASE_NOTES || null;

  log("Preflight");
  if (process.platform !== "win32") {
    console.warn("⚠ This release script targets Windows installers.");
  }
  ensureGh();
  assertCleanEnough(skipGit);

  log("Reading current version");
  const conf = readJson(path.join(root, "src-tauri", "tauri.conf.json"));
  let version = conf.version;
  if (explicitVersion) {
    version = explicitVersion;
    if (!dryRun) setVersions(version);
    else console.log(`[dry-run] would set version ${version}`);
  } else if (bump) {
    if (!["patch", "minor", "major"].includes(bump)) {
      fail(`--bump must be patch|minor|major (got ${bump})`);
    }
    version = bumpSemver(version, bump);
    if (!dryRun) setVersions(version);
    else console.log(`[dry-run] would bump to ${version}`);
  } else {
    console.log(`Using existing version ${version}`);
  }

  const releaseNotes = notes || `Sonora v${version}`;
  const tag = `v${version}`;

  if (!skipBuild) {
    log("Checking signing key");
    ensureSigningEnv();

    log("Building signed release (this can take a while)");
    if (dryRun) {
      console.log("[dry-run] pnpm tauri build");
    } else {
      run("pnpm", ["tauri", "build"], {
        env: {
          TAURI_SIGNING_PRIVATE_KEY:
            process.env.TAURI_SIGNING_PRIVATE_KEY || DEFAULT_KEY,
          TAURI_SIGNING_PRIVATE_KEY_PATH:
            process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || DEFAULT_KEY,
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
            process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
        },
      });
    }
  } else {
    log("Skipping build (--skip-build)");
  }

  log("Locating installers / updater artifacts");
  const { bundleRoot, files } = findInstallers(version);
  if (!files.length && !dryRun) {
    fail(
      [
        `No installers for v${version} under ${bundleRoot}.`,
        "Run a full build first (without --skip-build).",
      ].join("\n"),
    );
  }
  const updaterArtifact =
    files.find((f) => f.name.endsWith(".nsis.zip")) || files[0];
  if (files.length) {
    console.log(
      "Artifacts:\n" +
        files
          .map(
            (f) =>
              `  - ${f.name} → ${f.githubName}${f.sig ? " (+ .sig)" : " (NO .sig)"}`,
          )
          .join("\n"),
    );
  }

  log("Writing latest.json");
  let latestPath;
  if (dryRun) {
    console.log(
      `[dry-run] latest.json for ${updaterArtifact?.name || "(no artifact)"}`,
    );
    latestPath = path.join(root, "latest.json");
  } else {
    if (!updaterArtifact) fail("No updater artifact to put in latest.json");
    latestPath = writeLatestJson(version, releaseNotes, updaterArtifact);
  }

  if (!skipGit) {
    log(`Git commit + tag + push (${SOURCE_REPO})`);
    if (dryRun) {
      console.log(`[dry-run] commit version ${version}, tag ${tag}, push`);
    } else {
      run("git", [
        "add",
        "package.json",
        "src-tauri/tauri.conf.json",
        "src-tauri/Cargo.toml",
        "runtime/VERSION",
        "runtime/backend/pyproject.toml",
      ]);
      const staged = runCapture("git", ["diff", "--cached", "--name-only"]);
      if (staged) {
        run("git", ["commit", "-m", `chore: release ${tag}`]);
      } else {
        console.log("No version file changes to commit");
      }

      const localTag = spawnOk("git", ["rev-parse", tag], {
        stdio: "pipe",
        encoding: "utf8",
      });
      if (localTag.status === 0) {
        if (!forceTag) {
          fail(
            `Tag ${tag} already exists locally. Use --force-tag to recreate, or bump the version.`,
          );
        }
        spawnOk("git", ["tag", "-d", tag], { stdio: "pipe" });
      }

      run("git", ["tag", "-a", tag, "-m", releaseNotes]);
      run("git", ["push", "origin", "HEAD"]);
      if (forceTag) {
        run("git", ["push", "origin", tag, "--force"]);
      } else {
        run("git", ["push", "origin", tag]);
      }
    }
  } else {
    log("Skipping git (--skip-git)");
  }

  log(`Creating GitHub Release on ${RELEASES_REPO}`);
  const uploadArgs = [
    "release",
    "create",
    tag,
    "--repo",
    RELEASES_REPO,
    "--title",
    `Sonora ${tag}`,
    "--notes",
    releaseNotes,
    // Tag only exists on the private repo — create an annotated release without requiring the tag on the public repo
    "--target",
    "main",
  ];
  if (draft) uploadArgs.push("--draft");

  if (dryRun) {
    console.log(`[dry-run] gh ${uploadArgs.join(" ")}`);
    for (const f of files) {
      console.log(`[dry-run] upload ${f.full}`);
      if (f.sig) console.log(`[dry-run] upload ${f.sig}`);
    }
    console.log(`[dry-run] upload ${latestPath}`);
  } else {
    const existing = spawnOk(
      "gh",
      ["release", "view", tag, "--repo", RELEASES_REPO],
      { stdio: "pipe", encoding: "utf8" },
    );
    if (existing.status === 0) {
      console.log(`Release ${tag} exists on ${RELEASES_REPO} — recreating…`);
      run("gh", [
        "release",
        "delete",
        tag,
        "--repo",
        RELEASES_REPO,
        "--yes",
        "--cleanup-tag",
      ]);
    }

    // On Windows, path#name can break under cmd; stage renamed copies
    const staging = path.join(root, ".release-staging");
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    const stagedUploads = [];
    for (const f of files) {
      const staged = path.join(staging, f.githubName);
      fs.copyFileSync(f.full, staged);
      stagedUploads.push(staged);
      if (f.sig) {
        const stagedSig = path.join(staging, `${f.githubName}.sig`);
        fs.copyFileSync(f.sig, stagedSig);
        stagedUploads.push(stagedSig);
      }
    }
    const stagedLatest = path.join(staging, "latest.json");
    fs.copyFileSync(latestPath, stagedLatest);
    stagedUploads.push(stagedLatest);

    run("gh", [...uploadArgs, ...stagedUploads]);
    fs.rmSync(staging, { recursive: true, force: true });

    const primary =
      files.find((f) => f.name.endsWith("-setup.exe")) ||
      files.find((f) => f.name.endsWith(".msi")) ||
      files[0];
    if (primary && !draft) {
      const checkUrl = `https://github.com/${RELEASES_REPO}/releases/download/${tag}/${primary.githubName}`;
      console.log(`Verifying ${checkUrl}`);
      const verify = spawnOk(
        "curl.exe",
        ["-s", "-o", "NUL", "-w", "%{http_code}", "-L", checkUrl],
        { stdio: "pipe", encoding: "utf8" },
      );
      const code = (verify.stdout || "").trim();
      if (code !== "200") {
        fail(`Upload mismatch: ${checkUrl} returned HTTP ${code}.`);
      }
      console.log(`✓ Installer URL OK (HTTP ${code})`);
    }

    if (!draft) {
      const manifestUrl = `https://github.com/${RELEASES_REPO}/releases/latest/download/latest.json`;
      console.log(`Verifying ${manifestUrl}`);
      const verifyManifest = spawnOk(
        "curl.exe",
        ["-s", "-o", "NUL", "-w", "%{http_code}", "-L", manifestUrl],
        { stdio: "pipe", encoding: "utf8" },
      );
      const mCode = (verifyManifest.stdout || "").trim();
      if (mCode !== "200") {
        fail(`Updater manifest mismatch: ${manifestUrl} returned HTTP ${mCode}.`);
      }
      console.log(`✓ latest.json OK (HTTP ${mCode})`);
    }
  }

  console.log(`
✔ Release ${tag} ${draft ? "(draft) " : ""}ready

Source:   https://github.com/${SOURCE_REPO}
Binaries: https://github.com/${RELEASES_REPO}/releases/tag/${tag}
Updater:  https://github.com/${RELEASES_REPO}/releases/latest/download/latest.json

Next:
  ${draft ? "1. Open the draft on GitHub → Publish release" : "1. Install an older build"}
  2. Launch Sonora — update banner appears ~1.5s after start
  3. Or Model manager → Check for updates
`);
}

main();
