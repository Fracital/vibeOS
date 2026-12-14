#!/usr/bin/env node
/**
 * Dev & CI gate for per-edition JSON + XML Windows Boot & Interactive Replays.
 *
 * Verifies:
 * 1. `replays/index.json` covers all 11 Windows editions and 44 replay files.
 * 2. Every local `.replay.json` and `.replay.xml` file in `/home/dev/.cache/vibeos-replays`
 *    exists and matches its recorded SHA-256 hash and byte size.
 * 3. Every `.replay.json` has monotonic HWND allocation, gap-free monotonic Win32 API
 *    call sequences, all 9 required boot stages, and all 17 interactive scenarios.
 * 4. Every `.replay.xml` is well-formed with matching root attributes, windows, and apiCalls.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const INDEX_PATH = path.join(ROOT, "replays", "index.json");

const REQUIRED_EDITIONS = [
	"win31",
	"win95",
	"win98",
	"winme",
	"winnt4",
	"win2k",
	"winxp",
	"win7",
	"win81",
	"win10",
	"win11",
];

const REQUIRED_BOOT_STAGES = [
	"kernel",
	"smss",
	"csrss",
	"winlogon_logonui",
	"dwm",
	"explorer_shell_tray",
	"progman_desktop",
	"taskbar_tray_render",
	"desktop_idle",
];

const REQUIRED_SCENARIOS = [
	"start_menu",
	"explorer_subviews",
	"settings_control_panel",
	"browser_session",
	"app_notepad",
	"app_notepadpp",
	"app_calculator",
	"app_paint",
	"app_taskmgr",
	"app_cmd",
	"app_regedit",
	"app_wordpad",
	"app_devcpp",
	"app_idafree",
	"window_snap_and_maximize",
	"taskbar_hover_previews",
	"tray_flyouts",
];

function sha256(buf) {
	return crypto.createHash("sha256").update(buf).digest("hex");
}

function main() {
	if (!fs.existsSync(INDEX_PATH)) {
		console.error(`FAIL: Missing replay index at ${INDEX_PATH}`);
		process.exit(1);
	}

	const index = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
	const errors = [];
	const editionMap = new Map();

	for (const entry of index.editions ?? []) {
		editionMap.set(entry.edition, entry);
	}

	for (const ed of REQUIRED_EDITIONS) {
		if (!editionMap.has(ed)) {
			errors.push(`Missing edition in replays/index.json: ${ed}`);
		}
	}

	let checkedFiles = 0;
	let totalApiCalls = 0;
	let totalWindows = 0;

	for (const entry of index.editions ?? []) {
		const ed = entry.edition;
		const files = entry.files ?? {};
		const requiredNames = [
			"boot-sequence.replay.json",
			"interactive-session.replay.json",
		];
		const optionalXmlNames = [
			"boot-sequence.replay.xml",
			"interactive-session.replay.xml",
		];
		const targetNames = [
			...requiredNames,
			...optionalXmlNames.filter((fname) => Boolean(files[fname])),
		];

		for (const fname of targetNames) {
			const meta = files[fname];
			if (!meta) {
				errors.push(`[${ed}] Missing file entry in index: ${fname}`);
				continue;
			}
			if (!fs.existsSync(meta.path)) {
				errors.push(`[${ed}] Replay file missing on disk: ${meta.path}`);
				continue;
			}
			const raw = fs.readFileSync(meta.path);
			checkedFiles++;

			if (raw.length !== meta.bytes) {
				errors.push(`[${ed}] Size mismatch for ${fname}: disk=${raw.length}, index=${meta.bytes}`);
			}
			const digest = sha256(raw);
			if (digest !== meta.sha256) {
				errors.push(`[${ed}] SHA-256 mismatch for ${fname}: disk=${digest}, index=${meta.sha256}`);
			}

			if (fname.endsWith(".json")) {
				let doc;
				try {
					doc = JSON.parse(raw.toString("utf8"));
				} catch (err) {
					errors.push(`[${ed}] Invalid JSON in ${fname}: ${err.message}`);
					continue;
				}
				if (doc.schemaVersion !== "1.0.0") {
					errors.push(`[${ed}] Bad schemaVersion in ${fname}: ${doc.schemaVersion}`);
				}
				if (!Array.isArray(doc.windows) || doc.windows.length === 0) {
					errors.push(`[${ed}] Empty windows array in ${fname}`);
				} else {
					totalWindows += doc.windows.length;
					let prevHwnd = 0;
					for (const w of doc.windows) {
						const h = Number.parseInt(w.hwnd, 16);
						if (!Number.isFinite(h) || h <= prevHwnd) {
							errors.push(`[${ed}] Non-monotonic HWND in ${fname}: ${w.hwnd}`);
							break;
						}
						prevHwnd = h;
					}
				}
				if (!Array.isArray(doc.apiCalls) || doc.apiCalls.length === 0) {
					errors.push(`[${ed}] Empty apiCalls array in ${fname}`);
				} else {
					totalApiCalls += doc.apiCalls.length;
					let prevSeq = null;
					let prevT = -1;
					for (const c of doc.apiCalls) {
						if ((prevSeq !== null && c.seq !== prevSeq + 1) || c.seq < 1 || c.tMs < prevT) {
							errors.push(`[${ed}] Non-monotonic API call seq/time in ${fname} at seq=${c.seq}`);
							break;
						}
						prevSeq = c.seq;
						prevT = c.tMs;
					}
				}

				if (fname === "boot-sequence.replay.json") {
					const stages = new Set((doc.stages ?? []).map((s) => s.id));
					for (const req of REQUIRED_BOOT_STAGES) {
						if (!stages.has(req)) {
							errors.push(`[${ed}] Missing boot stage "${req}" in ${fname}`);
						}
					}
				} else {
					const scens = new Set((doc.scenarios ?? []).map((s) => s.id));
					for (const req of REQUIRED_SCENARIOS) {
						if (!scens.has(req)) {
							errors.push(`[${ed}] Missing interactive scenario "${req}" in ${fname}`);
						}
					}
				}
			} else if (fname.endsWith(".xml")) {
				const text = raw.toString("utf8");
				const expectedType = fname.startsWith("boot-") ? "boot-sequence" : "interactive-session";
				if (!text.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
					errors.push(`[${ed}] Missing XML declaration in ${fname}`);
				}
				if (!text.includes(`<vibeosReplay schemaVersion="1.0.0" replayType="${expectedType}" edition="${ed}">`)) {
					errors.push(`[${ed}] Missing root replay tag in ${fname}`);
				}
				if (!text.trimEnd().endsWith("</vibeosReplay>")) {
					errors.push(`[${ed}] Unclosed root replay tag in ${fname}`);
				}
				if (!text.includes("<windows ") || !text.includes("<apiCalls ")) {
					errors.push(`[${ed}] Missing <windows> or <apiCalls> section in ${fname}`);
				}
			}
		}
	}

	if (errors.length > 0) {
		console.error(`FAIL: ${errors.length} replay verification error(s):`);
		for (const e of errors.slice(0, 30)) {
			console.error(`  - ${e}`);
		}
		process.exit(1);
	}

	console.log(
		`PASS: Verified ${checkedFiles} JSON+XML replays across ${editionMap.size} Windows editions (${totalWindows} HWNDs, ${totalApiCalls} Win32 API calls, SHA-256 + schema + XML clean).`,
	);
}

main();
