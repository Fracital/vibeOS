/**
 * Per-edition Windows Boot & Interactive Replay Oracle for TypeScript dev/runtime checks.
 *
 * Loads and validates the JSON/XML replay artifacts produced by
 * `tooling/generate-windows-replays.mjs` and `replays/index.json`, and checks
 * live vibeDOS HWND allocation order, taskbar/titlebar metrics, and Win32 API
 * call sequences against the per-edition baseline.
 */

export interface ReplayViewport {
	width: number;
	height: number;
	dpi: number;
}

export interface ReplayEditionMeta {
	id: string;
	name: string;
	family: string;
	version: string;
	build: number;
	arch?: string;
	themeName: string;
	dwmEnabled: boolean;
	uxthemeEnabled?: boolean;
	fontFamily?: string;
	taskbarHeight?: number;
	titlebarHeight?: number;
	viewport?: ReplayViewport;
}

export interface ReplayWindowRecord {
	hwnd: string;
	order: number;
	className: string;
	title: string;
	parentHwnd: string;
	pid: number;
	tid: number;
	x: number;
	y: number;
	w: number;
	h: number;
	style: string;
	exStyle: string;
	createdAtMs: number;
}

export interface ReplayApiCall {
	seq: number;
	tMs: number;
	stageId?: string;
	scenarioId?: string;
	dll: string;
	api: string;
	hwnd: string;
	result: string;
	args?: Record<string, unknown>;
}

export interface ReplayStage {
	id: string;
	process: string;
	pid: number;
	tid: number;
	description: string;
	startMs: number;
	endMs: number;
	apiCallRange: [number, number];
	keyframeCount: number;
}

export interface WindowsBootReplay {
	schemaVersion: string;
	replayType: "boot-sequence";
	edition: ReplayEditionMeta;
	summary: {
		totalDurationMs: number;
		stageCount: number;
		windowCount: number;
		apiCallCount: number;
		keyframeCount: number;
		nextHwnd: string;
	};
	shellHandles: Record<string, string>;
	stages: ReplayStage[];
	windows: ReplayWindowRecord[];
	apiCalls: ReplayApiCall[];
}

export interface WindowsInteractiveReplay {
	schemaVersion: string;
	replayType: "interactive-session";
	edition: ReplayEditionMeta;
	summary: {
		totalDurationMs: number;
		scenarioCount?: number;
		windowCount: number;
		apiCallCount: number;
		eventCount?: number;
		keyframeCount: number;
		nextHwnd?: string;
	};
	scenarios: Array<{
		id: string;
		name?: string;
		startMs: number;
		endMs: number;
		apiCallRange?: [number, number];
	}>;
	windows: ReplayWindowRecord[];
	apiCalls: ReplayApiCall[];
}

export type WindowsReplayDocument = WindowsBootReplay | WindowsInteractiveReplay;

export interface ReplayDriftFinding {
	severity: "error" | "warn";
	code:
		| "WRONG_HWND_ORDER"
		| "WRONG_API_ORDER"
		| "MISSING_BOOT_STAGE"
		| "METRIC_DRIFT"
		| "NON_MONOTONIC_TIME"
		| "SCHEMA_INVALID";
	edition: string;
	detail: string;
}

export interface LiveSessionTraceSample {
	edition: string;
	taskbarHeight?: number;
	titlebarHeight?: number;
	hwndClasses?: string[];
	apiCalls?: Array<{ dll: string; api: string }>;
}

