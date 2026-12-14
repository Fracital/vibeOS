#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const RUST_DIR = path.join(REPO_ROOT, 'rust');
const RUNTIME_GUARD_RS = path.join(RUST_DIR, 'crates', 'vibe-win', 'src', 'recomp', 'runtime_guard.rs');
const RECOMP_MOD_RS = path.join(RUST_DIR, 'crates', 'vibe-win', 'src', 'recomp', 'mod.rs');
const VIBE_WASM_SRC = path.join(RUST_DIR, 'crates', 'vibe-wasm', 'src');
const VIBE_BOX_SRC = path.join(RUST_DIR, 'crates', 'vibe-box', 'src');

const TARGET_APPS = [
  {
    name: 'dev-cpp',
    expectedHostId: 'vapp-dev-cpp',
    commandPatterns: ['dev-cpp', 'devcpp'],
    labelRegex: /Dev-C\+\+/i,
  },
  {
    name: 'notepad++',
    expectedHostId: 'vapp-notepadpp',
    commandPatterns: ['notepad++', 'notepadpp'],
    labelRegex: /Notepad\+\+/i,
  },
  {
    name: 'idafree',
    expectedHostId: 'vapp-idafree',
    commandPatterns: ['idafree', 'vapp-idafree'],
    labelRegex: /IDA Free/i,
  },
  {
    name: 'prism-launcher',
    expectedHostId: 'prism-launcher',
    commandPatterns: ['prism-launcher', 'prismlauncher'],
    labelRegex: /Prism Launcher/i,
  },
];

function walkRustFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkRustFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      out.push(full);
    }
  }
  return out;
}

function runRuntimeGuardTests() {
  const modContent = fs.existsSync(RECOMP_MOD_RS) ? fs.readFileSync(RECOMP_MOD_RS, 'utf8') : '';
  const isWiredInMod = /\bmod\s+runtime_guard\s*;/.test(modContent);
  const cargoEnv = {
    ...process.env,
    CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || '/home/dev/.cache/vibeos-cargo-target',
  };

  if (isWiredInMod) {
    const res = spawnSync(
      'cargo',
      ['test', '-p', 'vibe-win', '--lib', 'recomp::runtime_guard'],
      { cwd: RUST_DIR, env: cargoEnv, encoding: 'utf8' }
    );
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    const match = combined.match(/test result:\s+ok\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;/);
    const passed = match ? Number(match[1]) : 0;
    const failed = match ? Number(match[2]) : 0;
    const ok = res.status === 0 && passed > 0 && failed === 0;
    return {
      name: 'cargo test -p vibe-win --lib recomp::runtime_guard',
      mode: 'cargo',
      ok,
      passed,
      failed,
      detail: ok
        ? `${passed} passed, ${failed} failed via cargo test`
        : `cargo test failed (status=${res.status}, passed=${passed}, failed=${failed})`,
      output: combined.trim(),
    };
  }

  // Fallback when runtime_guard.rs is not yet declared in recomp/mod.rs.
  const tmpBin = path.join(os.tmpdir(), `vibeos_runtime_guard_test_${process.pid}`);
  const compile = spawnSync(
    'rustc',
    ['--edition', '2021', '--test', '-D', 'warnings', RUNTIME_GUARD_RS, '-o', tmpBin],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  if (compile.status !== 0) {
    return {
      name: 'runtime_guard standalone rustc test (mod.rs not yet wired)',
      mode: 'rustc-standalone',
      ok: false,
      passed: 0,
      failed: 1,
      detail: `rustc compile failed (status=${compile.status})`,
      output: `${compile.stdout || ''}\n${compile.stderr || ''}`.trim(),
    };
  }
  const run = spawnSync(tmpBin, [], { encoding: 'utf8' });
  try {
    fs.unlinkSync(tmpBin);
  } catch {
    // Ignore cleanup errors on temp binary.
  }
  const combined = `${run.stdout || ''}\n${run.stderr || ''}`;
  const match = combined.match(/test result:\s+ok\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;/);
  const passed = match ? Number(match[1]) : 0;
  const failed = match ? Number(match[2]) : 0;
  const ok = run.status === 0 && passed > 0 && failed === 0;
  return {
    name: 'runtime_guard standalone rustc test (mod.rs not yet wired)',
    mode: 'rustc-standalone',
    ok,
    passed,
    failed,
    detail: ok
      ? `${passed} passed, ${failed} failed via rustc --edition 2021 --test -D warnings`
      : `standalone test failed (status=${run.status})`,
    output: combined.trim(),
  };
}

function verifyVibeWasmNoFakeFallbacks() {
  const issues = [];
  const files = walkRustFiles(VIBE_WASM_SRC);
  const nativeWinPath = path.join(VIBE_WASM_SRC, 'native_win.rs');

  if (!fs.existsSync(nativeWinPath)) {
    return {
      name: 'vibe-wasm zero fake app fallbacks',
      ok: false,
      filesScanned: files.length,
      issues: [`Missing expected file: ${nativeWinPath}`],
    };
  }

  const nativeWin = fs.readFileSync(nativeWinPath, 'utf8');
  const lines = nativeWin.split('\n');

  // 1. Verify host_app_id_for_command maps every target app to its real host app ID.
  const hostFnStart = nativeWin.indexOf('fn host_app_id_for_command');
  const hostFnSlice = hostFnStart >= 0 ? nativeWin.slice(hostFnStart, hostFnStart + 1800) : '';
  for (const app of TARGET_APPS) {
    if (!hostFnSlice.includes(`Some("${app.expectedHostId}")`)) {
      issues.push(
        `vibe-wasm/src/native_win.rs: host_app_id_for_command missing Some("${app.expectedHostId}") for ${app.name}`
      );
    }
    for (const pat of app.commandPatterns) {
      if (!hostFnSlice.includes(`"${pat}"`)) {
        issues.push(
          `vibe-wasm/src/native_win.rs: host_app_id_for_command missing command alias "${pat}" for ${app.name}`
        );
      }
    }
  }

  // 2. Verify launch() resolves host_app_id_for_command before WasmAppKind::from_command_name.
  const launchStart = nativeWin.indexOf('pub fn launch(&mut self');
  const launchSlice = launchStart >= 0 ? nativeWin.slice(launchStart, launchStart + 1200) : '';
  const hostIdx = launchSlice.indexOf('host_app_id_for_command');
  const fallbackIdx = launchSlice.indexOf('WasmAppKind::from_command_name');
  if (hostIdx < 0 || fallbackIdx < 0 || hostIdx > fallbackIdx) {
    issues.push(
      'vibe-wasm/src/native_win.rs: launch() must check host_app_id_for_command before WasmAppKind::from_command_name'
    );
  }

  // 3. Verify no Progman, Start menu, SearchEntry, or desktop icon entry for target apps
  //    routes to Notepad/SystemInfo without a real host app ID or SearchActionTarget::HostApp.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const app of TARGET_APPS) {
      if (!app.labelRegex.test(line)) continue;
      const windowText = lines.slice(i, Math.min(i + 7, lines.length)).join(' ');
      const pointsToFake =
        windowText.includes('WasmAppKind::Notepad') ||
        windowText.includes('WasmAppKind::SystemInfo');
      if (pointsToFake) {
        const hasRealHostId =
          windowText.includes(`Some("${app.expectedHostId}")`) ||
          windowText.includes(`SearchActionTarget::HostApp("${app.expectedHostId}")`);
        const isFakeSearchTarget =
          windowText.includes('SearchActionTarget::App(WasmAppKind::Notepad)') ||
          windowText.includes('SearchActionTarget::App(WasmAppKind::SystemInfo)');
        if (!hasRealHostId || isFakeSearchTarget) {
          issues.push(
            `vibe-wasm/src/native_win.rs:${i + 1}: ${app.name} maps to Notepad/SystemInfo without real host target "${app.expectedHostId}"`
          );
        }
      }
    }
  }

  // 4. Verify no direct WasmAppKind::from_command_name arm maps target apps to Notepad/SystemInfo.
  const fromCmdStart = nativeWin.indexOf('fn from_command_name');
  const fromCmdEnd = nativeWin.indexOf('fn host_app_id_for_command');
  const fromCmdSlice =
    fromCmdStart >= 0 && fromCmdEnd > fromCmdStart
      ? nativeWin.slice(fromCmdStart, fromCmdEnd)
      : '';
  for (const app of TARGET_APPS) {
    for (const pat of app.commandPatterns) {
      if (fromCmdSlice.includes(`"${pat}"`)) {
        issues.push(
          `vibe-wasm/src/native_win.rs: from_command_name must not directly map "${pat}" to a built-in WasmAppKind`
        );
      }
    }
  }

  return {
    name: 'vibe-wasm zero fake app fallbacks',
    ok: issues.length === 0,
    filesScanned: files.length,
    issues,
  };
}

