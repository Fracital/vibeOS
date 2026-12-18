#!/usr/bin/env -S node --experimental-transform-types
// Replaces all mock .TXT / .BAT / .CMD license/echo stubs in classic Windows
// VDS1 snapshots (win30, win31, win95, win98, winnt35, winnt4) with real
// executable launchers (.COM via port 0x51A for DOS/Win16/9x, Ring-3-safe
// Win32 GUI PE32 .EXE via CPUID 0x40000099 for NT 3.51 / NT 4.0) and updates
// Program Manager .GRP / Explorer .LNK references and RAM-cached copies.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { buildDosComLauncher, buildWin32ExeLauncher } = await import('../src/dos/hostLaunchStub.ts');
import { buildWin16AppForId } from './build-win16-apps.mjs';

const TARGETS = {
	win203:  { dataStart: 102, spc: 8,  mode: 'win16' },
	win30:   { dataStart: 190, spc: 4,  mode: 'win16' },
	win31:   { dataStart: 226, spc: 4,  mode: 'win16', fat1: 64, fat2: 129, allocStart: 12032 },
	win95:   { dataStart: 546, spc: 16, mode: 'exe', fat1: 64, fat2: 289, allocStart: 57350 },
	win98:   { dataStart: 396, spc: 16, mode: 'exe', fat1: 64, fat2: 214, allocStart: 38150 },
	winnt35: { dataStart: 400, spc: 8,  mode: 'exe' },
	winnt4:  { dataStart: 596, spc: 16, mode: 'exe' },
};

const DOS_COM_LAUNCHER_SIG = Buffer.from([
	0xbe, 0x0e, 0x01, 0xba, 0x1a, 0x05, 0xac, 0xee, 0x84, 0xc0, 0x75, 0xfa, 0xcd, 0x20,
]);

