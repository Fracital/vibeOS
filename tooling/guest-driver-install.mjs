#!/usr/bin/env node
// Reusable Windows XP guest driver install and verification harness for vibeBox.
//
// Builds a 1.44 MB FAT12 floppy image (via tooling/build-driver-floppy.py) containing
// the driver (.sys, .inf, optional .cat, optional .cer, optional devcon.exe) plus
// generated INSTALL.CMD and AUDIT.CMD batch scripts, attaches it to drive A: via
// `vibebox run --engine=rust --disk 0=...`, executes inside the guest via cmd.exe,
// captures PNG screenshots, and optionally reboots and saves a brotli-compressed .vds.br.
//
// Examples:
//   node tooling/guest-driver-install.mjs --driver audit --png /tmp/xp-audit.png
//   node tooling/guest-driver-install.mjs --driver bochs-vbe --png /tmp/vbe.png --reboot
//   node tooling/guest-driver-install.mjs --driver ac97 --png /tmp/ac97.png --save-out /home/dev/.cache/vibebox/states/winxp-drivers-verified.vds.br

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DEFAULT_VIBEBOX = '/home/dev/.local/bin/vibebox';
const DEFAULT_CACHE_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/guest-driver-install';

const DRIVERS = {
	'bochs-vbe': {
		dir: join(REPO_ROOT, 'windows-drivers', 'bochs-vbe'),
		sys: 'vibevbe.sys',
		inf: 'vibevbe.inf',
		cat: 'vibevbe.cat',
		cer: 'vibeos-codesign.cer',
		hwid: 'PCI\\VEN_1234&DEV_1111',
		service: 'vibevbe',
		classGuid: '{4d36e968-e325-11ce-bfc1-08002be10318}',
	},
	ac97: {
		dir: join(REPO_ROOT, 'windows-drivers', 'ac97'),
		sys: 'vibeac97.sys',
		inf: 'vibeac97.inf',
		cat: 'vibeac97.cat',
		cer: 'vibeos-codesign.cer',
		hwid: 'PCI\\VEN_8086&DEV_2415',
		service: 'vibeac97',
		classGuid: '{4d36e96c-e325-11ce-bfc1-08002be10318}',
	},
};

function parseArgs(argv) {
	const opts = {
		driver: 'audit',
		snapshot: 'winxp',
		vibebox: existsSync(DEFAULT_VIBEBOX) ? DEFAULT_VIBEBOX : 'vibebox',
		artifactsDir: null,
		cerPath: null,
		devconPath: null,
		png: null,
		postRebootPng: null,
		saveOut: null,
		reboot: false,
		transport: 'hd',
		floppyOnly: false,
		floppyOut: null,
		waitMs: 12000,
		rebootWaitMs: 35000,
		vext: null,
		openMmsys: false,
		keepFloppy: false,
		dryRun: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
			return argv[++i];
		};
		switch (a) {
			case '--driver':
				opts.driver = next();
				break;
			case '--snapshot':
				opts.snapshot = next();
				break;
			case '--vibebox':
				opts.vibebox = next();
				break;
			case '--artifacts-dir':
				opts.artifactsDir = resolve(next());
				break;
			case '--cer':
				opts.cerPath = resolve(next());
				break;
			case '--devcon':
				opts.devconPath = resolve(next());
				break;
			case '--png':
				opts.png = resolve(next());
				break;
			case '--post-reboot-png':
				opts.postRebootPng = resolve(next());
				break;
			case '--save-out':
				opts.saveOut = resolve(next());
				break;
			case '--reboot':
				opts.reboot = true;
				break;
			case '--transport':
				opts.transport = next();
				break;
			case '--floppy-only':
				opts.floppyOnly = true;
				break;
			case '--floppy-out':
				opts.floppyOut = resolve(next());
				break;
			case '--wait-ms':
				opts.waitMs = Number(next());
				break;
			case '--reboot-wait-ms':
				opts.rebootWaitMs = Number(next());
				break;
			case '--vext':
				opts.vext = next();
				break;
			case '--open-mmsys':
				opts.openMmsys = true;
				break;
			case '--keep-floppy':
				opts.keepFloppy = true;
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			case '-h':
			case '--help':
				console.log(`Usage: node tooling/guest-driver-install.mjs [options]
  --driver audit|bochs-vbe|ac97|both   Action/driver to install (default: audit)
  --snapshot PRESET_OR_PATH            Snapshot preset or .vds[.br] path (default: winxp)
  --vibebox PATH                       vibebox binary (default: ${DEFAULT_VIBEBOX})
  --artifacts-dir DIR                  Override directory for built .sys/.cat/.cer files
  --cer PATH                           Explicit path to public certificate (.cer)
  --devcon PATH                        Explicit path to devcon.exe (optional)
  --png PATH                           Screenshot path after guest script completes
  --post-reboot-png PATH               Screenshot path after --reboot
  --save-out PATH                      Save raw .vds and brotli-compress to PATH (.vds.br)
  --reboot                             Reboot guest after running INSTALL.CMD
  --transport hd|floppy                Attach drivers as 0x81 FAT16 HDD (D:\\, default) or 0x00 floppy (A:\\)
  --open-mmsys                         Open mmsys.cpl after AC97 verification
  --floppy-only                        Only build the FAT12 floppy image and exit
  --floppy-out PATH                    Path for generated FAT12 floppy image
  --wait-ms N                          Guest wait time after typing command (default: 12000)
  --reboot-wait-ms N                   Guest wait time after --reboot (default: 35000)
  --vext PATH_OR_NAME                  Pass --vext to vibebox (useful with raw .vds snapshots)
  --keep-floppy                        Do not delete the ephemeral floppy image
  --dry-run                            Print vibebox command without executing`);
				process.exit(0);
			default:
				throw new Error(`unknown option: ${a}`);
		}
	}
	return opts;
}

