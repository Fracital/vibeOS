#!/usr/bin/env node
// Zero-reboot, zero-NIC, zero-disk base64 live injector for Windows XP in vibeBox.
// Uses MSXML2.DOMDocument (bin.base64) + ADODB.Stream via cscript //nologo.
//
// Usage:
//   node tooling/xp-live-b64-inject.mjs [options]
//     --snapshot PRESET_OR_PATH   (default: winxp)
//     --vibebox PATH              (default: /home/dev/.cache/vibeos-cargo-target/release/vibebox)
//     --file LOCAL_PATH:GUEST_PATH (repeatable; defaults to SETBLISS.EXE)
//     --chunk N                   (base64 chars per echo line, default: 120)
//     --wait-ms N                 (ms after each chunk, default: 250)
//     --png-dir DIR               (output screenshot directory)
//     --save-out PATH             (optional .vds or .vds.br output path)
//     --run-bliss                 (execute C:\VIBEOS\SETBLISS.EXE after decoding)
//     --dry-run                   (print command summary without launching vibebox)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_VIBEBOX = '/home/dev/.cache/vibeos-cargo-target/release/vibebox';
const DEFAULT_SETBLISS = '/home/dev/.cache/vibebox/snapshots/ephemeral/SETBLISS.EXE';
const DEFAULT_PNG_DIR = '/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65';

function parseArgs(argv) {
	const opts = {
		snapshot: 'winxp',
		vibebox: existsSync(DEFAULT_VIBEBOX) ? DEFAULT_VIBEBOX : 'vibebox',
		files: [],
		chunk: 120,
		waitMs: 250,
		pngDir: DEFAULT_PNG_DIR,
		saveOut: null,
		runBliss: true,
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
			case '--file': {
				const spec = next();
				const idx = spec.indexOf(':');
				if (idx === -1) throw new Error(`expected LOCAL:GUEST for --file, got ${spec}`);
				opts.files.push({ local: resolve(spec.slice(0, idx)), guest: spec.slice(idx + 1) });
				break;
			}
			case '--chunk':
				opts.chunk = Number(next());
				break;
			case '--wait-ms':
				opts.waitMs = Number(next());
				break;
			case '--png-dir':
				opts.pngDir = resolve(next());
				break;
			case '--save-out':
				opts.saveOut = resolve(next());
				break;
			case '--no-bliss':
				opts.runBliss = false;
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			default:
				throw new Error(`unknown option: ${a}`);
		}
	}
	if (opts.files.length === 0) {
		opts.files.push({ local: DEFAULT_SETBLISS, guest: 'C:\\VIBEOS\\SETBLISS.EXE' });
	}
	return opts;
}

function appendB64Steps(args, localPath, guestPath, idx, chunkSize, waitMs) {
	const raw = readFileSync(localPath);
	const b64 = raw.toString('base64');
	const b64Guest = `C:\\VIBEOS\\f${idx}.b64`;
	const lines = [];
	for (let off = 0; off < b64.length; off += chunkSize) {
		lines.push(b64.slice(off, off + chunkSize));
	}
	console.log(`[xp-live-b64-inject] ${localPath} (${raw.length} B) -> ${guestPath} (${lines.length} chunks, b64=${b64.length})`);
	args.push('--type', `del ${b64Guest} 2>nul\\r`, '--ms', '400');
	for (const line of lines) {
		// Redirect BEFORE echo so a trailing digit never turns into a cmd.exe fd redirect (e.g. 2>>).
		args.push('--type', `>>${b64Guest} echo ${line}\\r`, '--ms', String(waitMs));
	}
	args.push(
		'--type',
		`cscript //nologo C:\\VIBEOS\\b64.vbs ${b64Guest} ${guestPath}\\r`,
		'--ms',
		'2500',
		'--type',
		`for %I in (${guestPath}) do @echo FILE=${guestPath} SIZE=%~zI EXPECTED=${raw.length}\\r`,
		'--ms',
		'1000',
	);
	return raw.length;
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	mkdirSync(opts.pngDir, { recursive: true });

	const vbsLines = [
		'Set fso=CreateObject("Scripting.FileSystemObject")',
		'Set f=fso.OpenTextFile(WScript.Arguments(0),1):t=f.ReadAll:f.Close',
		'Set d=CreateObject("MSXML2.DOMDocument").createElement("b"):d.DataType="bin.base64":d.Text=t:b=d.NodeTypedValue',
		'Set o=fso.CreateTextFile(WScript.Arguments(1),True,False)',
		'For i=1 To LenB(b):o.Write Chr(AscB(MidB(b,i,1))):Next:o.Close',
	];

	const cmdPng = join(opts.pngDir, 'winxp_b64_cmd.png');
	const blissPng = join(opts.pngDir, 'winxp_bliss_verified.png');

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
		'mkdir C:\\VIBEOS 2>nul\\r',
		'--ms',
		'600',
		'--type',
		`>C:\\VIBEOS\\b64.vbs echo ${vbsLines[0]}\\r`,
		'--ms',
		'400',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[1]}\\r`,
		'--ms',
		'400',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[2]}\\r`,
		'--ms',
		'400',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[3]}\\r`,
		'--ms',
		'400',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[4]}\\r`,
		'--ms',
		'600',
	];

	for (let i = 0; i < opts.files.length; i++) {
		appendB64Steps(args, opts.files[i].local, opts.files[i].guest, i, opts.chunk, opts.waitMs);
	}

	if (opts.runBliss) {
		args.push('--type', 'C:\\VIBEOS\\SETBLISS.EXE\\r', '--ms', '3000');
	}
	args.push('--png', cmdPng);
	args.push('--type', 'exit\\r', '--ms', '3000', '--png', blissPng);

	let rawSavePath = null;
	if (opts.saveOut) {
		rawSavePath = opts.saveOut.endsWith('.br') ? opts.saveOut.slice(0, -3) : opts.saveOut;
		mkdirSync(dirname(rawSavePath), { recursive: true });
		args.push('--save', rawSavePath);
	}

	console.log(`[xp-live-b64-inject] ${opts.vibebox} (${args.length} argv entries)`);
	if (opts.dryRun) {
		return;
	}

	execFileSync(opts.vibebox, args, { stdio: 'inherit' });

	if (opts.saveOut && rawSavePath && existsSync(rawSavePath)) {
		if (opts.saveOut.endsWith('.br')) {
			const compressed = zlib.brotliCompressSync(readFileSync(rawSavePath), {
				params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
			});
			writeFileSync(opts.saveOut, compressed);
			const sha256 = createHash('sha256').update(compressed).digest('hex');
			console.log(`[xp-live-b64-inject] compressed ${opts.saveOut} (${compressed.length} bytes, sha256=${sha256})`);
			rmSync(rawSavePath, { force: true });
		} else {
			console.log(`[xp-live-b64-inject] saved ${rawSavePath} (${statSync(rawSavePath).size} bytes)`);
		}
	}
}

main();
