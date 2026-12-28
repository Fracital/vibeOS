import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
	buildDesktopSync,
	DEFAULT_OUTPUT,
	generateVibeSyncIni,
	MAX_ICON_ITEMS,
	sanitizeIniValue,
} from "./build-desktop-sync.mjs";

/**
 * Mirror of unix_ms_to_systemtime() in tooling/vibe_desktop_sync.c
 * using Howard Hinnant's civil_from_days algorithm.
 */
function unixMsToSystemTime(unixMs) {
	const ms = BigInt(unixMs);
	if (ms <= 0n) return null;
	const totalSec = ms / 1000n;
	const days = totalSec / 86400n;
	const remSec = totalSec % 86400n;
	const dow = (days + 4n) % 7n;

	const z = days + 719468n;
	const era = (z >= 0n ? z : z - 146096n) / 146097n;
	const doe = z - era * 146097n;
	const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
	let y = yoe + era * 400n;
	const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
	const mp = (5n * doy + 2n) / 153n;
	const d = doy - (153n * mp + 2n) / 5n + 1n;
	const m = mp + (mp < 10n ? 3n : -9n);
	if (m <= 2n) y += 1n;

	if (y < 1601n || y > 30827n) return null;
	return {
		year: Number(y),
		month: Number(m),
		day: Number(d),
		dayOfWeek: Number(dow),
		hour: Number(remSec / 3600n),
		minute: Number((remSec % 3600n) / 60n),
		second: Number(remSec % 60n),
		milliseconds: Number(ms % 1000n),
	};
}

test("unix_ms_to_systemtime matches Date.UTC across leap years and boundaries", () => {
	const samples = [
		1n, // 1970-01-01T00:00:00.001Z
		951782400000n, // 2000-02-29T00:00:00.000Z (leap day, div by 400)
		951868799999n, // 2000-02-29T23:59:59.999Z
		1709164800123n, // 2024-02-29T00:00:00.123Z
		1766934063456n, // 2025-12-28T15:01:03.456Z
		4102444800000n, // 2100-01-01T00:00:00.000Z (non-leap century)
	];
	for (const ms of samples) {
		const got = unixMsToSystemTime(ms);
		const d = new Date(Number(ms));
		assert.deepEqual(got, {
			year: d.getUTCFullYear(),
			month: d.getUTCMonth() + 1,
			day: d.getUTCDate(),
			dayOfWeek: d.getUTCDay(),
			hour: d.getUTCHours(),
			minute: d.getUTCMinutes(),
			second: d.getUTCSeconds(),
			milliseconds: d.getUTCMilliseconds(),
		});
	}
	assert.equal(unixMsToSystemTime(0n), null);
});

test("generateVibeSyncIni emits CRLF sections, sanitizes newlines, and caps icon count", () => {
	assert.equal(sanitizeIniValue(" foo\r\nbar\nbaz "), "foo bar baz");

	const ini = generateVibeSyncIni({
		display: { width: 1280, height: 720, bpp: 32 },
		clock: { unixUtcMs: 1766934063456n },
		icons: [
			{
				name: "Hello\r\nWorld",
				target: "C:\\VIBEOS\\app.exe",
				args: "--fast",
				icon: "C:\\VIBEOS\\app.exe",
				iconIndex: 2,
				workdir: "C:\\VIBEOS",
			},
		],
	});
	assert.match(ini, /\[display\]\r\nwidth=1280\r\nheight=720\r\nbpp=32\r\n/);
	assert.match(ini, /\[clock\]\r\nunix_utc_ms=1766934063456\r\n/);
	assert.match(ini, /item_0_name=Hello World\r\n/);
	assert.match(ini, /item_0_icon=C:\\VIBEOS\\app\.exe,2\r\n/);

	const manyIcons = Array.from({ length: MAX_ICON_ITEMS + 20 }, (_, i) => ({
		name: `App ${i}`,
		target: `C:\\A${i}.EXE`,
	}));
	const cappedIni = generateVibeSyncIni({ icons: manyIcons });
	assert.match(cappedIni, new RegExp(`count=${MAX_ICON_ITEMS}\\r\\n`));
	assert.doesNotMatch(cappedIni, new RegExp(`item_${MAX_ICON_ITEMS}_name=`));
});

test("vibe_desktop_sync.c compiles cleanly to a valid PE32 i386 binary", () => {
	const res = buildDesktopSync({ output: DEFAULT_OUTPUT });
	assert.ok(res.size > 0);
	const buf = readFileSync(res.output);
	assert.equal(buf[0], 0x4d); // 'M'
	assert.equal(buf[1], 0x5a); // 'Z'
	const peOffset = buf.readUInt32LE(0x3c);
	assert.equal(buf.toString("ascii", peOffset, peOffset + 4), "PE\0\0");
	const machine = buf.readUInt16LE(peOffset + 4);
	assert.equal(machine, 0x014c); // IMAGE_FILE_MACHINE_I386
	const optMagic = buf.readUInt16LE(peOffset + 24);
	assert.equal(optMagic, 0x010b); // PE32
});