function findArtifact(candidates) {
	for (const p of candidates) {
		if (p && existsSync(p)) return p;
	}
	return null;
}

function resolveDriverArtifacts(key, opts) {
	const meta = DRIVERS[key];
	if (!meta) throw new Error(`unknown driver key: ${key}`);
	const searchDirs = [opts.artifactsDir, meta.dir].filter(Boolean);
	const sys = findArtifact(searchDirs.map((d) => join(d, meta.sys)));
	const inf = findArtifact(searchDirs.map((d) => join(d, meta.inf)));
	const cat = findArtifact(searchDirs.map((d) => join(d, meta.cat)));
	const cer = findArtifact([
		opts.cerPath,
		...searchDirs.map((d) => join(d, meta.cer)),
		join(REPO_ROOT, 'windows-drivers', 'vibeos-codesign.cer'),
		join(REPO_ROOT, 'windows-drivers', 'certs', 'vibeos-codesign.cer'),
		join(REPO_ROOT, 'windows-drivers', 'vibeos-test.cer'),
	]);
	return { key, ...meta, sysPath: sys, infPath: inf, catPath: cat, cerPath: cer };
}

function generateAuditCmd() {
	return [
		'@echo off',
		'cls',
		'echo === vibeOS XP Guest Driver Audit ===',
		'echo [1] Display enum (1234:1111):',
		'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI" /s /f 1234 2>nul | findstr /i "VEN_1234 Service Driver Class Desc"',
		'echo [2] Audio enum (8086:2415):',
		'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI" /s /f 2415 2>nul | findstr /i "VEN_8086 Service Driver Class Desc"',
		'echo [3] Driver Signing Policy:',
		'reg query "HKLM\\SOFTWARE\\Microsoft\\Driver Signing" /v Policy 2>nul',
		'echo [4] Loaded services (VgaSave / vibevbe / vibeac97 / ac97):',
		'sc query VgaSave 2>nul | findstr /i "SERVICE_NAME STATE"',
		'sc query vibevbe 2>nul | findstr /i "SERVICE_NAME STATE"',
		'sc query vibeac97 2>nul | findstr /i "SERVICE_NAME STATE"',
		'echo [5] System32\\drivers key files:',
		'dir /b C:\\WINDOWS\\system32\\drivers\\vibe*.sys C:\\WINDOWS\\system32\\drivers\\ac97*.sys C:\\WINDOWS\\system32\\drivers\\vga*.sys C:\\WINDOWS\\system32\\drivers\\ks.sys C:\\WINDOWS\\system32\\drivers\\wdmaud*.sys 2>nul',
		'echo [6] Root certutil / devcon availability:',
		'which certutil 2>nul || (if exist C:\\WINDOWS\\system32\\certutil.exe (echo certutil=YES) else (echo certutil=NO))',
		'if exist C:\\WINDOWS\\system32\\devcon.exe (echo devcon=YES) else (echo devcon=NO)',
		'if exist C:\\WINDOWS\\system32\\pnputil.exe (echo pnputil=YES) else (echo pnputil=NO)',
		'echo === AUDIT DONE ===',
		'',
	].join('\r\n');
}

