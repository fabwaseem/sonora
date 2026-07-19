#!/usr/bin/env node
/**
 * Generate platform icons from the brand SVG.
 *
 * Source of truth: assets/brand/logo.svg
 * Outputs:        src-tauri/icons/*  +  public/logo.svg  +  public/favicon.png
 *
 * Usage:  pnpm icons
 */
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const logoSvg = join(root, "assets", "brand", "logo.svg");
const iconsDir = join(root, "src-tauri", "icons");
const publicDir = join(root, "public");

if (!existsSync(logoSvg)) {
  console.error(`Missing logo: ${logoSvg}`);
  process.exit(1);
}

console.log("→ Generating Tauri icons from assets/brand/logo.svg …");
execSync(`pnpm exec tauri icon "${logoSvg}"`, {
  cwd: root,
  stdio: "inherit",
  shell: true,
});

mkdirSync(publicDir, { recursive: true });
copyFileSync(logoSvg, join(publicDir, "logo.svg"));

const faviconSrc = join(iconsDir, "32x32.png");
if (existsSync(faviconSrc)) {
  copyFileSync(faviconSrc, join(publicDir, "favicon.png"));
  console.log("→ Wrote public/logo.svg and public/favicon.png");
} else {
  console.warn("⚠ 32x32.png missing — skip favicon copy");
}

console.log("✓ Icons updated.");