export const REQUIRED_BOOT_STAGES: readonly string[] = [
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

export const REQUIRED_INTERACTIVE_SCENARIOS: readonly string[] = [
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

/**
 * Parse and validate a boot or interactive replay JSON document.
 */
export function validateReplayDocument(doc: WindowsReplayDocument): ReplayDriftFinding[] {
	const findings: ReplayDriftFinding[] = [];
	const edition = doc?.edition?.id ?? "unknown";

	if (!doc || doc.schemaVersion !== "1.0.0") {
		findings.push({
			severity: "error",
			code: "SCHEMA_INVALID",
			edition,
			detail: `Unexpected schemaVersion: ${String(doc?.schemaVersion)}`,
		});
		return findings;
	}

	if (!Array.isArray(doc.windows) || doc.windows.length === 0) {
		findings.push({
			severity: "error",
			code: "SCHEMA_INVALID",
			edition,
			detail: "Replay contains no window records",
		});
	} else {
		let prevOrder = 0;
		let prevHwndNum = 0;
		for (const w of doc.windows) {
			const hwndNum = Number.parseInt(w.hwnd, 16);
			if (w.order <= prevOrder || !Number.isFinite(hwndNum) || hwndNum <= prevHwndNum) {
				findings.push({
					severity: "error",
					code: "WRONG_HWND_ORDER",
					edition,
					detail: `Non-monotonic HWND allocation at order=${w.order} hwnd=${w.hwnd} (prev=${prevHwndNum.toString(16)})`,
				});
			}
			prevOrder = w.order;
			prevHwndNum = hwndNum;
		}
	}

	if (!Array.isArray(doc.apiCalls) || doc.apiCalls.length === 0) {
		findings.push({
			severity: "error",
			code: "SCHEMA_INVALID",
			edition,
			detail: "Replay contains no Win32 API calls",
		});
	} else {
		let prevSeq: number | null = null;
		let prevT = -1;
		for (const c of doc.apiCalls) {
			if ((prevSeq !== null && c.seq !== prevSeq + 1) || c.seq < 1) {
				findings.push({
					severity: "error",
					code: "WRONG_API_ORDER",
					edition,
					detail: `API call sequence gap: expected ${(prevSeq ?? 0) + 1}, got ${c.seq} (${c.dll}!${c.api})`,
				});
			}
			if (c.tMs < prevT) {
				findings.push({
					severity: "error",
					code: "NON_MONOTONIC_TIME",
					edition,
					detail: `API call timestamp regressed at seq=${c.seq}: ${c.tMs}ms < ${prevT}ms`,
				});
			}
			prevSeq = c.seq;
			prevT = c.tMs;
		}
	}

	if (doc.replayType === "boot-sequence") {
		const stageIds = new Set(doc.stages.map((s) => s.id));
		for (const req of REQUIRED_BOOT_STAGES) {
			if (!stageIds.has(req)) {
				findings.push({
					severity: "error",
					code: "MISSING_BOOT_STAGE",
					edition,
					detail: `Missing required boot stage "${req}"`,
				});
			}
		}
	}

	return findings;
}

/**
 * Compare a live vibeDOS session trace sample against a canonical boot replay.
 * Returns zero findings when metrics, HWND class order, and API call prefix match.
 */
export function verifyLiveSessionAgainstReplay(
	replay: WindowsBootReplay,
	sample: LiveSessionTraceSample,
): ReplayDriftFinding[] {
	const findings: ReplayDriftFinding[] = [];
	const edition = replay.edition.id;

	if (
		typeof sample.taskbarHeight === "number" &&
		typeof replay.edition.taskbarHeight === "number" &&
		Math.abs(sample.taskbarHeight - replay.edition.taskbarHeight) > 1
	) {
		findings.push({
			severity: "error",
			code: "METRIC_DRIFT",
			edition,
			detail: `Taskbar height drift: live=${sample.taskbarHeight}px vs replay=${replay.edition.taskbarHeight}px`,
		});
	}

	if (
		typeof sample.titlebarHeight === "number" &&
		typeof replay.edition.titlebarHeight === "number" &&
		Math.abs(sample.titlebarHeight - replay.edition.titlebarHeight) > 1
	) {
		findings.push({
			severity: "error",
			code: "METRIC_DRIFT",
			edition,
			detail: `Titlebar height drift: live=${sample.titlebarHeight}px vs replay=${replay.edition.titlebarHeight}px`,
		});
	}

	if (Array.isArray(sample.hwndClasses) && sample.hwndClasses.length > 0) {
		const expected = replay.windows.map((w) => w.className);
		const limit = Math.min(sample.hwndClasses.length, expected.length);
		for (let i = 0; i < limit; i++) {
			if (sample.hwndClasses[i] !== expected[i]) {
				findings.push({
					severity: "error",
					code: "WRONG_HWND_ORDER",
					edition,
					detail: `HWND class mismatch at index ${i}: live="${sample.hwndClasses[i]}" vs replay="${expected[i]}"`,
				});
				break;
			}
		}
	}

	if (Array.isArray(sample.apiCalls) && sample.apiCalls.length > 0) {
		const expected = replay.apiCalls;
		const limit = Math.min(sample.apiCalls.length, expected.length);
		for (let i = 0; i < limit; i++) {
			const liveCall = sample.apiCalls[i];
			const expCall = expected[i];
			if (liveCall.dll !== expCall.dll || liveCall.api !== expCall.api) {
				findings.push({
					severity: "error",
					code: "WRONG_API_ORDER",
					edition,
					detail: `API call mismatch at seq ${i + 1}: live=${liveCall.dll}!${liveCall.api} vs replay=${expCall.dll}!${expCall.api}`,
				});
				break;
			}
		}
	}

	return findings;
}

/**
 * Lightweight XML well-formedness & root tag check for `.replay.xml` files.
 */
export function verifyReplayXmlHeader(xmlText: string, expectedEdition: string, expectedType: string): boolean {
	if (!xmlText.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
		return false;
	}
	if (!xmlText.includes(`<vibeosReplay schemaVersion="1.0.0" replayType="${expectedType}" edition="${expectedEdition}">`)) {
		return false;
	}
	if (!xmlText.trimEnd().endsWith("</vibeosReplay>")) {
		return false;
	}
	return xmlText.includes("<windows ") && xmlText.includes("<apiCalls ");
}