const APP_RULES = [
	[/antigrav/i, 'antigravity'],
	[/claude/i, 'claude'],
	[/vs[_ ]?code|visual studio code/i, 'vscode'],
	[/cursor/i, 'cursor'],
	[/opencode/i, 'opencode'],
	[/vesktop/i, 'vesktop'],
	[/prism/i, 'game-minecraft-launcher'],
	[/\bdoom\b/i, 'game-doom-win32'],
	[/winmine|minesweeper/i, 'win2k-winmine'],
	[/\bsol\b|solitaire/i, 'win2k-sol'],
	[/freecell/i, 'win2k-freecell'],
	[/mshearts|hearts/i, 'winxp-mshearts'],
	[/spider/i, 'winxp-spider'],
	[/pinball|3dpinbal/i, 'winxp-pinball'],
	[/cavestr|cavestor|cave[_ ]?story/i, 'vapp-cavestory'],
	[/freeciv/i, 'vapp-freeciv'],
	[/hover/i, 'vapp-hover'],
	[/skifree/i, 'vapp-skifree'],
	[/nethack/i, 'vapp-nethack'],
	[/bowep|entertainment pack/i, 'vapp-bowep'],
	[/msnzone|msngamin|gaming[_ ]?zone/i, 'vapp-msn-gaming-zone'],
	[/reversi/i, 'win2k-winmine'],
	[/k-?meleon|kmeleon/i, 'vapp-kmforwin2k'],
	[/iexplore|internet[_ ]?explorer|\binternet\b/i, 'browser'],
	[/lynx/i, 'vapp-lynx'],
	[/msimn|outlook/i, 'vapp-outlook-express'],
	[/msmsgs|msnmesse|messenger/i, 'vapp-messenger'],
	[/cchat|microsoft[_ ]?chat/i, 'vapp-microsoft-chat'],
	[/netmeet/i, 'vapp-netmeeting'],
	[/fpxpress|frontpag/i, 'vapp-frontpage-express'],
	[/atomicwb|atomicwe|atomic[_ ]?web/i, 'vapp-atomicweb'],
	[/atomicft|atomic[_ ]?ftp/i, 'vapp-atomicftp'],
	[/dev-?cpp|devc__/i, 'vapp-dev-cpp'],
	[/fasm|flat assembler/i, 'vapp-fasm'],
	[/idafree|ida[_ ]?free/i, 'vapp-idafree'],
	[/notepad\+\+|notepadp|notepa~1/i, 'vapp-notepadpp'],
	[/jasspa|microe/i, 'vapp-jasspa'],
	[/\bvfp\b|visual[_ ]?foxpro|visualfo/i, 'vapp-vfp'],
	[/picoxt/i, 'vapp-picoxt'],
	[/\bpce\b|pceemula|pce[_ ]?em/i, 'vapp-pce'],
	[/regedit|registry/i, 'win2k-regedit'],
	[/taskmgr|taskmana|task[_ ]?m/i, 'win2k-taskmgr'],
	[/mspaint|\bpaint\b/i, 'winxp-mspaint'],
	[/mplay32|media[_ ]?player|windowsm/i, 'winxp-mplay32'],
	[/audacity/i, 'vapp-audacity'],
	[/blender/i, 'vapp-blender'],
	[/inkscape/i, 'vapp-inkscape'],
	[/gimp/i, 'vapp-gimp'],
	[/milkytr/i, 'vapp-milkytracker'],
	[/winamp/i, 'vapp-winamp'],
	[/moviem|movie[_ ]?maker/i, 'vapp-movie-maker'],
	[/sndrec32|soundrec|sound[_ ]?recorder/i, 'vapp-sndrec32'],
	[/sndvol32|volumeco|volume[_ ]?control/i, 'winxp-sndvol32'],
	[/xaos/i, 'vapp-xaos'],
	[/winzip/i, 'vapp-winzip'],
	[/winrar/i, 'vapp-winrar'],
	[/cinebnch|cinebenc|cinebench/i, 'vapp-cinebench'],
	[/3dmark|madonion/i, 'vapp-madonion'],
	[/superpi|super[_ ]?pi/i, 'vapp-superpi'],
	[/foxit/i, 'vapp-foxit'],
	[/everyth/i, 'vapp-everything'],
	[/charmap|character[_ ]?map/i, 'winxp-charmap'],
	[/dxdiag|directx/i, 'winxp-dxdiag'],
	[/winver|aboutwin|about[_ ]?windows/i, 'winxp-winver'],
	[/wordpad/i, 'winxp-wordpad'],
	[/notepad/i, 'win2k-notepad'],
	[/calc/i, 'win2k-calc'],
	[/hypertrm|hyperterminal/i, 'vapp-hypertrm'],
	[/oracle[_ ]?java|\bjava\b/i, 'vapp-oracle-java'],
	[/netshow/i, 'vapp-netshow'],
	[/online/i, 'vapp-online-services'],
	[/photov|photo[_ ]?viewer/i, 'vapp-windows-photo-viewer'],
	[/\bplus\b|ms plus/i, 'vapp-plus'],
	[/realpl|realplayer/i, 'vapp-real'],
	[/sidebar|windowss/i, 'vapp-windows-sidebar'],
	[/winmail|windows[_ ]?mail/i, 'vapp-windows-mail'],
	[/\bcmd\b|command/i, 'winxp-cmd'],
	[/microsof/i, 'vapp-microsoft-chat'],
];

function resolveAppId(content, filename) {
	// Prefer content (e.g. "@echo Claude - vibeOS (Darcy Reed)" or "Internet Explorer\n===")
	// because 8.3 names like HYPERT~1 or C021 can be ambiguous.
	const head = content.slice(0, 160);
	for (const [re, id] of APP_RULES) {
		if (re.test(head)) return id;
	}
	if (filename) {
		for (const [re, id] of APP_RULES) {
			if (re.test(filename)) return id;
		}
	}
	return 'browser';
}

function lfnChecksum(shortName11) {
	let sum = 0;
	for (let i = 0; i < 11; i++) {
		sum = (((sum & 1) ? 0x80 : 0) + (sum >> 1) + shortName11[i]) & 0xff;
	}
	return sum;
}

// Replace ASCII pattern in-place in a Buffer, NUL-padding if replacement is shorter.
function replaceAsciiPatternInPlace(buf, regex, replacer) {
	const text = buf.toString('latin1');
	let count = 0;
	let match;
	regex.lastIndex = 0;
	while ((match = regex.exec(text)) !== null) {
		const orig = match[0];
		const rep = replacer(match);
		if (!rep || rep.length > orig.length) continue;
		const off = match.index;
		buf.write(rep, off, rep.length, 'latin1');
		if (rep.length < orig.length) {
			buf.fill(0, off + rep.length, off + orig.length);
		}
		count++;
	}
	return count;
}

