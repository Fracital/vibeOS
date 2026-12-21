#!/usr/bin/env node
// Reusable offline/RunOnce Windows XP guest driver injector for vibeBox.
//
// Because vibeOS XP snapshots store the C: NTFS volume as streamed vpack extents
// plus a sparse VDS1 dirty-sector overlay (and devbox has no FUSE/chntpw/hivex),
// and guest keyboard input currently breaks after `--reboot 1`, this script:
//   1. Builds a 16 MB FAT16 HDD image (`0x81` / `D:\`) via tooling/build-driver-hd.py
//      containing vibevbe.{sys,inf}, vibeac97.{sys,inf}, vibeos-codesign.cer, and
//      generated INSTALL.CMD.
//   2. Boots the snapshot with `--disk 0x81=<img>` and uses pre-reboot keyboard input
//      to register a single RunOnce entry (`cmd.exe /k D:\INSTALL.CMD`).
//   3. Reboots the guest (`--reboot 1`) so XP mounts `D:\` and executes INSTALL.CMD
//      automatically with zero post-reboot keyboard input.
//   4. Captures proof PNGs and optionally saves a brotli-compressed VDS1 snapshot.
//
// Usage:
//   node tooling/inject-guest-drivers.mjs [options]
//     --snapshot PRESET_OR_PATH   (default: winxp)
//     --vibebox PATH              (default: /home/dev/.local/bin/vibebox)
//     --png-dir DIR               (default: /home/dev/.cache/vibebox/snapshots/ephemeral/inject-guest-drivers)
//     --save-out PATH             (optional .vds or .vds.br output path)
//     --reboot-wait-ms N          (default: 40000)
//     --mode start|bind           (default: start; 'bind' also writes Enum\PCI and Control\Class)
//     --start none|vibevbe|vibeac97|both  (default: both; 'none' stops before sc start)
//     --vext PATH_OR_NAME         (optional --vext override for raw .vds snapshots)
//     --keep-image                (keep the generated FAT16 image)
//     --dry-run                   (build image and print vibebox command only)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DEFAULT_VIBEBOX = '/home/dev/.cache/vibeos-cargo-target/release/vibebox';
const DEFAULT_PNG_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/inject-guest-drivers';

const ASSETS = [
	{ src: join(REPO_ROOT, 'windows-drivers', 'bochs-vbe', 'vibevbe.sys'), dst: 'VIBEVBE.SYS' },
	{ src: join(REPO_ROOT, 'windows-drivers', 'bochs-vbe', 'vibevbe.inf'), dst: 'VIBEVBE.INF' },
	{ src: join(REPO_ROOT, 'windows-drivers', 'ac97', 'vibeac97.sys'), dst: 'VIBEAC97.SYS' },
	{ src: join(REPO_ROOT, 'windows-drivers', 'ac97', 'vibeac97.inf'), dst: 'VIBEAC97.INF' },
	{ src: join(REPO_ROOT, 'tooling', 'driver-signing', 'vibeos-codesign.cer'), dst: 'VIBEOS.CER' },
];

