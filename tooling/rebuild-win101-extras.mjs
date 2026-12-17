#!/usr/bin/env -S node --experimental-transform-types
// Rebuilds public/vibedos-disks/win101-extras.manifest.json and
// public/vibedos-disks/win101-extras.img with real executable launchers
// (.COM via port 0x51A + native Win1.01 .EXE binaries) and zero mock .TXT stubs.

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
const { buildDosComLauncher } = await import('../src/dos/hostLaunchStub.ts');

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

const comLauncher = (path, appId) => ({
	path,
	base64: Buffer.from(buildDosComLauncher(appId)).toString('base64'),
});

const nativeExe = (path, floppyName) => ({
	path,
	base64: extractFromFloppy(win101Floppy, floppyName).toString('base64'),
});

const files = [
	// Top-level real software (.EXE and .COM) on C:\ (zero .TXT / non-software files)
	nativeExe('CALC.EXE', 'CALC.EXE'),
	nativeExe('CLOCK.EXE', 'CLOCK.EXE'),
	nativeExe('NOTEPAD.EXE', 'NOTEPAD.EXE'),
	nativeExe('REVERSI.EXE', 'REVERSI.EXE'),
	comLauncher('CLAUDE.COM', 'claude'),
	comLauncher('DOOM.COM', 'game-doom-win32'),
	comLauncher('IEXPLORE.COM', 'browser'),
	comLauncher('MSEDGE.COM', 'msedge'),
	comLauncher('SOL.COM', 'win2k-sol'),
	comLauncher('VESKTOP.COM', 'vesktop'),
	comLauncher('VSCODE.COM', 'vscode'),
	comLauncher('WINMINE.COM', 'win2k-winmine'),

	// GAMES/
	comLauncher('GAMES/WINMINE.COM', 'win2k-winmine'),
	comLauncher('GAMES/SOL.COM', 'win2k-sol'),
	comLauncher('GAMES/FREECELL.COM', 'win2k-freecell'),
	comLauncher('GAMES/MSHEARTS.COM', 'winxp-mshearts'),
	comLauncher('GAMES/SPIDER.COM', 'winxp-spider'),
	comLauncher('GAMES/PINBALL.COM', 'winxp-pinball'),
	comLauncher('GAMES/DOOM.COM', 'game-doom-win32'),
	comLauncher('GAMES/CAVESTRY.COM', 'vapp-cavestory'),
	comLauncher('GAMES/FREECIV.COM', 'vapp-freeciv'),
	comLauncher('GAMES/HOVER.COM', 'vapp-hover'),
	comLauncher('GAMES/SKIFREE.COM', 'vapp-skifree'),
	comLauncher('GAMES/NETHACK.COM', 'vapp-nethack'),
	comLauncher('GAMES/BOWEP.COM', 'vapp-bowep'),
	comLauncher('GAMES/MSNZONE.COM', 'vapp-msn-gaming-zone'),
	nativeExe('GAMES/REVERSI.EXE', 'REVERSI.EXE'),

	// INTERNET/
	comLauncher('INTERNET/IEXPLORE.COM', 'browser'),
	comLauncher('INTERNET/MSEDGE.COM', 'msedge'),
	comLauncher('INTERNET/KMELEON.COM', 'vapp-kmforwin2k'),
	comLauncher('INTERNET/LYNX.COM', 'vapp-lynx'),
	comLauncher('INTERNET/MSIMN.COM', 'vapp-outlook-express'),
	comLauncher('INTERNET/MSMSGS.COM', 'vapp-messenger'),
	comLauncher('INTERNET/CCHAT.COM', 'vapp-microsoft-chat'),
	comLauncher('INTERNET/NETMEET.COM', 'vapp-netmeeting'),
	comLauncher('INTERNET/FPXPRESS.COM', 'vapp-frontpage-express'),
	comLauncher('INTERNET/ATOMICWB.COM', 'vapp-atomicweb'),
	comLauncher('INTERNET/ATOMICFT.COM', 'vapp-atomicftp'),

	// AIDEV/
	comLauncher('AIDEV/CLAUDE.COM', 'claude'),
	comLauncher('AIDEV/ANTIGRAV.COM', 'antigravity'),
	comLauncher('AIDEV/VSCODE.COM', 'vscode'),
	comLauncher('AIDEV/CURSOR.COM', 'cursor'),
	comLauncher('AIDEV/OPENCODE.COM', 'opencode'),
	comLauncher('AIDEV/VESKTOP.COM', 'vesktop'),
	comLauncher('AIDEV/PRISM.COM', 'game-minecraft-launcher'),
	comLauncher('AIDEV/DEVCPP.COM', 'vapp-dev-cpp'),
	comLauncher('AIDEV/FASM.COM', 'vapp-fasm'),
	comLauncher('AIDEV/IDAFREE.COM', 'vapp-idafree'),
	comLauncher('AIDEV/NOTEPADP.COM', 'vapp-notepadpp'),
	comLauncher('AIDEV/JASSPA.COM', 'vapp-jasspa'),
	comLauncher('AIDEV/VFP.COM', 'vapp-vfp'),
	comLauncher('AIDEV/PICOXT.COM', 'vapp-picoxt'),
	comLauncher('AIDEV/PCE.COM', 'vapp-pce'),
	comLauncher('AIDEV/REGEDIT.COM', 'win2k-regedit'),
	comLauncher('AIDEV/TASKMGR.COM', 'win2k-taskmgr'),

	// MEDIA/
	comLauncher('MEDIA/MSPAINT.COM', 'winxp-mspaint'),
	comLauncher('MEDIA/MPLAY32.COM', 'winxp-mplay32'),
	comLauncher('MEDIA/AUDACITY.COM', 'vapp-audacity'),
	comLauncher('MEDIA/BLENDER.COM', 'vapp-blender'),
	comLauncher('MEDIA/INKSCAPE.COM', 'vapp-inkscape'),
	comLauncher('MEDIA/GIMP.COM', 'vapp-gimp'),
	comLauncher('MEDIA/MILKYTRK.COM', 'vapp-milkytracker'),
	comLauncher('MEDIA/WINAMP.COM', 'vapp-winamp'),
	comLauncher('MEDIA/MOVIEMK.COM', 'vapp-movie-maker'),
	comLauncher('MEDIA/SNDREC32.COM', 'vapp-sndrec32'),
	comLauncher('MEDIA/SNDVOL32.COM', 'winxp-sndvol32'),
	comLauncher('MEDIA/XAOS.COM', 'vapp-xaos'),

	// UTILS/
	comLauncher('UTILS/WINZIP.COM', 'vapp-winzip'),
	comLauncher('UTILS/WINRAR.COM', 'vapp-winrar'),
	comLauncher('UTILS/CINEBNCH.COM', 'vapp-cinebench'),
	comLauncher('UTILS/3DMARK.COM', 'vapp-madonion'),
	comLauncher('UTILS/SUPERPI.COM', 'vapp-superpi'),
	comLauncher('UTILS/FOXIT.COM', 'vapp-foxit'),
	comLauncher('UTILS/EVERYTHG.COM', 'vapp-everything'),
	comLauncher('UTILS/CHARMAP.COM', 'winxp-charmap'),
	comLauncher('UTILS/DXDIAG.COM', 'winxp-dxdiag'),
	comLauncher('UTILS/WINVER.COM', 'winxp-winver'),

	// ACCESS/
	comLauncher('ACCESS/NOTEPAD.COM', 'win2k-notepad'),
	comLauncher('ACCESS/CALC.COM', 'win2k-calc'),
	comLauncher('ACCESS/WORDPAD.COM', 'winxp-wordpad'),
	nativeExe('ACCESS/CLOCK.EXE', 'CLOCK.EXE'),
	nativeExe('ACCESS/CALENDAR.EXE', 'CALENDAR.EXE'),
	nativeExe('ACCESS/CARDFILE.EXE', 'CARDFILE.EXE'),
	comLauncher('ACCESS/CLIPBRD.COM', 'winxp-clipbrd'),
	comLauncher('ACCESS/CONTROL.COM', 'settings'),
	comLauncher('ACCESS/TERMINAL.COM', 'vapp-hypertrm'),
];

const newManifest = {
	version: 1,
	options: origManifest.options,
	files,
};

const imgBytes = await synthesizeVirtualFatDiskFromManifest(newManifest);
writeFileSync(resolve('public/vibedos-disks/win101-extras.manifest.json'), JSON.stringify(newManifest));
writeFileSync(resolve('public/vibedos-disks/win101-extras.img'), imgBytes);
console.log(`Rebuilt win101-extras.img (${imgBytes.byteLength} bytes) and manifest (${files.length} files, 0 mock .TXT stubs)`);
