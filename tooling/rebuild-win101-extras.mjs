#!/usr/bin/env -S node --experimental-transform-types
// Rebuilds public/vibedos-disks/win101-extras.manifest.json and
// public/vibedos-disks/win101-extras.img with real Win16 NE GUI executables
// and native Win 1.01 .EXE binaries (zero .COM stubs, zero mock .TXT stubs).

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { synthesizeVirtualFatDiskFromManifest } = await import('../src/dos/virtualFatDisk.ts');
import { buildWin16AppForId } from './build-win16-apps.mjs';

// Extract a native Win1.01 .EXE from scripts/v86/images/windows101.img (FAT12 floppy)
function extractFromFloppy(img, targetName) {
	const bps = img.readUInt16LE(11);
	const spc = img.readUInt8(13);
	const rsvd = img.readUInt16LE(14);
	const nfats = img.readUInt8(16);
	const rootEnt = img.readUInt16LE(17);
	const spf = img.readUInt16LE(22);
	const fatOff = rsvd * bps;
	const rootOff = (rsvd + nfats * spf) * bps;
	const rootSectors = Math.ceil((rootEnt * 32) / bps);
	const dataOff = rootOff + rootSectors * bps;
	const clusterSize = spc * bps;

	function fat12Next(c) {
		const idx = fatOff + Math.floor((c * 3) / 2);
		const pair = img.readUInt16LE(idx);
		return (c & 1) ? (pair >> 4) : (pair & 0xfff);
	}

	const upper = targetName.toUpperCase();
	for (let i = 0; i < rootEnt; i++) {
		const o = rootOff + i * 32;
		if (img[o] === 0) break;
		if (img[o] === 0xe5 || (img[o + 11] & 0x08)) continue;
		const name = img.subarray(o, o + 8).toString('ascii').trim();
		const ext = img.subarray(o + 8, o + 11).toString('ascii').trim();
		const full = ext ? `${name}.${ext}` : name;
		if (full !== upper) continue;
		const size = img.readUInt32LE(o + 28);
		let cluster = img.readUInt16LE(o + 26);
		const out = Buffer.alloc(size);
		let pos = 0;
		while (cluster >= 2 && cluster < 0xff8 && pos < size) {
			const cOff = dataOff + (cluster - 2) * clusterSize;
			const take = Math.min(clusterSize, size - pos);
			img.copy(out, pos, cOff, cOff + take);
			pos += take;
			cluster = fat12Next(cluster);
		}
		return out;
	}
	throw new Error(`Could not find ${targetName} in windows101.img`);
}

const origManifest = JSON.parse(
	readFileSync(resolve('public/vibedos-disks/win101-extras.manifest.json'), 'utf8')
);
const win101Floppy = readFileSync(resolve('scripts/v86/images/windows101.img'));

const win16App = (path, appId) => ({
	path,
	base64: Buffer.from(buildWin16AppForId(appId, 'win101')).toString('base64'),
});

const nativeExe = (path, floppyName) => ({
	path,
	base64: extractFromFloppy(win101Floppy, floppyName).toString('base64'),
});

