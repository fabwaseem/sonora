# Releasing Sonora

Sonora keeps **source private** (`fabwaseem/sonora`) and publishes
signed installers + updater manifests to **public** `fabwaseem/sonora-releases`.

```
sonora  (private)  →  pnpm release  (signed build + latest.json)
        │
        └── uploads to →  sonora-releases  (public)
                              └── latest.json  ← app auto-update endpoint
```

App updates are handled by **Tauri updater** only (no Python/backend self-update).

## Backend protection

Release installers must not ship readable `runtime/backend/**/*.py`. The
build runs `scripts/protect_backend.py` (Nuitka) via
`beforeBuildCommand`. Details: [BACKEND_PROTECTION.md](BACKEND_PROTECTION.md).

Requires Visual Studio Build Tools on the machine that runs `pnpm release`.
For a local unsigned smoke build only:

```bash
$env:SONORA_SKIP_PROTECT=1
pnpm desktop:build
```

## Auto-update

| Piece | Value |
|-------|--------|
| Endpoint | `https://github.com/fabwaseem/sonora-releases/releases/latest/download/latest.json` |
| Signing key | `%USERPROFILE%\.tauri\sonora.key` |
| Public key | `tauri.conf.json` → `plugins.updater.pubkey` |
| Launch UX | Banner ~1.5s after start |
| Manual UX | Model manager → Check for updates |

### One-time signing setup

Already done on this machine. If you need a new key:

```bash
pnpm tauri signer generate -w %USERPROFILE%\.tauri\sonora.key
```

Paste the printed **public** key into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.  
**Never commit or lose the private key** — without it you cannot ship updates for existing installs.

## Recommended: one-shot local release

### Auth

`.env` (gitignored):

```env
RELEASES_GITHUB_TOKEN=ghp_…   # Contents: write on sonora-releases
```

### Cut a release

```bash
pnpm release -- --bump patch --notes "What changed"
```

This will:

1. Bump versions in `package.json` / `tauri.conf.json` / `Cargo.toml` / `runtime/VERSION`
2. Build a **signed** NSIS installer + `.nsis.zip` updater package
3. Write `latest.json` (signature + download URL)
4. Commit + tag on **sonora**, push
5. Create the GitHub Release on **sonora-releases** and upload:
   - setup `.exe` (+ `.sig`)
   - updater `.nsis.zip` (+ `.sig`)
   - `latest.json`
6. Verify installer + `latest.json` URLs return HTTP 200

| Flag | Meaning |
|------|---------|
| `--bump patch\|minor\|major` | Semver bump |
| `--version X.Y.Z` | Exact version |
| `--notes "…"` | Release notes (also shown in update UI) |
| `--skip-build` | Reuse existing build |
| `--skip-git` | Don’t commit / tag / push |
| `--draft` | Draft release |
| `--force-tag` | Recreate tag |
| `--dry-run` | Print steps only |

### Verify update flow

1. Install an older release
2. `pnpm release -- --bump patch --notes "Test update"`
3. Launch the older app — banner offers **Update now**
4. Or Model manager → **Check for updates**
5. App downloads, installs, relaunches

After an NSIS upgrade, the Tauri shell re-stages bundled Python sources into AppData when `runtime/VERSION` changes (models/venvs are preserved).
