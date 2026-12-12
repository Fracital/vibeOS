#!/usr/bin/env -S node --experimental-transform-types
// Lists what a hosted Windows disk is missing for the vibeDOS hardware and which startup
// services it still runs. Reads the SYSTEM hive straight from the disk image (through the
// shared chunk cache), with a capture's copy-on-write overlay on top when --resume names one,
// so it shows the state the snapshot boots with.
//
//   node --experimental-transform-types tooling/audit-guest-drivers.mjs --os tiny11 [--resume /tmp/x.vds]
//
// A device instance counts as missing a driver when it has no Service value, or its ConfigFlags
// has CONFIGFLAG_REINSTALL (0x20) or CONFIGFLAG_FAILEDINSTALL (0x40): Windows then runs the new
// hardware wizard (or the driver search) for it on every boot.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const { NtfsFilesystem } = await import('../src/storage/fs/ntfs.ts');
const { RegistryHive } = await import('../src/dos/hivePatch.ts');
const ntfsMap = await import('../src/dos/ntfsExtentMap.ts');

export const AUDIT_IMAGES = {
	tiny7: { url: 'https://pages.eli.gift/vibedos/tiny7-x86.img', size: 34_359_738_368, memoryMb: 1024, cpus: 2 },
	tiny81: { url: 'https://pages.eli.gift/vibedos/tiny81-x86.img', size: 12_884_901_888, memoryMb: 1536, cpus: 4 },
	tiny10: { url: 'https://pages.eli.gift/vibedos/tiny10-x86.img', size: 4_294_967_296, memoryMb: 1536, cpus: 4 },
	tiny11: { url: 'https://pages.eli.gift/vibedos/tiny11-x64.img', size: 21_474_836_480, memoryMb: 2048, cpus: 4 },
	winxp: { url: 'https://pages.eli.gift/vibedos/images/xp.img', size: 2_684_215_296, memoryMb: 256, cpus: 1 },
};

// services that do work at or after logon and that nothing in the guest needs: no network path to
// Windows Update or Microsoft telemetry, no user files to index, and a disk image that must not change
export const BLOAT_SERVICES = [
	['wuauserv', 'Windows Update'],
	['UsoSvc', 'Update Orchestrator'],
	['WaaSMedicSvc', 'Windows Update Medic'],
	['BITS', 'Background Intelligent Transfer'],
	['SysMain', 'Superfetch (10/11)'],
	['Superfetch', 'Superfetch (7/8.1)'],
	['WSearch', 'Windows Search indexer'],
	['WerSvc', 'Windows Error Reporting'],
	['DiagTrack', 'Connected User Experiences and Telemetry'],
	['dmwappushservice', 'WAP push for telemetry'],
	['DPS', 'Diagnostic Policy'],
	['WdiServiceHost', 'Diagnostic Service Host'],
	['WinDefend', 'Defender antivirus'],
	['WdNisSvc', 'Defender network inspection'],
	['Sense', 'Defender ATP'],
	['defragsvc', 'Optimize drives'],
	['sppsvc', 'Software Protection'],
	['TrustedInstaller', 'Windows Modules Installer'],
	['CDPSvc', 'Connected Devices Platform'],
	['MapsBroker', 'Downloaded Maps Manager'],
	['lfsvc', 'Geolocation'],
	['TabletInputService', 'Touch keyboard and handwriting'],
	['Themes', 'Themes'],
	['ERSvc', 'Error Reporting (XP)'],
	['srservice', 'System Restore (XP)'],
	['CiSvc', 'Indexing Service (XP)'],
];

const CHUNK = 262_144;
const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);