function generateInstallCmd(resolvedList, opts, driveLetter = 'D:') {
	const lines = [
		'@echo off',
		'set DEST=C:\\VIBEOS\\Drivers',
		'if not exist "%DEST%" mkdir "%DEST%"',
		'echo === vibeOS XP Guest Driver Install === > "%DEST%\\install.log"',
		`echo Copying driver files from ${driveLetter}\\ to %DEST% ...`,
		`copy /y ${driveLetter}\\*.* "%DEST%\\" >> "%DEST%\\install.log" 2>&1`,
		'',
		'echo [Policy] Setting XP Driver Signing Policy to Ignore (0)...',
		'reg add "HKLM\\SOFTWARE\\Microsoft\\Driver Signing" /v Policy /t REG_BINARY /d 00 /f >> "%DEST%\\install.log" 2>&1',
		'reg add "HKCU\\Software\\Microsoft\\Driver Signing" /v Policy /t REG_DWORD /d 0 /f >> "%DEST%\\install.log" 2>&1',
		'reg add "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\Driver Signing" /v BehaviorOnFailedVerify /t REG_DWORD /d 0 /f >> "%DEST%\\install.log" 2>&1',
		'',
	];

	const hasCer = resolvedList.some((d) => Boolean(d.cerPath));
	if (hasCer) {
		const cerName = 'VIBEOS.CER';
		lines.push(
			`echo [Cert] Importing ${cerName} into Trusted Root...`,
			`if exist C:\\WINDOWS\\system32\\certutil.exe (`,
			`  C:\\WINDOWS\\system32\\certutil.exe -addstore -f Root "%DEST%\\${cerName}" >> "%DEST%\\install.log" 2>&1`,
			`  echo certutil rc=%ERRORLEVEL%`,
			`) else if exist C:\\WINDOWS\\system32\\certmgr.exe (`,
			`  C:\\WINDOWS\\system32\\certmgr.exe -add "%DEST%\\${cerName}" -s -r localMachine root >> "%DEST%\\install.log" 2>&1`,
			`  C:\\WINDOWS\\system32\\certmgr.exe -add "%DEST%\\${cerName}" -s -r localMachine trustedpublisher >> "%DEST%\\install.log" 2>&1`,
			`  echo certmgr rc=%ERRORLEVEL%`,
			`) else (`,
			`  echo certutil.exe/certmgr.exe NOT found in guest; skipping Root store CLI import >> "%DEST%\\install.log"`,
			`  echo certtool=MISSING`,
			`)`,
			'',
		);
	}

	for (const drv of resolvedList) {
		lines.push(
			`echo [Install] ${drv.key} (${drv.hwid})...`,
			`if exist "%DEST%\\devcon.exe" (`,
			`  "%DEST%\\devcon.exe" update "%DEST%\\${drv.inf}" "${drv.hwid}" >> "%DEST%\\install.log" 2>&1`,
			`  echo devcon_${drv.key}_rc=%ERRORLEVEL%`,
			`) else if exist C:\\WINDOWS\\system32\\devcon.exe (`,
			`  C:\\WINDOWS\\system32\\devcon.exe update "%DEST%\\${drv.inf}" "${drv.hwid}" >> "%DEST%\\install.log" 2>&1`,
			`  echo devcon_${drv.key}_rc=%ERRORLEVEL%`,
			`) else (`,
			`  echo devcon=MISSING, using rundll32 setupapi InstallHinfSection`,
			`  rundll32.exe setupapi.dll,InstallHinfSection DefaultInstall 132 "%DEST%\\${drv.inf}" >> "%DEST%\\install.log" 2>&1`,
			`  echo rundll32_${drv.key}_rc=%ERRORLEVEL%`,
			`)`,
			`sc query ${drv.service} >> "%DEST%\\install.log" 2>&1`,
			'',
		);
	}

	if (opts.openMmsys) {
		lines.push('start control mmsys.cpl');
	}
	lines.push(
		'type "%DEST%\\install.log"',
		'echo === INSTALL DONE ===',
		'',
	);
	return lines.join('\r\n');
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	mkdirSync(DEFAULT_CACHE_DIR, { recursive: true });

	const driveLetter = opts.transport === 'floppy' ? 'A:' : 'D:';
	const diskDriveNum = opts.transport === 'floppy' ? '0' : '0x81';
	const floppyPath = opts.floppyOut || join(DEFAULT_CACHE_DIR, `drivers-${opts.driver}-${opts.transport}.img`);
	const tempDir = join(DEFAULT_CACHE_DIR, `stage-${opts.driver}-${process.pid}`);
	mkdirSync(tempDir, { recursive: true });

	const floppyFiles = [];
	const auditCmdPath = join(tempDir, 'AUDIT.CMD');
	writeFileSync(auditCmdPath, generateAuditCmd(), 'ascii');
	floppyFiles.push(`${auditCmdPath}:AUDIT.CMD`);

	const driverKeys =
		opts.driver === 'audit'
			? []
			: opts.driver === 'both'
				? ['bochs-vbe', 'ac97']
				: [opts.driver];

	const resolved = [];
	const missing = [];
	for (const key of driverKeys) {
		const info = resolveDriverArtifacts(key, opts);
		resolved.push(info);
		if (!info.sysPath) missing.push(`${key}: ${info.sys}`);
		if (!info.infPath) missing.push(`${key}: ${info.inf}`);
		if (info.sysPath) floppyFiles.push(`${info.sysPath}:${info.sys.toUpperCase()}`);
		if (info.infPath) floppyFiles.push(`${info.infPath}:${info.inf.toUpperCase()}`);
		if (info.catPath) floppyFiles.push(`${info.catPath}:${info.cat.toUpperCase()}`);
		if (info.cerPath) {
			floppyFiles.push(`${info.cerPath}:VIBEOS.CER`);
		}
	}

	if (opts.devconPath) {
		if (!existsSync(opts.devconPath)) {
			throw new Error(`--devcon file not found: ${opts.devconPath}`);
		}
		floppyFiles.push(`${opts.devconPath}:DEVCON.EXE`);
	}

	if (driverKeys.length > 0) {
		const installCmdPath = join(tempDir, 'INSTALL.CMD');
		writeFileSync(installCmdPath, generateInstallCmd(resolved, opts, driveLetter), 'ascii');
		floppyFiles.push(`${installCmdPath}:INSTALL.CMD`);
	}

	if (missing.length > 0 && !opts.floppyOnly) {
		console.error(`[guest-driver-install] Missing required driver binaries:\n  - ${missing.join('\n  - ')}`);
		console.error('[guest-driver-install] Build them first (Track 13), or pass --artifacts-dir <dir> or --floppy-only.');
		rmSync(tempDir, { recursive: true, force: true });
		process.exit(2);
	}

	// Build FAT16 HDD (0x81 / D:) or FAT12 floppy (0x00 / A:) image.
	const builderScript = join(__dirname, opts.transport === 'floppy' ? 'build-driver-floppy.py' : 'build-driver-hd.py');
	execFileSync('python3', [builderScript, '--out', floppyPath, '--label', 'VIBEOSDRV', ...floppyFiles], {
		stdio: 'inherit',
	});

	if (opts.floppyOnly) {
		rmSync(tempDir, { recursive: true, force: true });
		return;
	}

	// Build vibebox run arguments.
	const guestCmd = opts.driver === 'audit' ? `${driveLetter}\\AUDIT.CMD` : `${driveLetter}\\INSTALL.CMD`;
	const args = ['run', '--engine=rust', opts.snapshot];
	if (opts.vext) {
		args.push('--vext', opts.vext);
	}
	args.push(
		'--disk', `${diskDriveNum}=${floppyPath}`,
		'--ms', '1500',
		'--key', 'win+r',
		'--ms', '1000',
		'--type', 'cmd\\r',
		'--ms', '2000',
		'--type', `${guestCmd}\\r`,
		'--ms', String(opts.waitMs),
	);
	if (opts.png) {
		mkdirSync(dirname(opts.png), { recursive: true });
		args.push('--png', opts.png);
	}
	if (opts.reboot) {
		args.push('--reboot', '1', '--ms', String(opts.rebootWaitMs));
		if (opts.postRebootPng) {
			mkdirSync(dirname(opts.postRebootPng), { recursive: true });
			args.push('--png', opts.postRebootPng);
		}
	}

	let rawSavePath = null;
	if (opts.saveOut) {
		// vibebox --save writes raw VDS bytes even if path ends in .br; save raw .vds then brotli compress.
		rawSavePath = opts.saveOut.endsWith('.br') ? opts.saveOut.slice(0, -3) : opts.saveOut;
		mkdirSync(dirname(rawSavePath), { recursive: true });
		args.push('--save', rawSavePath);
	}

	console.log(`[guest-driver-install] ${opts.vibebox} ${args.join(' ')}`);
	if (!opts.dryRun) {
		execFileSync(opts.vibebox, args, { stdio: 'inherit' });
	}

	if (opts.saveOut && !opts.dryRun && rawSavePath && existsSync(rawSavePath)) {
		if (opts.saveOut.endsWith('.br')) {
			const rawBytes = readFileSync(rawSavePath);
			const compressed = zlib.brotliCompressSync(rawBytes, {
				params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
			});
			writeFileSync(opts.saveOut, compressed);
			const sha256 = createHash('sha256').update(compressed).digest('hex');
			console.log(`[guest-driver-install] compressed ${opts.saveOut} (${compressed.length} bytes, sha256=${sha256})`);
			rmSync(rawSavePath, { force: true });
		} else {
			const sz = statSync(rawSavePath).size;
			const sha256 = createHash('sha256').update(readFileSync(rawSavePath)).digest('hex');
			console.log(`[guest-driver-install] saved ${rawSavePath} (${sz} bytes, sha256=${sha256})`);
		}
	}

	rmSync(tempDir, { recursive: true, force: true });
	if (!opts.keepFloppy && !opts.floppyOut) {
		rmSync(floppyPath, { force: true });
	}
}

main();