function parseArgs(argv) {
	const opts = {
		snapshot: 'winxp',
		vibebox: existsSync(DEFAULT_VIBEBOX) ? DEFAULT_VIBEBOX : 'vibebox',
		pngDir: DEFAULT_PNG_DIR,
		saveOut: null,
		rebootWaitMs: 40000,
		mode: 'start',
		start: 'both',
		vext: null,
		keepImage: false,
		dryRun: false,
		imageOut: null,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
			return argv[++i];
		};
		switch (a) {
			case '--snapshot':
				opts.snapshot = next();
				break;
			case '--vibebox':
				opts.vibebox = next();
				break;
			case '--png-dir':
				opts.pngDir = resolve(next());
				break;
			case '--save-out':
				opts.saveOut = resolve(next());
				break;
			case '--reboot-wait-ms':
				opts.rebootWaitMs = Number(next());
				break;
			case '--mode':
				opts.mode = next();
				break;
			case '--start':
				opts.start = next();
				if (!['none', 'vibevbe', 'vibeac97', 'both'].includes(opts.start)) {
					throw new Error(`invalid --start value: ${opts.start} (expected none|vibevbe|vibeac97|both)`);
				}
				break;
			case '--vext':
				opts.vext = next();
				break;
			case '--image-out':
				opts.imageOut = resolve(next());
				break;
			case '--keep-image':
				opts.keepImage = true;
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			case '-h':
			case '--help':
				console.log(`Usage: node tooling/inject-guest-drivers.mjs [options]
  --snapshot PRESET_OR_PATH   Snapshot preset or .vds[.br] path (default: winxp)
  --vibebox PATH              vibebox binary (default: ${DEFAULT_VIBEBOX})
  --png-dir DIR               Directory for pre/post-reboot PNG screenshots
  --save-out PATH             Save raw .vds (and brotli-compress if ending in .br)
  --reboot-wait-ms N          Wait time in ms after --reboot 1 (default: 40000)
  --mode start|bind           Service install mode (default: start)
  --start none|vibevbe|vibeac97|both  Which driver(s) Phase 2 starts (default: both)
  --vext PATH_OR_NAME         Optional --vext argument for vibebox
  --image-out PATH            Explicit path for generated FAT16 image
  --keep-image                Do not delete the generated FAT16 image
  --dry-run                   Build FAT16 image and print vibebox command without running`);
				process.exit(0);
			default:
				throw new Error(`unknown option: ${a}`);
		}
	}
	return opts;
}

function generateBindCmd() {
	const lines = [
		'@echo off',
		'set DEST=C:\\VIBEOS\\Drivers',
		'set BLOG=%DEST%\\bind.log',
		'echo === VibeOSBind SYSTEM start === > "%BLOG%"',
		'echo USER=%USERNAME% DOMAIN=%USERDOMAIN% PROFILE=%USERPROFILE% >> "%BLOG%"',
		'for /f "delims=" %%K in (\'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02" 2^>nul ^| findstr /i "HKEY_LOCAL_MACHINE"\') do (',
		'  echo VBE1: %%K >> "%BLOG%"',
		'  reg add "%%K" /v Service /t REG_SZ /d "vibevbe" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Class /t REG_SZ /d "Display" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v ClassGUID /t REG_SZ /d "{4d36e968-e325-11ce-bfc1-08002be10318}" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Driver /t REG_SZ /d "{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /f >> "%BLOG%" 2>&1',
		')',
		'for /f "delims=" %%K in (\'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_1234&DEV_1111&SUBSYS_11111234&REV_02" 2^>nul ^| findstr /i "HKEY_LOCAL_MACHINE"\') do (',
		'  echo VBE2: %%K >> "%BLOG%"',
		'  reg add "%%K" /v Service /t REG_SZ /d "vibevbe" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Class /t REG_SZ /d "Display" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v ClassGUID /t REG_SZ /d "{4d36e968-e325-11ce-bfc1-08002be10318}" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Driver /t REG_SZ /d "{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /f >> "%BLOG%" 2>&1',
		')',
		'for /f "delims=" %%K in (\'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_8086&DEV_2415&SUBSYS_24158086&REV_01" 2^>nul ^| findstr /i "HKEY_LOCAL_MACHINE"\') do (',
		'  echo AC97: %%K >> "%BLOG%"',
		'  reg add "%%K" /v Service /t REG_SZ /d "vibeac97" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Class /t REG_SZ /d "MEDIA" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v ClassGUID /t REG_SZ /d "{4d36e96c-e325-11ce-bfc1-08002be10318}" /f >> "%BLOG%" 2>&1',
		'  reg add "%%K" /v Driver /t REG_SZ /d "{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000" /f >> "%BLOG%" 2>&1',
		')',
		'echo === VibeOSBind done === >> "%BLOG%"',
		'',
	];
	return lines.join('\r\n');
}