export async function openGuestSystemHive(os, resume, cacheRoot = '/tmp/vibedos-cache') {
	const img = AUDIT_IMAGES[os];
	if (!img) throw new Error(`unknown --os ${os}`);
	const cacheDir = join(cacheRoot, os);
	mkdirSync(cacheDir, { recursive: true });
	const chunk = (i) => {
		const f = join(cacheDir, `chunk-${i}.bin`);
		if (!existsSync(f)) {
			const tmp = `${f}.${process.pid}.tmp`;
			execFileSync('curl', ['-fsSL', '--retry', '2', '-r', `${i * CHUNK}-${i * CHUNK + CHUNK - 1}`, '-o', tmp, img.url]);
			const b = readFileSync(tmp);
			const p = new Uint8Array(CHUNK);
			p.set(b.subarray(0, CHUNK));
			writeFileSync(tmp, p);
			renameSync(tmp, f);
		}
		return readFileSync(f);
	};
	const overlay = new Map();
	if (resume) {
		// restoring a machine is the one reader of the snapshot's disk overlay; it is not run
		const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
		const disk = {
			sizeBytes: img.size,
			readOnly: false,
			readSectors: (lba, n) => new Uint8Array(n * 512),
			writeSectors() {},
			clearDirtySectors: () => overlay.clear(),
			exportDirtySectors: () => [],
			importDirtySectors(list) {
				overlay.clear();
				for (const e of list) overlay.set(e.lba, new Uint8Array(e.data));
			},
		};
		const vm = new VibeDosMachine({ memoryMb: img.memoryMb, cpuCount: img.cpus });
		vm.attachHda(disk, false);
		const raw = readFileSync(resume);
		vm.restoreState(new Uint8Array(resume.endsWith('.br') ? zlib.brotliDecompressSync(raw) : raw));
	}
	const readAbs = (offset, length) => {
		const out = new Uint8Array(length);
		let done = 0;
		while (done < length) {
			const abs = offset + done;
			const lba = Math.floor(abs / 512);
			const ov = overlay.get(lba);
			if (ov) {
				const o = abs - lba * 512;
				const n = Math.min(length - done, 512 - o);
				out.set(ov.subarray(o, o + n), done);
				done += n;
				continue;
			}
			const ci = Math.floor(abs / CHUNK);
			const o = abs - ci * CHUNK;
			const n = Math.min(length - done, CHUNK - o, 512 - (abs % 512));
			out.set(chunk(ci).subarray(o, o + n), done);
			done += n;
		}
		return out;
	};
	const mbr = readAbs(0, 512);
	const parts = [];
	for (let i = 0; i < 4; i++) {
		const e = 446 + i * 16;
		const type = mbr[e + 4];
		const lba = mbr[e + 8] | (mbr[e + 9] << 8) | (mbr[e + 10] << 16) | (mbr[e + 11] * 0x1000000);
		if (type === 0x07 && lba > 0) parts.push(lba);
		if (type === 0xee) {
			// GPT: the entries start at the LBA the header names, 128 bytes each
			const hdr = readAbs(512, 512);
			const entLba = hdr[72] | (hdr[73] << 8) | (hdr[74] << 16) | (hdr[75] * 0x1000000);
			const ents = readAbs(entLba * 512, 128 * 128);
			for (let k = 0; k < 128; k++) {
				const o = k * 128;
				const first = ents[o + 32] | (ents[o + 33] << 8) | (ents[o + 34] << 16) | (ents[o + 35] * 0x1000000) + ents[o + 36] * 2 ** 32;
				if (first > 0 && ents.subarray(o, o + 16).some((x) => x !== 0)) parts.push(first);
			}
		}
	}
	const errors = [];
	for (const lba of parts) {
		const base = lba * 512;
		const sig = readAbs(base + 3, 4);
		if (String.fromCharCode(...sig) !== 'NTFS') continue;
		// the MFT scan finds what a directory walk misses (NtfsFilesystem cannot list config on the
		// Tiny 10 and 11 volumes); the walk finds what the scan misses (XP's fragmented MFT)
		try {
			const read = (l, n) => readAbs(l * 512, n * 512);
			const vol = ntfsMap.readNtfsVolume(read, lba);
			const f = ntfsMap.ntfsLookup(vol, '\\Windows\\System32\\config\\SYSTEM');
			const bytes = f ? ntfsMap.ntfsReadFile(vol, read, f) : null;
			if (bytes) return { hive: new RegistryHive(bytes), overlaySectors: overlay.size };
		} catch (e) {
			errors.push(`lba ${lba} mft scan: ${e?.message ?? e}`);
		}
		const fs = await NtfsFilesystem.open({ size: img.size - base, sectorSize: 512, read: async (o, l) => readAbs(base + o, l) });
		for (const p of ['/Windows/System32/config/SYSTEM', '/WINDOWS/system32/config/system']) {
			try {
				return { hive: new RegistryHive(await fs.readFile(p)), overlaySectors: overlay.size };
			} catch (e) {
				errors.push(`lba ${lba} ${p}: ${e?.message ?? e}`);
			}
		}
	}
	throw new Error(`no NTFS partition with a SYSTEM hive (partitions ${parts.join(', ')}; ${errors.join('; ')})`);
}

