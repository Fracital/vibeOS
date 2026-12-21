#!/usr/bin/env node
// Zero-reboot live HTTP injector for Windows XP / XP x64 in vibeBox.
//
// Once SlirpNatStack (10.0.2.2:8080) is live in vibebox, this script:
//   1. Serves SETBLISS.EXE, vibevbe.{sys,inf}, vibeac97.{sys,inf}, and
//      stage_guest_suite_{x86,x64}.exe on 127.0.0.1:<port>.
//   2. Connects to a booted winxp / winxp-x64 snapshot with ZERO cold reboot,
//      opens cmd.exe, and downloads payloads over http://10.0.2.2:<port>/ using
//      a generated VBScript helper (MSXML2.XMLHTTP + ADODB.Stream).
//   3. Runs SETBLISS.EXE to paint the classic green-hills Bliss.bmp wallpaper.
//   4. Expands the 5 verified audio dependencies from
//      C:\WINDOWS\Driver Cache\i386\sp3.cab (drmk.sys, drmkaud.sys, portcls.sys,
//      wdmaud.drv, wdmaud.sys) into system32 / system32\drivers.
//   5. Copies vibevbe.sys & vibeac97.sys, creates/starts both services, prints
//      sc query output, optionally runs stage_guest_suite, and launches moviemk.exe.
//
// Usage:
//   node tooling/xp-live-http-inject.mjs [options]
//     --snapshot PRESET_OR_PATH   (default: winxp)
//     --vibebox PATH              (default: /home/dev/.cache/vibeos-cargo-target/release/vibebox)
//     --port N                    (default: 0, ephemeral)
//     --proxy-host IP             (default: 10.0.2.2)
//     --png-dir DIR               (default: /home/dev/.cache/vibebox/snapshots/ephemeral/xp-live-http-inject)
//     --save-out PATH             (optional .vds or .vds.br output path)
//     --skip-suite                (do not run stage_guest_suite_{x86,x64}.exe)
//     --dry-run                   (verify files, print URLs and vibebox command, do not launch)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DEFAULT_VIBEBOX = '/home/dev/.cache/vibeos-cargo-target/release/vibebox';
const DEFAULT_PNG_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/xp-live-http-inject';

const SP3_AUDIO_DRIVERS = [
	{ name: 'portcls.sys', dest: 'C:\\WINDOWS\\system32\\drivers\\' },
	{ name: 'drmk.sys', dest: 'C:\\WINDOWS\\system32\\drivers\\' },
	{ name: 'drmkaud.sys', dest: 'C:\\WINDOWS\\system32\\drivers\\' },
	{ name: 'wdmaud.sys', dest: 'C:\\WINDOWS\\system32\\drivers\\' },
	{ name: 'wdmaud.drv', dest: 'C:\\WINDOWS\\system32\\' },
];

function getPayloads(isX64, skipSuite) {
	const items = [
		{ name: 'SETBLISS.EXE', path: '/home/dev/.cache/vibebox/snapshots/ephemeral/SETBLISS.EXE', required: true },
		{ name: 'vibevbe.sys', path: join(REPO_ROOT, 'windows-drivers', 'bochs-vbe', 'vibevbe.sys'), required: true },
		{ name: 'vibevbe.inf', path: join(REPO_ROOT, 'windows-drivers', 'bochs-vbe', 'vibevbe.inf'), required: true },
		{ name: 'vibeac97.sys', path: join(REPO_ROOT, 'windows-drivers', 'ac97', 'vibeac97.sys'), required: true },
		{ name: 'vibeac97.inf', path: join(REPO_ROOT, 'windows-drivers', 'ac97', 'vibeac97.inf'), required: true },
	];
	if (!skipSuite) {
		const suiteName = isX64 ? 'stage_guest_suite_x64.exe' : 'stage_guest_suite_x86.exe';
		items.push({
			name: suiteName,
			path: join('/home/dev/.cache/vibebox/guest-suite', suiteName),
			required: false,
		});
	}
	return items;
}

function parseArgs(argv) {
	const opts = {
		snapshot: 'winxp',
		vibebox: existsSync(DEFAULT_VIBEBOX) ? DEFAULT_VIBEBOX : 'vibebox',
		port: 0,
		proxyHost: '10.0.2.2',
		pngDir: DEFAULT_PNG_DIR,
		saveOut: null,
		skipSuite: false,
		dryRun: false,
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
			case '--port':
				opts.port = Number(next());
				break;
			case '--proxy-host':
				opts.proxyHost = next();
				break;
			case '--png-dir':
				opts.pngDir = resolve(next());
				break;
			case '--save-out':
				opts.saveOut = resolve(next());
				break;
			case '--skip-suite':
				opts.skipSuite = true;
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			case '-h':
			case '--help':
				console.log(`Usage: node tooling/xp-live-http-inject.mjs [options]
  --snapshot PRESET_OR_PATH   Preset or snapshot path (default: winxp)
  --vibebox PATH              vibebox binary (default: ${DEFAULT_VIBEBOX})
  --port N                    Local HTTP server port (default: 0, ephemeral)
  --proxy-host IP             Guest-reachable host IP (default: 10.0.2.2)
  --png-dir DIR               Screenshot output directory
  --save-out PATH             Optional .vds or .vds.br output path
  --skip-suite                Skip running stage_guest_suite_{x86,x64}.exe
  --dry-run                   Print served payloads and vibebox command without running`);
				process.exit(0);
			default:
				throw new Error(`unknown option: ${a}`);
		}
	}
	return opts;
}