// Replace UTF-16LE ASCII-range pattern in-place in a Buffer, NUL-padding if replacement is shorter.
// Scans both even (0) and odd (1) byte alignments because VDS1 RAM payload pages may not be 2-byte aligned.
function replaceUtf16PatternInPlace(buf, regex, replacer) {
	let count = 0;
	for (const align of [0, 1]) {
		const usableLen = (buf.length - align) & ~1;
		if (usableLen < 4) continue;
		const view = buf.subarray(align, align + usableLen);
		const text = view.toString('utf16le');
		regex.lastIndex = 0;
		let match;
		while ((match = regex.exec(text)) !== null) {
			const orig = match[0];
			const rep = replacer(match);
			if (!rep || rep.length > orig.length) continue;
			const byteOff = align + match.index * 2;
			const origBytes = orig.length * 2;
			const repBuf = Buffer.from(rep, 'utf16le');
			repBuf.copy(buf, byteOff);
			if (repBuf.length < origBytes) {
				buf.fill(0, byteOff + repBuf.length, byteOff + origBytes);
			}
			count++;
		}
	}
	return count;
}

// Replace UTF-16LE suffix like `.bat` -> `.com` or `.cmd` -> `.exe` (same length, case-preserving)
function replaceUtf16ExtensionInPlace(buf, fromExt, toExt) {
	const fromLo = Buffer.from('.' + fromExt.toLowerCase(), 'utf16le');
	const fromHi = Buffer.from('.' + fromExt.toUpperCase(), 'utf16le');
	const toLo = Buffer.from('.' + toExt.toLowerCase(), 'utf16le');
	const toHi = Buffer.from('.' + toExt.toUpperCase(), 'utf16le');
	let count = 0;
	for (const [needle, rep] of [[fromLo, toLo], [fromHi, toHi]]) {
		let idx = 0;
		while ((idx = buf.indexOf(needle, idx)) !== -1) {
			// Check context within 64 bytes before: must mention VIBEOS
			const ctxStart = Math.max(0, idx - 96);
			const ctx = buf.subarray(ctxStart, idx).toString('utf16le');
			if (/vibeos/i.test(ctx)) {
				rep.copy(buf, idx);
				count++;
			}
			idx += needle.length;
		}
	}
	return count;
}

// Update preceding FAT LFN entries when an 8.3 entry's extension changes (e.g. CMD -> EXE).
function patchPrecedingLfn(buf, entryOff, oldExt, newExt) {
	const newCsum = lfnChecksum(buf.subarray(entryOff, entryOff + 11));
	let o = entryOff - 32;
	while (o >= 0 && buf[o + 11] === 0x0f && buf[o] !== 0xe5) {
		buf[o + 13] = newCsum;
		// Also patch .oldExt -> .newExt in the 13 UTF-16LE chars of this LFN entry
		const charOffsets = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
		let chars = '';
		for (const co of charOffsets) {
			const code = buf.readUInt16LE(o + co);
			chars += code === 0 || code === 0xffff ? '\0' : String.fromCharCode(code);
		}
		const idx = chars.toLowerCase().indexOf('.' + oldExt.toLowerCase());
		if (idx !== -1 && idx + 4 <= charOffsets.length) {
			const isUpper = chars[idx + 1] === oldExt[0].toUpperCase();
			const rep = '.' + (isUpper ? newExt.toUpperCase() : newExt.toLowerCase());
			for (let i = 0; i < 4; i++) {
				buf.writeUInt16LE(rep.charCodeAt(i), o + charOffsets[idx + i]);
			}
		}
		if (buf[o] & 0x40) break; // last LFN entry
		o -= 32;
	}
}