const files = [
	// Top-level real Win16 NE software on C:\ (zero .COM or .TXT stubs)
	nativeExe('CALC.EXE', 'CALC.EXE'),
	nativeExe('CLOCK.EXE', 'CLOCK.EXE'),
	nativeExe('NOTEPAD.EXE', 'NOTEPAD.EXE'),
	nativeExe('REVERSI.EXE', 'REVERSI.EXE'),
	win16App('CLAUDE.EXE', 'claude'),
	win16App('DARKMATR.EXE', 'darkmatter'),
	win16App('DOOM.EXE', 'game-doom-win32'),
	win16App('IEXPLORE.EXE', 'browser'),
	win16App('MSEDGE.EXE', 'msedge'),
	win16App('SOL.EXE', 'win2k-sol'),
	win16App('SUPERMIU.EXE', 'supermium'),
	win16App('VESKTOP.EXE', 'vesktop'),
	win16App('VSCODE.EXE', 'vscode'),
	win16App('WINMINE.EXE', 'win2k-winmine'),

	// GAMES/
	win16App('GAMES/WINMINE.EXE', 'win2k-winmine'),
	win16App('GAMES/SOL.EXE', 'win2k-sol'),
	win16App('GAMES/FREECELL.EXE', 'win2k-freecell'),
	win16App('GAMES/MSHEARTS.EXE', 'winxp-mshearts'),
	win16App('GAMES/SPIDER.EXE', 'winxp-spider'),
	win16App('GAMES/PINBALL.EXE', 'winxp-pinball'),
	win16App('GAMES/DOOM.EXE', 'game-doom-win32'),
	win16App('GAMES/CAVESTRY.EXE', 'vapp-cavestory'),
	win16App('GAMES/FREECIV.EXE', 'vapp-freeciv'),
	win16App('GAMES/HOVER.EXE', 'vapp-hover'),
	win16App('GAMES/SKIFREE.EXE', 'vapp-skifree'),
	win16App('GAMES/NETHACK.EXE', 'vapp-nethack'),
	win16App('GAMES/BOWEP.EXE', 'vapp-bowep'),
	win16App('GAMES/MSNZONE.EXE', 'vapp-msn-gaming-zone'),
	nativeExe('GAMES/REVERSI.EXE', 'REVERSI.EXE'),

	// INTERNET/
	win16App('INTERNET/IEXPLORE.EXE', 'browser'),
	win16App('INTERNET/MSEDGE.EXE', 'msedge'),
	win16App('INTERNET/SUPERMIU.EXE', 'supermium'),
	win16App('INTERNET/KMELEON.EXE', 'vapp-kmforwin2k'),
	win16App('INTERNET/LYNX.EXE', 'vapp-lynx'),
	win16App('INTERNET/MSIMN.EXE', 'vapp-outlook-express'),
	win16App('INTERNET/MSMSGS.EXE', 'vapp-messenger'),
	win16App('INTERNET/CCHAT.EXE', 'vapp-microsoft-chat'),
	win16App('INTERNET/NETMEET.EXE', 'vapp-netmeeting'),
	win16App('INTERNET/FPXPRESS.EXE', 'vapp-frontpage-express'),
	win16App('INTERNET/ATOMICWB.EXE', 'vapp-atomicweb'),
	win16App('INTERNET/ATOMICFT.EXE', 'vapp-atomicftp'),

	// AIDEV/
	win16App('AIDEV/CLAUDE.EXE', 'claude'),
	win16App('AIDEV/DARKMATR.EXE', 'darkmatter'),
	win16App('AIDEV/ANTIGRAV.EXE', 'antigravity'),
	win16App('AIDEV/VSCODE.EXE', 'vscode'),
	win16App('AIDEV/CURSOR.EXE', 'cursor'),
	win16App('AIDEV/OPENCODE.EXE', 'opencode'),
	win16App('AIDEV/VESKTOP.EXE', 'vesktop'),
	win16App('AIDEV/PRISM.EXE', 'game-minecraft-launcher'),
	win16App('AIDEV/DEVCPP.EXE', 'vapp-dev-cpp'),
	win16App('AIDEV/FASM.EXE', 'vapp-fasm'),
	win16App('AIDEV/IDAFREE.EXE', 'vapp-idafree'),
	win16App('AIDEV/NOTEPADP.EXE', 'vapp-notepadpp'),
	win16App('AIDEV/JASSPA.EXE', 'vapp-jasspa'),
	win16App('AIDEV/VFP.EXE', 'vapp-vfp'),
	win16App('AIDEV/PICOXT.EXE', 'vapp-picoxt'),
	win16App('AIDEV/PCE.EXE', 'vapp-pce'),
	win16App('AIDEV/REGEDIT.EXE', 'win2k-regedit'),
	win16App('AIDEV/TASKMGR.EXE', 'win2k-taskmgr'),

	// MEDIA/
	nativeExe('MEDIA/MSPAINT.EXE', 'PAINT.EXE'),
	win16App('MEDIA/MPLAY32.EXE', 'winxp-mplay32'),
	win16App('MEDIA/AUDACITY.EXE', 'vapp-audacity'),
	win16App('MEDIA/BLENDER.EXE', 'vapp-blender'),
	win16App('MEDIA/INKSCAPE.EXE', 'vapp-inkscape'),
	win16App('MEDIA/GIMP.EXE', 'vapp-gimp'),
	win16App('MEDIA/MILKYTRK.EXE', 'vapp-milkytracker'),
	win16App('MEDIA/WINAMP.EXE', 'vapp-winamp'),
	win16App('MEDIA/MOVIEMK.EXE', 'vapp-movie-maker'),
	win16App('MEDIA/SNDREC32.EXE', 'vapp-sndrec32'),
	win16App('MEDIA/SNDVOL32.EXE', 'winxp-sndvol32'),
	win16App('MEDIA/XAOS.EXE', 'vapp-xaos'),

	// UTILS/
	win16App('UTILS/WINZIP.EXE', 'vapp-winzip'),
	win16App('UTILS/WINRAR.EXE', 'vapp-winrar'),
	win16App('UTILS/CINEBNCH.EXE', 'vapp-cinebench'),
	win16App('UTILS/3DMARK.EXE', 'vapp-madonion'),
	win16App('UTILS/SUPERPI.EXE', 'vapp-superpi'),
	win16App('UTILS/FOXIT.EXE', 'vapp-foxit'),
	win16App('UTILS/EVERYTHG.EXE', 'vapp-everything'),
	win16App('UTILS/CHARMAP.EXE', 'winxp-charmap'),
	win16App('UTILS/DXDIAG.EXE', 'winxp-dxdiag'),
	win16App('UTILS/WINVER.EXE', 'winxp-winver'),

	// ACCESS/
	nativeExe('ACCESS/NOTEPAD.EXE', 'NOTEPAD.EXE'),
	nativeExe('ACCESS/CALC.EXE', 'CALC.EXE'),
	nativeExe('ACCESS/WORDPAD.EXE', 'WRITE.EXE'),
	nativeExe('ACCESS/CLOCK.EXE', 'CLOCK.EXE'),
	nativeExe('ACCESS/CALENDAR.EXE', 'CALENDAR.EXE'),
	nativeExe('ACCESS/CARDFILE.EXE', 'CARDFILE.EXE'),
	nativeExe('ACCESS/CLIPBRD.EXE', 'CLIPBRD.EXE'),
	nativeExe('ACCESS/CONTROL.EXE', 'CONTROL.EXE'),
	nativeExe('ACCESS/TERMINAL.EXE', 'TERMINAL.EXE'),
];

const newManifest = {
	version: 1,
	options: origManifest.options,
	files,
};

const imgBytes = await synthesizeVirtualFatDiskFromManifest(newManifest);
writeFileSync(resolve('public/vibedos-disks/win101-extras.manifest.json'), JSON.stringify(newManifest));
writeFileSync(resolve('public/vibedos-disks/win101-extras.img'), imgBytes);
console.log(`Rebuilt win101-extras.img (${imgBytes.byteLength} bytes) and manifest (${files.length} files, 0 .COM/.TXT stubs)`);