function generateDownloadVbs() {
	return [
		'url = WScript.Arguments(0)',
		'dst = WScript.Arguments(1)',
		'Set http = CreateObject("MSXML2.XMLHTTP")',
		'http.Open "GET", url, False',
		'http.Send',
		'If http.Status <> 200 Then WScript.Quit 1',
		'Set s = CreateObject("ADODB.Stream")',
		's.Type = 1',
		's.Open',
		's.Write http.ResponseBody',
		's.SaveToFile dst, 2',
		's.Close',
		'',
	].join('\r\n');
}

function generateFetchCmd(baseUrl, payloads, isX64, skipSuite) {
	const lines = [
		'@echo off',
		'set DEST=C:\\VIBEOS\\LiveInject',
		'set SP3CAB=C:\\WINDOWS\\Driver Cache\\i386\\sp3.cab',
		'if not exist "%DEST%" mkdir "%DEST%"',
		'echo [1] Downloading payloads from ' + baseUrl,
	];
	for (const item of payloads) {
		lines.push(`cscript //nologo "%DEST%\\dl.vbs" "${baseUrl}/${item.name}" "%DEST%\\${item.name}"`);
	}
	lines.push(
		'echo [2] Applying classic Bliss wallpaper...',
		'if exist "%DEST%\\SETBLISS.EXE" "%DEST%\\SETBLISS.EXE"',
		'echo [3] Expanding audio dependencies from sp3.cab...',
	);
	for (const drv of SP3_AUDIO_DRIVERS) {
		lines.push(`if not exist "${drv.dest}${drv.name}" expand "%SP3CAB%" -F:${drv.name} "${drv.dest}" >nul 2>&1`);
	}
	lines.push(
		'echo [4] Installing and starting vibevbe + vibeac97...',
		'if exist "%DEST%\\vibevbe.sys" copy /y "%DEST%\\vibevbe.sys" C:\\WINDOWS\\system32\\drivers\\vibevbe.sys >nul',
		'if exist "%DEST%\\vibeac97.sys" copy /y "%DEST%\\vibeac97.sys" C:\\WINDOWS\\system32\\drivers\\vibeac97.sys >nul',
		'sc delete vibevbe >nul 2>&1',
		'sc delete vibeac97 >nul 2>&1',
		'sc create vibevbe type= kernel start= demand error= ignore binPath= system32\\drivers\\vibevbe.sys group= Video DisplayName= "vibeOS Bochs VBE Display Miniport"',
		'sc create vibeac97 type= kernel start= demand error= normal binPath= system32\\drivers\\vibeac97.sys group= "Extended Base" DisplayName= "vibeOS Intel ICH AC97 Audio Miniport"',
		'sc start vibevbe',
		'sc start vibeac97',
		'sc query vibevbe | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE"',
		'sc query vibeac97 | findstr /i "SERVICE_NAME STATE WIN32_EXIT_CODE"',
	);
	if (!skipSuite) {
		const suiteName = isX64 ? 'stage_guest_suite_x64.exe' : 'stage_guest_suite_x86.exe';
		lines.push(`if exist "%DEST%\\${suiteName}" "%DEST%\\${suiteName}"`);
	}
	lines.push('echo === LIVE INJECT DONE ===', '');
	return lines.join('\r\n');
}

