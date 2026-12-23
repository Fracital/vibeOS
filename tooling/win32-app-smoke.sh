#!/usr/bin/env bash
# Automated smoke-test gate for all staged bundled Win32 apps in vibeOS.
# Runs `vibebox app smoke-test` using the existing release binary (never runs
# npm or cargo), prints a single pass/fail summary table, cleans up ephemeral
# PNGs created by the run, and exits non-zero on any failure.

set -euo pipefail

APPS="all"
KEEP_PNGS=0

while [ "$#" -gt 0 ]; do
	case "$1" in
		--apps)
			APPS="${2:?--apps requires a value (comma-separated IDs or 'all')}"
			shift 2
			;;
		--keep-pngs)
			KEEP_PNGS=1
			shift
			;;
		-h|--help)
			cat <<'EOF'
Usage: tooling/win32-app-smoke.sh [--apps A,B|all] [--keep-pngs]

Runs `vibebox app smoke-test` across every staged bundled Win32 app (or the
comma-separated IDs given to --apps), prints a single pass/fail table, deletes
ephemeral PNGs created by the run, and exits non-zero on any failure.
EOF
			exit 0
			;;
		*)
			echo "error: unknown argument: $1" >&2
			exit 2
			;;
	esac
done

resolve_vibebox() {
	if [ -n "${VIBEBOX_BIN:-}" ] && [ -x "${VIBEBOX_BIN}" ]; then
		printf '%s\n' "${VIBEBOX_BIN}"
		return 0
	fi
	if [ -x "/home/dev/.cache/vibeos-cargo-target/release/vibebox" ]; then
		printf '%s\n' "/home/dev/.cache/vibeos-cargo-target/release/vibebox"
		return 0
	fi
	if [ -x "/home/dev/.local/bin/vibebox" ]; then
		printf '%s\n' "/home/dev/.local/bin/vibebox"
		return 0
	fi
	if command -v vibebox >/dev/null 2>&1; then
		command -v vibebox
		return 0
	fi
	echo "error: vibebox binary not found (checked VIBEBOX_BIN, /home/dev/.cache/vibeos-cargo-target/release/vibebox, /home/dev/.local/bin/vibebox, PATH)" >&2
	exit 127
}

VIBEBOX="$(resolve_vibebox)"
echo "vibebox binary: ${VIBEBOX}"

set +e
RAW_JSON="$("${VIBEBOX}" app smoke-test --apps "${APPS}")"
SMOKE_RC=$?
set -e

if [ -z "${RAW_JSON}" ]; then
	echo "error: vibebox app smoke-test produced no output (exit ${SMOKE_RC})" >&2
	exit 1
fi

printf '%s' "${RAW_JSON}" | node -e '
const fs = require("node:fs");
const keepPngs = process.argv[1] === "1";
const smokeRc = Number(process.argv[2]);

let data;
try {
	data = JSON.parse(fs.readFileSync(0, "utf8"));
} catch (err) {
	console.error("error: failed to parse JSON from vibebox app smoke-test:", err.message);
	process.exit(1);
}

const menu = data.menu ?? {};
const results = Array.isArray(data.results) ? data.results : [];

const menuStatus = menu.ok ? "PASS" : "FAIL";
const missingIcons = Array.isArray(menu.missing_icons) ? menu.missing_icons.length : 0;
const dupIcons = Array.isArray(menu.duplicate_icons) ? menu.duplicate_icons.length : 0;
console.log(
	`verify-menu: ${menuStatus} (games=${menu.total_games ?? 0}, unique_icons=${menu.unique_icons ?? 0}, missing_icons=${missingIcons}, duplicate_icons=${dupIcons})`
);

const rows = results.map((r) => {
	const imp = r.import_stats ?? {};
	const impStr = `${imp.guest ?? 0}/${imp.guestMissing ?? 0}/${imp.hle ?? 0}/${imp.stub ?? 0}/${imp.unknownDll ?? 0}`;
	const fb = r.framebuffer ? `${r.framebuffer.width}x${r.framebuffer.height}` : "-";
	const wins = Array.isArray(r.windows) ? String(r.windows.length) : "0";
	const mods = Array.isArray(r.loaded_modules) ? String(r.loaded_modules.length) : "0";
	const errText = r.error ? String(r.error).replace(/\s+/g, " ") : "-";
	return {
		app: String(r.app_id ?? "?"),
		status: r.ok ? "PASS" : "FAIL",
		exit: r.exit_code === null || r.exit_code === undefined ? "-" : String(r.exit_code),
		insns: Number(r.instructions ?? 0).toLocaleString("en-US"),
		mips: typeof r.mips === "number" ? r.mips.toFixed(2) : "-",
		mods,
		imports: impStr,
		wins,
		fb,
		error: errText,
	};
});

const headers = [
	["app", "APP_ID"],
	["status", "STATUS"],
	["exit", "EXIT"],
	["insns", "INSTRUCTIONS"],
	["mips", "MIPS"],
	["mods", "MODS"],
	["imports", "IMPORTS(g/gm/h/s/u)"],
	["wins", "WINS"],
	["fb", "FRAMEBUFFER"],
	["error", "ERROR"],
];

const widths = headers.map(([key, label]) =>
	Math.max(label.length, ...rows.map((row) => row[key].length))
);

const fmtRow = (vals) =>
	vals.map((v, i) => v.padEnd(widths[i])).join("  ");

console.log("");
console.log(fmtRow(headers.map(([, label]) => label)));
console.log(widths.map((w) => "-".repeat(w)).join("  "));
for (const row of rows) {
	console.log(fmtRow(headers.map(([key]) => row[key])));
}

let removedPngs = 0;
if (!keepPngs) {
	for (const r of results) {
		if (r.screenshot_path && fs.existsSync(r.screenshot_path)) {
			try {
				fs.unlinkSync(r.screenshot_path);
				removedPngs++;
			} catch (err) {
				console.error(`warning: failed to remove ${r.screenshot_path}: ${err.message}`);
			}
		}
	}
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log("");
console.log(
	`summary: ${passed}/${results.length} apps passed, ${failed} failed (cleaned ${removedPngs} ephemeral PNGs)`
);

const allOk = Boolean(data.ok) && Boolean(menu.ok) && failed === 0 && smokeRc === 0;
process.exit(allOk ? 0 : 1);
' "${KEEP_PNGS}" "${SMOKE_RC}"
