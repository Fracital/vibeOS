#!/usr/bin/env node
/**
 * Build helper for tooling/vibe_desktop_sync.c and VIBE_SYNC.INI generator.
 *
 * Compiles to /home/dev/.cache/vibebox/ephemeral/vibe_desktop_sync.exe by default
 * so no generated PE32 binary is committed into the git tree.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SOURCE = resolve(__dirname, "vibe_desktop_sync.c");
export const DEFAULT_OUTPUT = "/home/dev/.cache/vibebox/ephemeral/vibe_desktop_sync.exe";
export const MAX_ICON_ITEMS = 128;

export function sanitizeIniValue(value) {
	if (value === undefined || value === null) return "";
	return String(value).replace(/[\r\n]+/g, " ").trim();
}

/**
 * Generate a VIBE_SYNC.INI payload for the Win32 pre-explorer helper.
 */
export function generateVibeSyncIni({ display, clock, icons } = {}) {
	const lines = [];

	if (display && (display.width || display.height || display.bpp)) {
		lines.push("[display]");
		if (display.width) lines.push(`width=${Math.trunc(display.width)}`);
		if (display.height) lines.push(`height=${Math.trunc(display.height)}`);
		if (display.bpp) lines.push(`bpp=${Math.trunc(display.bpp)}`);
		lines.push("");
	}

	if (clock && clock.unixUtcMs !== undefined && clock.unixUtcMs !== null) {
		const ms = BigInt(clock.unixUtcMs);
		if (ms > 0n) {
			lines.push("[clock]");
			lines.push(`unix_utc_ms=${ms.toString()}`);
			lines.push("");
		}
	}

	if (Array.isArray(icons) && icons.length > 0) {
		const capped = icons.slice(0, MAX_ICON_ITEMS);
		lines.push("[icons]");
		lines.push(`count=${capped.length}`);
		for (let i = 0; i < capped.length; i++) {
			const it = capped[i];
			lines.push(`item_${i}_name=${sanitizeIniValue(it.name)}`);
			lines.push(`item_${i}_target=${sanitizeIniValue(it.target)}`);
			if (it.args) lines.push(`item_${i}_args=${sanitizeIniValue(it.args)}`);
			if (it.icon) {
				const iconStr =
					it.iconIndex !== undefined && it.iconIndex !== null
						? `${sanitizeIniValue(it.icon)},${Math.trunc(it.iconIndex)}`
						: sanitizeIniValue(it.icon);
				lines.push(`item_${i}_icon=${iconStr}`);
			}
			if (it.workdir) lines.push(`item_${i}_workdir=${sanitizeIniValue(it.workdir)}`);
		}
		lines.push("");
	}

	return lines.join("\r\n");
}

export function buildDesktopSync({
	source = DEFAULT_SOURCE,
	output = DEFAULT_OUTPUT,
	compiler = "i686-w64-mingw32-gcc",
} = {}) {
	mkdirSync(dirname(output), { recursive: true });
	const args = [
		"-O2",
		"-Wall",
		"-Wextra",
		"-Werror",
		"-s",
		"-mwindows",
		source,
		"-o",
		output,
		"-lole32",
		"-lshell32",
	];
	execFileSync(compiler, args, { stdio: "inherit" });
	const data = readFileSync(output);
	const size = statSync(output).size;
	const sha256 = createHash("sha256").update(data).digest("hex");
	return { output, size, sha256, args };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const outArg = process.argv[2] || DEFAULT_OUTPUT;
	const res = buildDesktopSync({ output: outArg });
	console.log(`Built ${res.output} (${res.size} bytes, sha256=${res.sha256})`);
}
