#!/usr/bin/env node
/**
 * Static and runtime audit for PE-reassembled app launcher wiring and boot-only
 * defaults across vibe-win, vibe-wasm, and vibe-box.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

let failures = 0;
let checks = 0;

function pass(msg) {
  checks += 1;
  console.log(`[PASS] ${msg}`);
}

function fail(msg) {
  checks += 1;
  failures += 1;
  console.error(`[FAIL] ${msg}`);
}

function assertCheck(cond, msg, detail = "") {
  if (cond) {
    pass(msg);
  } else {
    fail(detail ? `${msg}: ${detail}` : msg);
  }
}

function readRepoFile(relPath) {
  const full = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`Missing required file: ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, "utf8");
}

// 1. Verify recomp::app_launcher exists with 50+ PE-reassembled apps
const appLauncherPath = "rust/crates/vibe-win/src/recomp/app_launcher.rs";
const appLauncherSrc = readRepoFile(appLauncherPath);
if (appLauncherSrc !== null) {
  assertCheck(
    appLauncherSrc.includes("pub enum RecompAppId") &&
      appLauncherSrc.includes("pub struct RecompAppInstance"),
    "recomp::app_launcher defines RecompAppId and RecompAppInstance"
  );

  const listMatch = appLauncherSrc.match(
    /pub const ALL_RECOMP_APP_IDS:\s*&\[RecompAppId\]\s*=\s*&\[([\s\S]*?)\];/
  );
  const appIds = listMatch
    ? [...listMatch[1].matchAll(/RecompAppId::([A-Za-z0-9_]+)/g)].map((m) => m[1])
    : [];
  assertCheck(
    appIds.length >= 50,
    `recomp::app_launcher registers 50+ PE-reassembled apps (found ${appIds.length})`,
    `expected >= 50, got ${appIds.length}`
  );
}

// 2. Verify BOTH vibe-wasm/src/native_win.rs and vibe-box/src/native_win_engine.rs wire required APIs
const requiredWiring = [
  "RecompAppInstance",
  "WindowsFontSmoothingMode",
  "build_context_menu_for_target",
  "ExplorerNavState",
];

const hosts = [
  "rust/crates/vibe-wasm/src/native_win.rs",
  "rust/crates/vibe-box/src/native_win_engine.rs",
];

for (const hostPath of hosts) {
  const src = readRepoFile(hostPath);
  if (src === null) continue;
  for (const sym of requiredWiring) {
    assertCheck(
      src.includes(sym),
      `${hostPath} wires ${sym}`,
      `symbol ${sym} not found`
    );
  }
  assertCheck(
    src.includes("install_font_smoothing_mode") ||
      src.includes("WindowsFontSmoothingMode::from_edition_id"),
    `${hostPath} activates WindowsFontSmoothingMode per edition`
  );
}

// 3. Verify vibe-wasm/src/native_win.rs does NOT auto-open CmdPrompt on boot
const wasmSrc = readRepoFile("rust/crates/vibe-wasm/src/native_win.rs");
if (wasmSrc !== null) {
  const ctorStart = wasmSrc.indexOf("pub fn new_with_sub(");
  assertCheck(ctorStart !== -1, "vibe-wasm/src/native_win.rs defines new_with_sub");
  if (ctorStart !== -1) {
    const ctorEnd = wasmSrc.indexOf("pub fn edition_id(", ctorStart);
    const ctorBody = wasmSrc.slice(ctorStart, ctorEnd === -1 ? ctorStart + 6000 : ctorEnd);
    const autoOpensCmd =
      ctorBody.includes("open_app_window(WasmAppKind::CmdPrompt)") ||
      ctorBody.includes("launch_app(WasmAppKind::CmdPrompt)");
    assertCheck(
      !autoOpensCmd,
      "vibe-wasm/src/native_win.rs does NOT auto-open CmdPrompt on boot",
      "found CmdPrompt auto-open inside new_with_sub"
    );
  }
}

// 4. Verify vibe-box/src/native_win_engine.rs default states
const boxSrc = readRepoFile("rust/crates/vibe-box/src/native_win_engine.rs");
if (boxSrc !== null) {
  assertCheck(
    boxSrc.includes("VIBEOS_TINY7_BASIC"),
    "vibe-box/src/native_win_engine.rs gates tiny7_basic_theme behind VIBEOS_TINY7_BASIC"
  );
  assertCheck(
    boxSrc.includes("tooltip_delay_ms: 650.0"),
    "vibe-box/src/native_win_engine.rs sets default tooltip_delay_ms = 650.0"
  );
  assertCheck(
    boxSrc.includes("render_explorer_window_interactive_rgba32") &&
      boxSrc.includes("hit_test_explorer") &&
      boxSrc.includes("apply_explorer_hit"),
    "vibe-box/src/native_win_engine.rs wires interactive Explorer rendering and hit-testing"
  );
}

// 5. Runtime verification: run vibe-win recomp::app_launcher unit tests
const cargoEnv = {
  ...process.env,
  CARGO_TARGET_DIR:
    process.env.CARGO_TARGET_DIR || "/home/dev/.cache/vibeos-cargo-target",
};
const testRun = spawnSync(
  "cargo",
  ["test", "-p", "vibe-win", "--lib", "recomp::app_launcher", "--quiet"],
  {
    cwd: path.join(REPO_ROOT, "rust"),
    env: cargoEnv,
    encoding: "utf8",
  }
);
assertCheck(
  testRun.status === 0,
  "runtime cargo test for vibe-win recomp::app_launcher passes",
  (testRun.stderr || testRun.stdout || "").trim()
);

console.log(`\nAudit complete: ${checks - failures}/${checks} checks passed.`);
if (failures > 0) {
  process.exit(1);
}