function startServer(fileMap, port) {
	return new Promise((resolveServer, rejectServer) => {
		const server = http.createServer((req, res) => {
			const rawPath = (req.url || '/').split('?')[0].replace(/^\/+/, '');
			const entry = fileMap.get(rawPath);
			if (!entry) {
				res.writeHead(404, { 'Content-Type': 'text/plain' });
				res.end('Not found\n');
				return;
			}
			if (entry.content !== undefined) {
				res.writeHead(200, {
					'Content-Type': 'text/plain; charset=ascii',
					'Content-Length': Buffer.byteLength(entry.content),
					'Cache-Control': 'no-cache',
				});
				res.end(entry.content);
				return;
			}
			const st = statSync(entry.path);
			res.writeHead(200, {
				'Content-Type': 'application/octet-stream',
				'Content-Length': st.size,
				'Cache-Control': 'no-cache',
			});
			createReadStream(entry.path).pipe(res);
		});
		server.on('error', rejectServer);
		server.listen(port, '127.0.0.1', () => {
			const addr = server.address();
			resolveServer({ server, port: addr.port });
		});
	});
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const isX64 = opts.snapshot.toLowerCase().includes('x64');
	const allPayloads = getPayloads(isX64, opts.skipSuite);
	const payloads = [];
	for (const item of allPayloads) {
		if (existsSync(item.path)) {
			payloads.push(item);
		} else if (item.required && !opts.dryRun) {
			throw new Error(`missing required payload: ${item.path}`);
		} else {
			console.warn(`[xp-live-http-inject] warning: missing optional payload ${item.path}`);
		}
	}

	const fileMap = new Map();
	for (const item of payloads) {
		fileMap.set(item.name, { path: item.path });
	}
	fileMap.set('dl.vbs', { content: generateDownloadVbs() });

	const { server, port } = await startServer(fileMap, opts.port);
	const baseUrl = `http://${opts.proxyHost}:${port}`;
	fileMap.set('LIVE.CMD', { content: generateFetchCmd(baseUrl, payloads, isX64, opts.skipSuite) });

	console.log(`[xp-live-http-inject] serving ${fileMap.size} files on 127.0.0.1:${port} (guest URL: ${baseUrl}/)`);
	for (const item of payloads) {
		console.log(`  - ${item.name} -> ${item.path}`);
	}

	mkdirSync(opts.pngDir, { recursive: true });
	const driversPng = join(opts.pngDir, 'winxp_drivers_status.png');
	const blissPng = join(opts.pngDir, 'winxp_bliss_verified.png');
	const movieMakerPng = join(opts.pngDir, 'winxp_moviemaker_ok.png');

	const bootstrapCmd = [
		'mkdir C:\\VIBEOS\\LiveInject 2>nul',
		`echo url=WScript.Arguments(0):dst=WScript.Arguments(1):Set h=CreateObject("MSXML2.XMLHTTP"):h.Open "GET",url,False:h.Send:Set s=CreateObject("ADODB.Stream"):s.Type=1:s.Open:s.Write h.ResponseBody:s.SaveToFile dst,2:s.Close > C:\\VIBEOS\\LiveInject\\dl.vbs`,
		`cscript //nologo C:\\VIBEOS\\LiveInject\\dl.vbs ${baseUrl}/LIVE.CMD C:\\VIBEOS\\LiveInject\\LIVE.CMD`,
		'C:\\VIBEOS\\LiveInject\\LIVE.CMD',
	];

	const args = [
		'run',
		'--engine=rust',
		opts.snapshot,
		'--ms',
		'1500',
		'--key',
		'win+r',
		'--ms',
		'1000',
		'--type',
		'cmd\\r',
		'--ms',
		'2500',
		'--type',
		`${bootstrapCmd[0]}\\r`,
		'--ms',
		'1000',
		'--type',
		`${bootstrapCmd[1]}\\r`,
		'--ms',
		'1500',
		'--type',
		`${bootstrapCmd[2]}\\r`,
		'--ms',
		'4000',
		'--type',
		`${bootstrapCmd[3]}\\r`,
		'--ms',
		'20000',
		'--png',
		driversPng,
		'--type',
		'exit\\r',
		'--ms',
		'3000',
		'--png',
		blissPng,
		'--key',
		'win+r',
		'--ms',
		'1000',
		'--type',
		'"C:\\Program Files\\Movie Maker\\moviemk.exe"\\r',
		'--ms',
		'6000',
		'--png',
		movieMakerPng,
	];

	let rawSavePath = null;
	if (opts.saveOut) {
		rawSavePath = opts.saveOut.endsWith('.br') ? opts.saveOut.slice(0, -3) : opts.saveOut;
		mkdirSync(dirname(rawSavePath), { recursive: true });
		args.push('--save', rawSavePath);
	}

	console.log(`[xp-live-http-inject] ${opts.vibebox} ${args.join(' ')}`);
	try {
		if (!opts.dryRun) {
			execFileSync(opts.vibebox, args, { stdio: 'inherit' });
			if (opts.saveOut && rawSavePath && existsSync(rawSavePath)) {
				if (opts.saveOut.endsWith('.br')) {
					const compressed = zlib.brotliCompressSync(readFileSync(rawSavePath), {
						params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
					});
					writeFileSync(opts.saveOut, compressed);
					const sha256 = createHash('sha256').update(compressed).digest('hex');
					console.log(`[xp-live-http-inject] compressed ${opts.saveOut} (${compressed.length} bytes, sha256=${sha256})`);
					rmSync(rawSavePath, { force: true });
				} else {
					const sz = statSync(rawSavePath).size;
					console.log(`[xp-live-http-inject] saved ${rawSavePath} (${sz} bytes)`);
				}
			}
		}
	} finally {
		server.close();
	}
}

main().catch((err) => {
	console.error(`[xp-live-http-inject] error: ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
});