function verifyVibeBoxNoFakeFallbacks() {
  const issues = [];
  const files = walkRustFiles(VIBE_BOX_SRC);
  const badPattern =
    /(?:dev-cpp|devcpp|notepad\+\+|notepadpp|idafree|vapp-idafree|prism-launcher|prismlauncher)[^\n]{0,120}(?:WasmAppKind::Notepad|WasmAppKind::SystemInfo|notepad\.exe|msinfo32)/i;

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (badPattern.test(lines[i])) {
        const rel = path.relative(REPO_ROOT, file);
        issues.push(`${rel}:${i + 1}: suspicious fake app fallback: ${lines[i].trim()}`);
      }
    }
  }

  return {
    name: 'vibe-box zero fake app fallbacks',
    ok: issues.length === 0,
    filesScanned: files.length,
    issues,
  };
}

function main() {
  const jsonMode = process.argv.includes('--json');
  const testResult = runRuntimeGuardTests();
  const wasmResult = verifyVibeWasmNoFakeFallbacks();
  const boxResult = verifyVibeBoxNoFakeFallbacks();
  const allOk = testResult.ok && wasmResult.ok && boxResult.ok;

  const report = {
    ok: allOk,
    checks: {
      runtimeGuard: testResult,
      vibeWasmNoFakeFallbacks: wasmResult,
      vibeBoxNoFakeFallbacks: boxResult,
    },
  };

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== vibeDOS Real Boot & Menu Cache Verification Report ===');
    console.log(
      `[${testResult.ok ? 'PASS' : 'FAIL'}] ${testResult.name}: ${testResult.detail}`
    );
    console.log(
      `[${wasmResult.ok ? 'PASS' : 'FAIL'}] ${wasmResult.name} (${wasmResult.filesScanned} files scanned, ${wasmResult.issues.length} issues)`
    );
    for (const issue of wasmResult.issues) {
      console.log(`  - ${issue}`);
    }
    console.log(
      `[${boxResult.ok ? 'PASS' : 'FAIL'}] ${boxResult.name} (${boxResult.filesScanned} files scanned, ${boxResult.issues.length} issues)`
    );
    for (const issue of boxResult.issues) {
      console.log(`  - ${issue}`);
    }
    console.log(`OVERALL: ${allOk ? 'PASS' : 'FAIL'}`);
  }

  process.exit(allOk ? 0 : 1);
}

main();