function generatePhase2Cmd(startMode) {
	const lines = [
		'@echo off',
		'mode con: cols=100 lines=55',
		'cls',
		'set DEST=C:\\VIBEOS\\Drivers',
		'set LOG=%DEST%\\phase2.log',
		'set BIND=%DEST%\\BIND.CMD',
		'set BLOG=%DEST%\\bind.log',
		'set SP3CAB=C:\\WINDOWS\\Driver Cache\\i386\\sp3.cab',
		'set CAB=C:\\WINDOWS\\Driver Cache\\i386\\driver.cab',
		'echo === vibeOS XP Phase 2 (Desktop Context, start=' + startMode + ') ===',
		'echo === vibeOS XP Phase 2 (Desktop Context, start=' + startMode + ') === > "%LOG%"',
		'echo [0] Expanding missing audio dependencies from sp3.cab...',
		'if not exist C:\\WINDOWS\\system32\\drivers\\portcls.sys expand "%SP3CAB%" -F:portcls.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\drivers\\portcls.sys expand "%CAB%" -F:portcls.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\drivers\\drmk.sys expand "%SP3CAB%" -F:drmk.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\drivers\\drmk.sys expand "%CAB%" -F:drmk.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\drivers\\wdmaud.sys expand "%SP3CAB%" -F:wdmaud.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\drivers\\wdmaud.sys expand "%CAB%" -F:wdmaud.sys C:\\WINDOWS\\system32\\drivers\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\wdmaud.drv expand "%SP3CAB%" -F:wdmaud.drv C:\\WINDOWS\\system32\\ >nul 2>&1',
		'if not exist C:\\WINDOWS\\system32\\wdmaud.drv expand "%CAB%" -F:wdmaud.drv C:\\WINDOWS\\system32\\ >nul 2>&1',
		'dir /b C:\\WINDOWS\\system32\\drivers\\vibe*.sys C:\\WINDOWS\\system32\\drivers\\portcls.sys C:\\WINDOWS\\system32\\drivers\\drmk.sys C:\\WINDOWS\\system32\\drivers\\wdmaud.sys C:\\WINDOWS\\system32\\wdmaud.drv',
		'',
		'echo [1] Creating kernel driver services...',
		'sc delete vibevbe >nul 2>&1',
		'sc delete vibeac97 >nul 2>&1',
		'sc create vibevbe type= kernel start= demand error= ignore binPath= system32\\drivers\\vibevbe.sys group= Video DisplayName= "vibeOS Bochs VBE Display Miniport"',
		'sc create vibeac97 type= kernel start= demand error= normal binPath= system32\\drivers\\vibeac97.sys group= "Extended Base" DisplayName= "vibeOS Intel ICH AC97 Audio Miniport"',
		'',
		'echo [2] Binding Enum\\PCI as NT AUTHORITY\\SYSTEM via VibeOSBind...',
		'if exist "%BLOG%" del /f /q "%BLOG%" >nul 2>&1',
		'sc delete VibeOSBind >nul 2>&1',
		'sc create VibeOSBind type= own start= demand binPath= "cmd.exe /c %BIND%"',
		'sc start VibeOSBind >nul 2>&1',
		'if exist "%BLOG%" (type "%BLOG%" & type "%BLOG%" >> "%LOG%") else (echo [WARN] bind.log missing & echo [WARN] bind.log missing >> "%LOG%")',
		'sc delete VibeOSBind >nul 2>&1',
		'',
	];

	if (startMode === 'none') {
		lines.push('echo [3] Ready for sc start (--start none).');
	} else {
		lines.push('echo [3] Starting driver service(s): ' + startMode);
		if (startMode === 'vibevbe' || startMode === 'both') {
			lines.push('echo --- sc start vibevbe ---');
			lines.push('echo --- sc start vibevbe --- >> "%LOG%"');
			lines.push('sc start vibevbe > "%DEST%\\vbe_start.log" 2>&1');
			lines.push('type "%DEST%\\vbe_start.log"');
			lines.push('type "%DEST%\\vbe_start.log" >> "%LOG%"');
		}
		if (startMode === 'vibeac97' || startMode === 'both') {
			lines.push('echo --- sc start vibeac97 ---');
			lines.push('echo --- sc start vibeac97 --- >> "%LOG%"');
			lines.push('sc start vibeac97 > "%DEST%\\ac97_start.log" 2>&1');
			lines.push('type "%DEST%\\ac97_start.log"');
			lines.push('type "%DEST%\\ac97_start.log" >> "%LOG%"');
		}
	}

	lines.push(
		'',
		'echo [4] sc query type= driver (filtered):',
		'sc query type= driver | findstr /i "vibevbe vibeac97 VgaSave STATE WIN32_EXIT_CODE"',
		'sc query vibevbe | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE SERVICE_EXIT_CODE" >> "%LOG%"',
		'sc query vibevbe | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE SERVICE_EXIT_CODE"',
		'sc query vibeac97 | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE SERVICE_EXIT_CODE" >> "%LOG%"',
		'sc query vibeac97 | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE SERVICE_EXIT_CODE"',
		'sc query VgaSave | findstr /i "SERVICE_NAME STATE"',
		'',
		'echo [5] Enum\\PCI VBE1 check:',
		'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02" /s 2>&1 | findstr /i "Service Class Driver HKEY_"',
		'echo [6] Enum\\PCI AC97 check:',
		'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_8086&DEV_2415&SUBSYS_24158086&REV_01" /s 2>&1 | findstr /i "Service Class Driver HKEY_"',
		'echo === PHASE 2 DONE ===',
		'',
	);
	return lines.join('\r\n');
}

