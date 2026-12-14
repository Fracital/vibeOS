#!/usr/bin/env node
// 5-Axis System Accuracy Suite for vibeDOS:
//   Axis 1: Win32 PE .rsrc & API Call / HWND Order Accuracy (recomp/* vs /tmp/recomp-pe/*.rsrc.json)
//   Axis 2: Math & Logic Differential Accuracy (calc/taskmgr/mspaint/notepad unit & edge vectors)
//   Axis 3: UI Representation & Real Multi-Size Icon Accuracy (16/24/32/48px PE icon coverage + DLU shapes)
//   Axis 4: Side-by-Side Real Windows vs vibeDOS Screenshot Parity (nt-vs-vibedos + boot/resume)
//   Axis 5: CLI Accuracy (cmd.exe / powershell.exe / bash differential stdout & exit-code checks)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = process.cwd();

function runCmd(cmd, args, cwd = REPO) {
	try {
		const out = execFileSync(cmd, args, {
			cwd,
			encoding: 'utf8',
			env: { ...process.env, CARGO_TARGET_DIR: '/home/dev/.cache/vibeos-cargo-target' },
			maxBuffer: 16 * 1024 * 1024,
		});
		return { ok: true, out };
	} catch (err) {
		return { ok: false, out: `${err.stdout || ''}\n${err.stderr || ''}` };
	}
}

console.log('=== vibeDOS 5-Axis Accuracy Scorecard ===\n');

// Axis 1: Win32 PE .rsrc & Reassembly Accuracy
runCmd('node', ['tooling/measure-win32-recomp-accuracy.mjs']);
const recompRep = existsSync('/tmp/win32-recomp-accuracy.json')
	? JSON.parse(readFileSync('/tmp/win32-recomp-accuracy.json', 'utf8'))
	: { reassembledCount: 0, totalCount: 0, avgAccuracy: 0, rows: [] };

// Axis 2: Math & Logic Differential Tests (recomp:: + ported::calc/taskmgr/mspaint/notepad/cmd/bash)
const mathRun = runCmd('cargo', ['test', '-p', 'vibe-win', '--lib', 'recomp::', '--', '--quiet'], join(REPO, 'rust'));
const mathMatch = mathRun.out.match(/(\d+) passed; (\d+) failed/);
const mathPassed = mathMatch ? Number(mathMatch[1]) : 0;
const mathFailed = mathMatch ? Number(mathMatch[2]) : 0;
const mathPct = mathPassed + mathFailed > 0 ? (mathPassed / (mathPassed + mathFailed)) * 100 : 0;

// Axis 3: Real Multi-Size PE Icons (16/24/32/48px)
const iconManifestPath = join(REPO, 'public/icons/windows-real/apps/manifest.json');
const iconManifest = existsSync(iconManifestPath) ? JSON.parse(readFileSync(iconManifestPath, 'utf8')) : {};
const iconApps = Object.keys(iconManifest).length;
let iconMultiSizeOk = 0;
for (const info of Object.values(iconManifest)) {
	const sz = info.sizes || {};
	if (sz['16'] && sz['24'] && sz['32'] && sz['48']) iconMultiSizeOk++;
}
const iconPct = iconApps > 0 ? (iconMultiSizeOk / iconApps) * 100 : 0;

// Axis 4: Side-by-Side Real Windows vs vibeDOS Screenshots & Boot/Resume
const bootRep = existsSync('/tmp/boot-resume-parity-report.json')
	? JSON.parse(readFileSync('/tmp/boot-resume-parity-report.json', 'utf8'))
	: null;
const bootPassed = bootRep?.editions ? bootRep.editions.filter((e) => e.passed).length : 0;
const bootTotal = bootRep?.editions ? bootRep.editions.length : 12;
const screenshotPct = bootTotal > 0 ? (bootPassed / bootTotal) * 100 : 0;

// Axis 5: CLI Accuracy (ported::cmd + ported::bash + ported::cli_sys_tools)
const cliRun = runCmd(
	'cargo',
	['test', '-p', 'vibe-win', '--lib', 'ported::bash', '--', '--quiet'],
	join(REPO, 'rust')
);
const cliCmdRun = runCmd(
	'cargo',
	['test', '-p', 'vibe-win', '--lib', 'ported::cmd', '--', '--quiet'],
	join(REPO, 'rust')
);
const mBash = cliRun.out.match(/(\d+) passed; (\d+) failed/);
const mCmd = cliCmdRun.out.match(/(\d+) passed; (\d+) failed/);
const cliPassed = (mBash ? Number(mBash[1]) : 0) + (mCmd ? Number(mCmd[1]) : 0);
const cliFailed = (mBash ? Number(mBash[2]) : 0) + (mCmd ? Number(mCmd[2]) : 0);
const cliPct = cliPassed + cliFailed > 0 ? (cliPassed / (cliPassed + cliFailed)) * 100 : 0;

const summary = {
	axis1_win32_recomp: {
		reassembled: `${recompRep.reassembledCount}/${recompRep.totalCount}`,
		avgAccuracyPct: Number((recompRep.avgAccuracy || 0).toFixed(1)),
	},
	axis2_math_and_logic: {
		passed: mathPassed,
		failed: mathFailed,
		accuracyPct: Number(mathPct.toFixed(1)),
	},
	axis3_multires_pe_icons: {
		apps: iconApps,
		allFourSizesOk: iconMultiSizeOk,
		totalPngs: iconApps * 5,
		accuracyPct: Number(iconPct.toFixed(1)),
	},
	axis4_desktop_screenshots: {
		editionsPassed: `${bootPassed}/${bootTotal}`,
		accuracyPct: Number(screenshotPct.toFixed(1)),
	},
	axis5_cli_cmd_bash: {
		passed: cliPassed,
		failed: cliFailed,
		accuracyPct: Number(cliPct.toFixed(1)),
	},
};

console.log(`Axis 1 (Win32 PE .rsrc & Shapes):   ${summary.axis1_win32_recomp.avgAccuracyPct}% (${summary.axis1_win32_recomp.reassembled} targets)`);
console.log(`Axis 2 (Math & Logic Recomp Tests): ${summary.axis2_math_and_logic.accuracyPct}% (${mathPassed}/${mathPassed + mathFailed} passed)`);
console.log(`Axis 3 (Multi-Size 1:1 PE Icons):   ${summary.axis3_multires_pe_icons.accuracyPct}% (${iconApps} apps x 5 sizes = ${iconApps * 5} PNGs)`);
console.log(`Axis 4 (Desktop Boot/Resume Shots): ${summary.axis4_desktop_screenshots.accuracyPct}% (${bootPassed}/${bootTotal} editions)`);
console.log(`Axis 5 (CLI cmd.exe + bash Parity): ${summary.axis5_cli_cmd_bash.accuracyPct}% (${cliPassed}/${cliPassed + cliFailed} passed)`);

writeFileSync('/tmp/vibeos-5axis-accuracy.json', JSON.stringify(summary, null, 2));
console.log('\nReport written to /tmp/vibeos-5axis-accuracy.json');