export function auditHive(hive) {
	const cs = hive.currentControlSet();
	const devices = [];
	for (const bus of ['PCI', 'ACPI', 'ISAPNP', 'USB', 'HID', 'Root', 'HDAUDIO']) {
		const busKey = hive.findKey(`${cs}\\Enum\\${bus}`);
		if (busKey === null) continue;
		for (const dev of hive.subkeys(busKey)) {
			for (const inst of hive.subkeys(dev.cell)) {
				const path = `${cs}\\Enum\\${bus}\\${dev.name}\\${inst.name}`;
				const service = hive.getString(path, 'Service');
				const flags = hive.getDword(path, 'ConfigFlags') ?? 0;
				const desc = (hive.getString(path, 'DeviceDesc') ?? '').replace(/^@[^;]*;/, '');
				// a failed or pending install is what brings the wizard back; an instance with no
				// Service and clean flags is a raw device (bridge, timer) that needs no driver
				const missing = (flags & 0x60) !== 0;
				// Root\LEGACY_* devnodes of legacy drivers carry CONFIGFLAG_REINSTALL normally
				if (bus === 'Root' && (!missing || /^LEGACY_/i.test(dev.name))) continue;
				// SUBSYS_11001AF4 is QEMU's subsystem id: entries left from installing the image under
				// QEMU, for devices vibeDOS does not have
				const stale = /SUBSYS_11001AF4|QEMU/i.test(dev.name);
				devices.push({ id: `${bus}\\${dev.name}`, instance: inst.name, desc, service, configFlags: flags, missing, stale });
			}
		}
	}
	const services = [];
	for (const [name, what] of BLOAT_SERVICES) {
		const start = hive.getDword(`${cs}\\Services\\${name}`, 'Start');
		if (start !== null) services.push({ name, what, start });
	}
	return { controlSet: cs, devices, services };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { hive, overlaySectors } = await openGuestSystemHive(args.os, args.resume, args['cache-dir']);
	const r = auditHive(hive);
	console.log(`${args.os}: ${r.controlSet}, overlay ${overlaySectors} sectors${hive.clean ? '' : ', hive dirty (logs pending)'}`);
	console.log('devices whose driver install failed or is pending (the new hardware path runs for these):');
	for (const d of r.devices.filter((x) => x.missing)) {
		if (d.stale) {
			console.log(`  ${d.id}  ${d.desc || '(no description)'}  flags=0x${d.configFlags.toString(16)}  (left from QEMU, not vibeDOS hardware)`);
			continue;
		}
		console.log(`  ${d.id}  ${d.desc || '(no description)'}  service=${d.service ?? '-'} flags=0x${d.configFlags.toString(16)}`);
	}
	console.log('drivers bound:');
	for (const d of r.devices.filter((x) => !x.missing && !x.stale && x.service && /^(PCI|ACPI\\PNP0F|ISAPNP|USB)/.test(x.id))) console.log(`  ${d.id}  ${d.desc}  -> ${d.service}`);
	console.log('startup services (Start: 2 auto, 3 manual, 4 disabled):');
	for (const s of r.services) console.log(`  ${s.name.padEnd(20)} ${s.start}  ${s.what}`);
	if (args.json) writeFileSync(args.json, JSON.stringify({ os: args.os, resume: args.resume ?? null, ...r }, null, '\t'));
}