function generateInstallCmd(mode) {
	const lines = [
		'@echo off',
		'set DEST=C:\\VIBEOS\\Drivers',
		'if not exist "%DEST%" mkdir "%DEST%"',
		'echo === vibeOS XP Phase 1 (RunOnce) ===',
		'copy /y D:\\*.* "%DEST%\\" >nul 2>&1',
		'copy /y D:\\VIBEVBE.SYS C:\\WINDOWS\\system32\\drivers\\vibevbe.sys',
		'copy /y D:\\VIBEAC97.SYS C:\\WINDOWS\\system32\\drivers\\vibeac97.sys',
		'echo [p1] writing Control\\Class...',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v InstalledDisplayDrivers /t REG_MULTI_SZ /d "framebuf" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v VgaCompatible /t REG_DWORD /d 1 /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v DefaultSettings.XResolution /t REG_DWORD /d 1024 /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v DefaultSettings.YResolution /t REG_DWORD /d 768 /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v DefaultSettings.BitsPerPel /t REG_DWORD /d 32 /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v DefaultSettings.VRefresh /t REG_DWORD /d 60 /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000" /v DriverDesc /t REG_SZ /d "Bochs/QEMU VBE Display Adapter (vibeOS)" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000" /v AssociatedFilters /t REG_SZ /d "wdmaud,swmidi,redbook" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000" /v Driver /t REG_SZ /d "vibeac97.sys" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000" /v NTMPDriver /t REG_SZ /d "vibeac97.sys,sbemul.sys" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000" /v DriverDesc /t REG_SZ /d "Intel 82801AA (ICH) AC97 Audio Controller (vibeOS)" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers" /v SubClasses /t REG_SZ /d "wave,midi,mixer" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\wave\\wdmaud.drv" /v Driver /t REG_SZ /d "wdmaud.drv" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\wave\\wdmaud.drv" /v Description /t REG_SZ /d "Intel 82801AA (ICH) AC97 Audio Controller (vibeOS)" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\midi\\wdmaud.drv" /v Driver /t REG_SZ /d "wdmaud.drv" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\midi\\wdmaud.drv" /v Description /t REG_SZ /d "Intel 82801AA (ICH) AC97 Audio Controller (vibeOS)" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\mixer\\wdmaud.drv" /v Driver /t REG_SZ /d "wdmaud.drv" /f >nul 2>&1',
		'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e96c-e325-11ce-bfc1-08002be10318}\\0000\\Drivers\\mixer\\wdmaud.drv" /v Description /t REG_SZ /d "Intel 82801AA (ICH) AC97 Audio Controller (vibeOS)" /f >nul 2>&1',
		'echo [p1] launching PHASE2.CMD...',
		'start "vibeOS Driver Phase 2" cmd.exe /k "%DEST%\\PHASE2.CMD"',
		'',
	];
	return lines.join('\r\n');
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	mkdirSync(opts.pngDir, { recursive: true });

	for (const asset of ASSETS) {
		if (!existsSync(asset.src)) {
			throw new Error(`missing driver asset: ${asset.src}`);
		}
	}

	const stageDir = join(opts.pngDir, `stage-${process.pid}`);
	mkdirSync(stageDir, { recursive: true });

	const installCmdPath = join(stageDir, 'INSTALL.CMD');
	writeFileSync(installCmdPath, generateInstallCmd(opts.mode), 'ascii');
	const phase2CmdPath = join(stageDir, 'PHASE2.CMD');
	writeFileSync(phase2CmdPath, generatePhase2Cmd(opts.start), 'ascii');
	const bindCmdPath = join(stageDir, 'BIND.CMD');
	writeFileSync(bindCmdPath, generateBindCmd(), 'ascii');

	const imgPath = opts.imageOut || join(opts.pngDir, 'vibeos-drivers.img');
	const hdArgs = [
		join(__dirname, 'build-driver-hd.py'),
		'--out',
		imgPath,
		'--label',
		'VIBEOSDRV',
		...ASSETS.map((a) => `${a.src}:${a.dst}`),
		`${installCmdPath}:INSTALL.CMD`,
		`${phase2CmdPath}:PHASE2.CMD`,
		`${bindCmdPath}:BIND.CMD`,
	];
	execFileSync('python3', hdArgs, { stdio: 'inherit' });

	const preRebootPng = join(opts.pngDir, 'pre-reboot.png');
	const postRebootPng = join(opts.pngDir, 'post-reboot.png');

	const args = ['run', '--engine=rust', opts.snapshot];
	if (opts.vext) {
		args.push('--vext', opts.vext);
	}
	args.push(
		'--disk',
		`0x81=${imgPath}`,
		'--ms',
		'1500',
		'--key',
		'win+r',
		'--ms',
		'1000',
		'--type',
		'cmd\\r',
		'--ms',
		'2000',
		'--type',
		'reg add HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce /v VibeOSDrvInstall /t REG_SZ /d "cmd.exe /c D:\\INSTALL.CMD" /f\\r',
		'--ms',
		'4000',
		'--type',
		'reg query HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce /v VibeOSDrvInstall\\r',
		'--ms',
		'2000',
		'--png',
		preRebootPng,
		'--type',
		'shutdown -r -t 1\\r',
		'--ms',
		String(opts.rebootWaitMs),
		'--png',
		postRebootPng,
	);

	let rawSavePath = null;
	if (opts.saveOut) {
		rawSavePath = opts.saveOut.endsWith('.br') ? opts.saveOut.slice(0, -3) : opts.saveOut;
		mkdirSync(dirname(rawSavePath), { recursive: true });
		args.push('--save', rawSavePath);
	}

	console.log(`[inject-guest-drivers] ${opts.vibebox} ${args.join(' ')}`);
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
			console.log(`[inject-guest-drivers] compressed ${opts.saveOut} (${compressed.length} bytes, sha256=${sha256})`);
			rmSync(rawSavePath, { force: true });
		} else {
			const sz = statSync(rawSavePath).size;
			const sha256 = createHash('sha256').update(readFileSync(rawSavePath)).digest('hex');
			console.log(`[inject-guest-drivers] saved ${rawSavePath} (${sz} bytes, sha256=${sha256})`);
		}
	}

	rmSync(stageDir, { recursive: true, force: true });
	if (!opts.keepImage && !opts.imageOut) {
		rmSync(imgPath, { force: true });
	}
}

main();
