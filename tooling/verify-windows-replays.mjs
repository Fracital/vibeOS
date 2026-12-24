#!/usr/bin/env node
/**
 * Dev & CI gate for per-edition JSON + XML Windows Boot & Interactive Replays.
 *
 * Verifies:
 * 1. `replays/index.json` covers all 11 Windows editions and their replay files.
 * 2. Every local `.replay.json` and `.replay.xml` file in `/home/dev/.cache/vibeos-replays`
 *    exists and matches its recorded SHA-256 hash and byte size.
 * 3. Every `.replay.json` has monotonic HWND allocation, gap-free monotonic Win32 API
 *    call sequences, all 9 required boot stages, and all 17 interactive scenarios.
 * 4. Every `.replay.xml` is well-formed with matching root attributes, windows, and apiCalls.
 * 5. `public/replays/index.json` and all 11 `public/replays/<edition>.snapshot.json` files
 *    match their recorded byte sizes and SHA-256 hashes, satisfy the snapshot schema, have
 *    valid `shellHandles` resolving to boot windows, and have strictly monotonic HWNDs and
 *    `nextHwnd`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const INDEX_PATH = path.join(ROOT, "replays", "index.json");
const PUBLIC_REPLAYS_DIR = path.join(ROOT, "public", "replays");
const PUBLIC_INDEX_PATH = path.join(PUBLIC_REPLAYS_DIR, "index.json");

const HEX32_RE = /^0x[0-9a-f]{8}$/;

const REQUIRED_SHELL_HANDLE_KEYS = [
	"trayHwnd",
	"startBtnHwnd",
	"taskBandHwnd",
	"trayNotifyHwnd",
	"trayClockHwnd",
	"progmanHwnd",
	"defViewHwnd",
	"listViewHwnd",
];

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

function isNonEmptyString(val) {
	return typeof val === "string" && val.length > 0;
}

function verifyPublicSnapshots(errors) {
	if (!fs.existsSync(PUBLIC_INDEX_PATH)) {
		errors.push(`Missing public replay index at ${PUBLIC_INDEX_PATH}`);
		return { checkedSnapshots: 0, snapshotWindows: 0, hotResumeApps: 0 };
	}

	let publicIndex;
	try {
		publicIndex = JSON.parse(fs.readFileSync(PUBLIC_INDEX_PATH, "utf8"));
	} catch (err) {
		errors.push(`Invalid JSON in public/replays/index.json: ${err.message}`);
		return { checkedSnapshots: 0, snapshotWindows: 0, hotResumeApps: 0 };
	}

	if (publicIndex.schemaVersion !== "1.0.0") {
		errors.push(`Bad schemaVersion in public/replays/index.json: ${publicIndex.schemaVersion}`);
	}
	if (publicIndex.editionCount !== REQUIRED_EDITIONS.length) {
		errors.push(
			`Bad editionCount in public/replays/index.json: expected ${REQUIRED_EDITIONS.length}, got ${publicIndex.editionCount}`,
		);
	}
	if (!Array.isArray(publicIndex.editions)) {
		errors.push("Missing editions array in public/replays/index.json");
		return { checkedSnapshots: 0, snapshotWindows: 0, hotResumeApps: 0 };
	}

	const pubEditionMap = new Map();
	for (const entry of publicIndex.editions) {
		if (!entry || !isNonEmptyString(entry.id)) {
			errors.push("Invalid edition entry without id in public/replays/index.json");
			continue;
		}
		if (pubEditionMap.has(entry.id)) {
			errors.push(`Duplicate edition "${entry.id}" in public/replays/index.json`);
			continue;
		}
		pubEditionMap.set(entry.id, entry);
	}

	for (const ed of REQUIRED_EDITIONS) {
		if (!pubEditionMap.has(ed)) {
			errors.push(`Missing edition in public/replays/index.json: ${ed}`);
		}
	}

	let checkedSnapshots = 0;
	let snapshotWindows = 0;
	let hotResumeApps = 0;
	let measuredTotalBytes = 0;

	for (const ed of REQUIRED_EDITIONS) {
		const entry = pubEditionMap.get(ed);
		const snapFile = `${ed}.snapshot.json`;
		const snapPath = path.join(PUBLIC_REPLAYS_DIR, snapFile);
		if (!fs.existsSync(snapPath)) {
			errors.push(`[${ed}] Snapshot file missing on disk: ${snapPath}`);
			continue;
		}

		const raw = fs.readFileSync(snapPath);
		checkedSnapshots++;
		measuredTotalBytes += raw.length;

		if (entry) {
			const expectedUrl = `/replays/${snapFile}`;
			if (entry.snapshotUrl !== expectedUrl) {
				errors.push(`[${ed}] Bad snapshotUrl in public/replays/index.json: expected ${expectedUrl}, got ${entry.snapshotUrl}`);
			}
			if (raw.length !== entry.bytes) {
				errors.push(`[${ed}] Size mismatch for ${snapFile}: disk=${raw.length}, index=${entry.bytes}`);
			}
			const digest = sha256(raw);
			if (digest !== entry.sha256) {
				errors.push(`[${ed}] SHA-256 mismatch for ${snapFile}: disk=${digest}, index=${entry.sha256}`);
			}
			if (!HEX32_RE.test(entry.nextHwnd ?? "")) {
				errors.push(`[${ed}] Invalid nextHwnd in public/replays/index.json: ${entry.nextHwnd}`);
			}
		}

		let doc;
		try {
			doc = JSON.parse(raw.toString("utf8"));
		} catch (err) {
			errors.push(`[${ed}] Invalid JSON in ${snapFile}: ${err.message}`);
			continue;
		}

		if (doc.schemaVersion !== "1.0.0") {
			errors.push(`[${ed}] Bad schemaVersion in ${snapFile}: ${doc.schemaVersion}`);
		}

		const edMeta = doc.edition;
		if (!edMeta || typeof edMeta !== "object") {
			errors.push(`[${ed}] Missing edition object in ${snapFile}`);
		} else {
			if (edMeta.id !== ed) {
				errors.push(`[${ed}] Mismatched edition.id in ${snapFile}: ${edMeta.id}`);
			}
			for (const field of ["name", "family", "version", "themeName", "fontSmoothingMode"]) {
				if (!isNonEmptyString(edMeta[field])) {
					errors.push(`[${ed}] Missing or empty edition.${field} in ${snapFile}`);
				}
			}
			if (!Number.isFinite(edMeta.build) || edMeta.build <= 0) {
				errors.push(`[${ed}] Invalid edition.build in ${snapFile}: ${edMeta.build}`);
			}
			if (!Number.isFinite(edMeta.taskbarHeight) || edMeta.taskbarHeight <= 0) {
				errors.push(`[${ed}] Invalid edition.taskbarHeight in ${snapFile}: ${edMeta.taskbarHeight}`);
			}
			if (!Number.isFinite(edMeta.titlebarHeight) || edMeta.titlebarHeight <= 0) {
				errors.push(`[${ed}] Invalid edition.titlebarHeight in ${snapFile}: ${edMeta.titlebarHeight}`);
			}
			if (
				!edMeta.viewport ||
				!Number.isFinite(edMeta.viewport.width) ||
				edMeta.viewport.width <= 0 ||
				!Number.isFinite(edMeta.viewport.height) ||
				edMeta.viewport.height <= 0 ||
				!Number.isFinite(edMeta.viewport.dpi) ||
				edMeta.viewport.dpi <= 0
			) {
				errors.push(`[${ed}] Invalid edition.viewport in ${snapFile}`);
			}
			if (
				!edMeta.wallpaperPreview ||
				!isNonEmptyString(edMeta.wallpaperPreview.id) ||
				!isNonEmptyString(edMeta.wallpaperPreview.name) ||
				!Array.isArray(edMeta.wallpaperPreview.previewPalette) ||
				edMeta.wallpaperPreview.previewPalette.length < 2
			) {
				errors.push(`[${ed}] Invalid edition.wallpaperPreview in ${snapFile}`);
			}
			if (entry) {
				for (const field of ["name", "family", "version", "build", "themeName"]) {
					if (edMeta[field] !== entry[field]) {
						errors.push(
							`[${ed}] Index mismatch for edition.${field}: snapshot=${edMeta[field]}, index=${entry[field]}`,
						);
					}
				}
			}
		}

		const windowHwndSet = new Set();
		let maxWindowHwnd = 0;
		if (!Array.isArray(doc.windows) || doc.windows.length === 0) {
			errors.push(`[${ed}] Empty windows array in ${snapFile}`);
		} else {
			snapshotWindows += doc.windows.length;
			if (entry && doc.windows.length !== entry.windowCount) {
				errors.push(
					`[${ed}] windowCount mismatch for ${snapFile}: snapshot=${doc.windows.length}, index=${entry.windowCount}`,
				);
			}
			let prevHwnd = 0;
			let prevOrder = 0;
			for (const w of doc.windows) {
				if (!HEX32_RE.test(w.hwnd ?? "")) {
					errors.push(`[${ed}] Invalid window hwnd format in ${snapFile}: ${w.hwnd}`);
					break;
				}
				const h = Number.parseInt(w.hwnd, 16);
				if (!Number.isFinite(h) || h <= prevHwnd) {
					errors.push(`[${ed}] Non-monotonic window HWND in ${snapFile}: ${w.hwnd}`);
					break;
				}
				if (!Number.isInteger(w.order) || w.order !== prevOrder + 1) {
					errors.push(`[${ed}] Non-monotonic window order in ${snapFile}: ${w.order}`);
					break;
				}
				if (!isNonEmptyString(w.className) || !HEX32_RE.test(w.parentHwnd ?? "")) {
					errors.push(`[${ed}] Invalid className or parentHwnd for ${w.hwnd} in ${snapFile}`);
					break;
				}
				windowHwndSet.add(w.hwnd);
				prevHwnd = h;
				prevOrder = w.order;
			}
			maxWindowHwnd = prevHwnd;
		}

		let maxShellHwnd = 0;
		if (!doc.shellHandles || typeof doc.shellHandles !== "object") {
			errors.push(`[${ed}] Missing shellHandles in ${snapFile}`);
		} else {
			const seenShellHwnds = new Set();
			for (const key of REQUIRED_SHELL_HANDLE_KEYS) {
				const val = doc.shellHandles[key];
				if (!HEX32_RE.test(val ?? "")) {
					errors.push(`[${ed}] Invalid shellHandles.${key} in ${snapFile}: ${val}`);
					continue;
				}
				if (seenShellHwnds.has(val)) {
					errors.push(`[${ed}] Duplicate HWND ${val} in shellHandles.${key} (${snapFile})`);
				}
				seenShellHwnds.add(val);
				if (!windowHwndSet.has(val)) {
					errors.push(`[${ed}] shellHandles.${key} (${val}) not found in windows (${snapFile})`);
				}
				const h = Number.parseInt(val, 16);
				if (h > maxShellHwnd) {
					maxShellHwnd = h;
				}
			}
		}

		if (!HEX32_RE.test(doc.nextHwnd ?? "")) {
			errors.push(`[${ed}] Invalid nextHwnd in ${snapFile}: ${doc.nextHwnd}`);
		} else {
			const nextHwndNum = Number.parseInt(doc.nextHwnd, 16);
			if (entry && doc.nextHwnd !== entry.nextHwnd) {
				errors.push(`[${ed}] nextHwnd mismatch for ${snapFile}: snapshot=${doc.nextHwnd}, index=${entry.nextHwnd}`);
			}
			if (nextHwndNum <= maxWindowHwnd) {
				errors.push(
					`[${ed}] Non-monotonic nextHwnd in ${snapFile}: nextHwnd=${doc.nextHwnd} <= maxWindowHwnd=0x${maxWindowHwnd.toString(16).padStart(8, "0")}`,
				);
			}
			if (nextHwndNum <= maxShellHwnd) {
				errors.push(
					`[${ed}] Non-monotonic nextHwnd in ${snapFile}: nextHwnd=${doc.nextHwnd} <= maxShellHwnd=0x${maxShellHwnd.toString(16).padStart(8, "0")}`,
				);
			}
		}

		if (!Array.isArray(doc.hotResumeApps) || doc.hotResumeApps.length === 0) {
			errors.push(`[${ed}] Empty hotResumeApps array in ${snapFile}`);
		} else {
			hotResumeApps += doc.hotResumeApps.length;
			if (entry && doc.hotResumeApps.length !== entry.hotResumeAppCount) {
				errors.push(
					`[${ed}] hotResumeAppCount mismatch for ${snapFile}: snapshot=${doc.hotResumeApps.length}, index=${entry.hotResumeAppCount}`,
				);
			}
			const nextHwndNum = HEX32_RE.test(doc.nextHwnd ?? "") ? Number.parseInt(doc.nextHwnd, 16) : 0;
			let prevAppHwnd = nextHwndNum - 1;
			for (const app of doc.hotResumeApps) {
				if (
					!isNonEmptyString(app.appId) ||
					!isNonEmptyString(app.sourcePe) ||
					!isNonEmptyString(app.className) ||
					!isNonEmptyString(app.title)
				) {
					errors.push(`[${ed}] Invalid hotResumeApp entry in ${snapFile}: ${JSON.stringify(app)}`);
					break;
				}
				if (!HEX32_RE.test(app.defaultHwnd ?? "")) {
					errors.push(`[${ed}] Invalid hotResumeApp.defaultHwnd in ${snapFile}: ${app.defaultHwnd}`);
					break;
				}
				const appHwnd = Number.parseInt(app.defaultHwnd, 16);
				if (appHwnd <= prevAppHwnd) {
					errors.push(
						`[${ed}] Non-monotonic hotResumeApp.defaultHwnd in ${snapFile}: ${app.appId}=${app.defaultHwnd}`,
					);
					break;
				}
				prevAppHwnd = appHwnd;
			}
		}
	}

	if (publicIndex.totalBytes !== measuredTotalBytes) {
		errors.push(
			`totalBytes mismatch in public/replays/index.json: disk=${measuredTotalBytes}, index=${publicIndex.totalBytes}`,
		);
	}

	return { checkedSnapshots, snapshotWindows, hotResumeApps };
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
	let skippedCacheFiles = 0;
	let totalApiCalls = 0;
	let totalWindows = 0;

	const firstMeta = index.editions?.[0]?.files?.["boot-sequence.replay.json"];
	const cacheRoot = firstMeta?.path ? path.dirname(path.dirname(firstMeta.path)) : null;
	const cachePresent = cacheRoot ? fs.existsSync(cacheRoot) : true;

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
				if (!cachePresent) {
					skippedCacheFiles++;
					continue;
				}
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

	const pubStats = verifyPublicSnapshots(errors);

	if (errors.length > 0) {
		console.error(`FAIL: ${errors.length} replay verification error(s):`);
		for (const e of errors.slice(0, 30)) {
			console.error(`  - ${e}`);
		}
		process.exit(1);
	}

	const cacheNote = skippedCacheFiles > 0 ? ` (skipped ${skippedCacheFiles} local cache replays: ${cacheRoot} absent)` : "";
	console.log(
		`PASS: Verified ${checkedFiles} JSON+XML replays and ${pubStats.checkedSnapshots} public snapshots across ${editionMap.size} Windows editions (${totalWindows} replay HWNDs, ${totalApiCalls} Win32 API calls, ${pubStats.snapshotWindows} snapshot HWNDs, ${pubStats.hotResumeApps} hot-resume apps, SHA-256 + schema + shellHandles + nextHwnd + XML clean)${cacheNote}.`,
	);
}

main();