function rebakeSnapshot(snap, cfg) {
	const snapPath = resolve(`public/vibedos-states/${snap}.vds.br`);
	const raw = zlib.brotliDecompressSync(readFileSync(snapPath));
	const metaLen = raw.readUInt32LE(8);
	const meta = JSON.parse(raw.subarray(12, 12 + metaLen).toString('utf8'));
	const payload = Buffer.from(raw.subarray(12 + metaLen));

	const dirty = new Map();
	for (const s of meta.ide.drives[0].deviceDirtySectors) {
		dirty.set(s.lba, Buffer.from(s.dataB64, 'base64'));
	}

	const targetExt = cfg.mode === 'com' ? 'COM' : 'EXE';
	const stubClusters = new Map(); // cluster -> { lba, appId, binBytes, oldExt }

	// 1. Identify every mock stub, legacy .COM launcher, or existing Win32 .EXE launcher in deviceDirtySectors
	for (const [lba, sec] of dirty) {
		if (lba < cfg.dataStart || (lba - cfg.dataStart) % cfg.spc !== 0) continue;
		const cl = (lba - cfg.dataStart) / cfg.spc + 2;
		if ((cfg.mode === 'exe' || cfg.mode === 'win16') && sec.subarray(0, DOS_COM_LAUNCHER_SIG.length).equals(DOS_COM_LAUNCHER_SIG)) {
			const nul = sec.indexOf(0, DOS_COM_LAUNCHER_SIG.length);
			if (nul > DOS_COM_LAUNCHER_SIG.length && nul < 160) {
				const appId = sec.subarray(DOS_COM_LAUNCHER_SIG.length, nul).toString('ascii');
				const binBytes = cfg.mode === 'win16' ? buildWin16AppForId(appId, snap) : buildWin32ExeLauncher(appId);
				stubClusters.set(cl, { lba, appId, binBytes, str: '', fromExisting: true });
				continue;
			}
		}
		// Recognize existing 1024-byte Win32 PE32 launcher (old layout appId at 0x220, new layout at 0x300)
		if (cfg.mode === 'exe' && sec[0] === 0x4d && sec[1] === 0x5a && sec[0x80] === 0x50 && sec[0x81] === 0x45) {
			const sec1 = dirty.get(lba + 1);
			if (sec1 && sec1[0x0a] === 0xb8 && sec1[0x0b] === 0x99 && sec1[0x0e] === 0x40) {
				const idOff = sec1[0x03] === 0x00 && sec1[0x04] === 0x11 ? 0x100 : 0x20;
				const nul = sec1.indexOf(0, idOff);
				if (nul > idOff && nul < idOff + 160) {
					const appId = sec1.subarray(idOff, nul).toString('ascii');
					const binBytes = buildWin32ExeLauncher(appId);
					stubClusters.set(cl, { lba, appId, binBytes, str: '', fromExisting: true });
					continue;
				}
			}
		}
		const str = sec.toString('latin1');
		const isTxt = str.includes('Registered to Darcy Reed');
		const isBat = str.startsWith('@echo') && str.includes('Darcy Reed');
		if (!isTxt && !isBat) continue;
		const appId = resolveAppId(str, '');
		const binBytes =
			cfg.mode === 'com'
				? buildDosComLauncher(appId)
				: cfg.mode === 'win16'
					? buildWin16AppForId(appId, snap)
					: buildWin32ExeLauncher(appId);
		stubClusters.set(cl, { lba, appId, binBytes, str, fromExisting: false });
	}

	// 1b. On Win95/98, relocate launcher files to fresh high FAT16 clusters so VCACHE
	// never serves stale 512-byte cached @echo stub sectors from RAM.
	if (cfg.allocStart && cfg.fat1 && cfg.fat2) {
		let nextCl = cfg.allocStart;
		const markFat = (cl) => {
			const secIdx = Math.floor(cl / 256);
			const off = (cl % 256) * 2;
			for (const fatBase of [cfg.fat1, cfg.fat2]) {
				const lba = fatBase + secIdx;
				let sec = dirty.get(lba);
				if (!sec) {
					sec = Buffer.alloc(512);
					dirty.set(lba, sec);
				}
				sec.writeUInt16LE(0xffff, off);
			}
		};
		for (const [oldCl, info] of stubClusters) {
			if (oldCl >= cfg.allocStart) {
				info.targetCl = oldCl;
				info.targetLba = info.lba;
				markFat(oldCl);
			} else {
				const newCl = nextCl++;
				info.targetCl = newCl;
				info.targetLba = cfg.dataStart + (newCl - 2) * cfg.spc;
				markFat(newCl);
			}
		}
	} else {
		for (const [oldCl, info] of stubClusters) {
			info.targetCl = oldCl;
			info.targetLba = info.lba;
		}
	}

	// 2. Patch FAT16 directory entries in deviceDirtySectors AND in VDS1 RAM payload (including unaligned VCACHE pages)
	let dirPatchedDisk = 0;
	let dirPatchedRam = 0;
	const stubShortNames = new Map(); // 8-byte short name -> { cl, info }
	const patchDirEntry = (buf, o, isDisk) => {
		const f = buf[o];
		if (f === 0 || f === 0xe5) return;
		const attr = buf[o + 11];
		if (attr === 0x0f || (attr & 0x18)) return;
		const ext = buf.subarray(o + 8, o + 11).toString('ascii');
		if (ext !== 'TXT' && ext !== 'BAT' && ext !== 'CMD' && !((cfg.mode === 'exe' || cfg.mode === 'win16') && (ext === 'COM' || ext === 'EXE'))) return;
		const cl = buf.readUInt16LE(o + 26);
		const info = stubClusters.get(cl);
		if (!info) return;
		const size = buf.readUInt32LE(o + 28);
		// Sanity check: mock stubs, DOS .COM launchers, and Win16/Win32 launchers are <= 4096 bytes
		if (size === 0 || size > 4096) return;
		const short8 = buf.subarray(o, o + 8).toString('ascii');
		if (isDisk) {
			stubShortNames.set(short8, { cl, info });
		}
		// Re-resolve with filename if needed (only for mock stubs; existing launchers already hold exact appId)
		if (!info.fromExisting) {
			const fname = short8.trim();
			const refinedId = resolveAppId(info.str, fname);
			if (refinedId !== info.appId) {
				info.appId = refinedId;
				info.binBytes =
					cfg.mode === 'com'
						? buildDosComLauncher(refinedId)
						: cfg.mode === 'win16'
							? buildWin16AppForId(refinedId, snap)
							: buildWin32ExeLauncher(refinedId);
			}
		}
		buf.write(targetExt, o + 8, 3, 'ascii');
		buf.writeUInt16LE(info.targetCl, o + 26);
		buf.writeUInt32LE(info.binBytes.length, o + 28);
		if (ext !== targetExt) {
			patchPrecedingLfn(buf, o, ext, targetExt);
		}
		if (isDisk) dirPatchedDisk++;
		else dirPatchedRam++;
	};

	for (const [, sec] of dirty) {
		for (let o = 0; o + 32 <= sec.length; o += 32) {
			patchDirEntry(sec, o, true);
		}
	}
	// Scan VDS1 RAM payload at ANY alignment for every stub 8.3 short name (Win95/98 VCACHE pages are not 32-byte aligned in payload)
	for (const [short8] of stubShortNames) {
		const needle = Buffer.from(short8, 'ascii');
		let idx = 0;
		while ((idx = payload.indexOf(needle, idx)) !== -1) {
			if (idx + 32 <= payload.length) {
				patchDirEntry(payload, idx, false);
			}
			idx += 8;
		}
	}

	// On NT4, FastFAT CcCache holds unaligned 4 KiB pages in VDS1 payload; patch C0XX    CMD -> C0XX    EXE directly.
	if (snap === 'winnt4') {
		const reC = /C\d{3}    CMD/g;
		const pText = payload.toString('latin1');
		let m;
		while ((m = reC.exec(pText)) !== null) {
			const o = m.index;
			if (o + 32 > payload.length) continue;
			const size = payload.readUInt32LE(o + 28);
			if (size === 0 || size > 1024) continue;
			payload.write('EXE', o + 8, 3, 'ascii');
			payload.writeUInt32LE(1024, o + 28);
			patchPrecedingLfn(payload, o, 'CMD', 'EXE');
			dirPatchedRam++;
		}
	}

	// 3. Overwrite target cluster sectors with real .COM / .EXE binaries
	let sectorsReplaced = 0;
	for (const [, info] of stubClusters) {
		const bin = info.binBytes;
		const numSec = Math.ceil(bin.length / 512);
		for (let i = 0; i < numSec; i++) {
			const sec = Buffer.alloc(512);
			sec.set(bin.subarray(i * 512, Math.min(bin.length, (i + 1) * 512)), 0);
			dirty.set(info.targetLba + i, sec);
		}
		sectorsReplaced++;
	}

	// 4. Patch Program Manager .GRP and Explorer .LNK references in BOTH disk dirty sectors and RAM payload.
	// Concatenate contiguous dirty sector runs so paths straddling 512-byte sector boundaries are patched too.
	let refsPatched = 0;
	const patchRefs = (buf) => {
		// Win3.0 / Win3.1 / NT3.51 Program Manager (ASCII):
		// "C:\WINDOWS\NOTEPAD.EXE C:\VIBEOS\DOCS\FOO.TXT" (or previously half-patched ".EXE"/".COM")
		// -> "C:\VIBEOS\DOCS\FOO.COM" (or .EXE), NUL-padded
		refsPatched += replaceAsciiPatternInPlace(
			buf,
			/(?:C:\\(?:WINDOWS|WINNT35|WINNT)\\)?NOTEPAD\.EXE\s+(C:\\VIBEOS\\DOCS\\[A-Za-z0-9_~!-]+)\.(TXT|EXE|COM)/gi,
			(m) => `${m[1]}.${targetExt}`
		);
		// NT 3.51 Program Manager stores group items in the NT registry hive (hbin) as UTF-16LE:
		// "C:\WINNT35\NOTEPAD.EXE C:\VIBEOS\DOCS\CLAUDE.TXT" (or ".EXE") -> "C:\VIBEOS\DOCS\CLAUDE.EXE"
		refsPatched += replaceUtf16PatternInPlace(
			buf,
			/(?:C:\\(?:WINDOWS|WINNT35|WINNT)\\)?NOTEPAD\.EXE\s+(C:\\VIBEOS\\DOCS\\[A-Za-z0-9_~!-]+)\.(TXT|EXE|COM)/gi,
			(m) => `${m[1]}.${targetExt}`
		);
		// C:\VIBEOS\FOO.BAT / .CMD / .TXT / .COM -> C:\VIBEOS\FOO.COM (or .EXE)
		refsPatched += replaceAsciiPatternInPlace(
			buf,
			/(C:\\VIBEOS\\(?:[A-Za-z0-9_~!-]+\\)?[A-Za-z0-9_~!-]+)\.(BAT|CMD|TXT|COM)/gi,
			(m) => {
				const ext = m[2];
				if (ext.toUpperCase() === targetExt) return null;
				const repExt = ext === ext.toLowerCase() ? targetExt.toLowerCase() : targetExt;
				return `${m[1]}.${repExt}`;
			}
		);
		// UTF-16LE .bat / .cmd / .txt / .com paths under VIBEOS
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'bat', targetExt);
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'cmd', targetExt);
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'txt', targetExt);
		if (targetExt !== 'COM') {
			refsPatched += replaceUtf16ExtensionInPlace(buf, 'com', targetExt);
		}
	};

	const sortedLbas = [...dirty.keys()].sort((a, b) => a - b);
	let runIdx = 0;
	while (runIdx < sortedLbas.length) {
		let endIdx = runIdx;
		while (endIdx + 1 < sortedLbas.length && sortedLbas[endIdx + 1] === sortedLbas[endIdx] + 1) {
			endIdx++;
		}
		if (endIdx === runIdx) {
			patchRefs(dirty.get(sortedLbas[runIdx]));
		} else {
			const runSlices = [];
			for (let i = runIdx; i <= endIdx; i++) runSlices.push(dirty.get(sortedLbas[i]));
			const runBuf = Buffer.concat(runSlices);
			patchRefs(runBuf);
			for (let i = runIdx; i <= endIdx; i++) {
				const off = (i - runIdx) * 512;
				dirty.set(sortedLbas[i], Buffer.from(runBuf.subarray(off, off + 512)));
			}
		}
		runIdx = endIdx + 1;
	}
	patchRefs(payload);

	// 5. Scrub any lingering RAM-cached copies of mock stub text so zero mock license strings remain
	const scrubNeedles = [
		'vibeOS Suite - Registered to Darcy Reed',
	];
	let ramScrubbed = 0;
	for (const needle of scrubNeedles) {
		const nb = Buffer.from(needle, 'latin1');
		let idx = 0;
		while ((idx = payload.indexOf(nb, idx)) !== -1) {
			payload.fill(0, idx, idx + nb.length);
			idx += nb.length;
			ramScrubbed++;
		}
	}

	// 6. Rebuild VDS1 buffer and recompress with Brotli
	meta.ide.drives[0].deviceDirtySectors = [...dirty.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([lba, sec]) => ({ lba, dataB64: sec.toString('base64') }));

	const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
	const header = Buffer.alloc(12);
	header.write('VDS1', 0, 4, 'ascii');
	header.writeUInt32LE(1, 4);
	header.writeUInt32LE(metaBuf.length, 8);
	const outVds = Buffer.concat([header, metaBuf, payload]);
	const compressed = zlib.brotliCompressSync(outVds, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
	});
	writeFileSync(snapPath, compressed);
	console.log(
		`${snap.padEnd(8)} stubs=${sectorsReplaced} dirDisk=${dirPatchedDisk} dirRam=${dirPatchedRam} refs=${refsPatched} ramScrub=${ramScrubbed} size=${compressed.length}`
	);
}

const requested = process.argv.slice(2);
for (const [snap, cfg] of Object.entries(TARGETS)) {
	if (requested.length > 0 && !requested.includes(snap)) continue;
	rebakeSnapshot(snap, cfg);
}
