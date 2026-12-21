#!/usr/bin/env node
// Zero-reboot pure-FSO base64 injector for vibeac97.sys + sp3.cab audio deps on winxp.
// Uses VIBEBOX_TYPE_MS=2 (or env override) so 27,920 bytes streams in ~2-4 minutes.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const VIBEBOX = process.env.VIBEBOX || '/home/dev/.cache/vibeos-cargo-target/release/vibebox';
const PNG_DIR = process.env.PNG_DIR || '/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65';
const SAVE_OUT = process.env.SAVE_OUT || '/home/dev/.cache/vibebox/states/winxp-audio-attempt.vds.br';
const TYPE_MS = process.env.VIBEBOX_TYPE_MS || '2';
const CHUNK = Number(process.env.B64_CHUNK || '500');
const WAIT_MS = Number(process.env.CHUNK_WAIT_MS || '80');

const SYS_PATH = join(REPO_ROOT, 'windows-drivers', 'ac97', 'vibeac97.sys');
const GUEST_SYS = 'C:\\WINDOWS\\system32\\drivers\\vibeac97.sys';

function main() {
	if (!existsSync(SYS_PATH)) throw new Error(`missing ${SYS_PATH}`);
	mkdirSync(PNG_DIR, { recursive: true });
	const raw = readFileSync(SYS_PATH);
	const b64 = raw.toString('base64');
	const chunks = [];
	for (let i = 0; i < b64.length; i += CHUNK) chunks.push(b64.slice(i, i + CHUNK));

	console.log(`[xp-inject-audio] vibeac97.sys raw=${raw.length} B, b64=${b64.length} chars, chunks=${chunks.length}@${CHUNK}, VIBEBOX_TYPE_MS=${TYPE_MS}`);

	const vbsLines = [
		'Set fso=CreateObject("Scripting.FileSystemObject")',
		'Set f=fso.OpenTextFile(WScript.Arguments(0),1):t=f.ReadAll:f.Close',
		'Set d=CreateObject("MSXML2.DOMDocument").createElement("b"):d.DataType="bin.base64":d.Text=t:b=d.NodeTypedValue',
		'Set o=fso.CreateTextFile(WScript.Arguments(1),True,False)',
		'For i=1 To LenB(b):o.Write Chr(AscB(MidB(b,i,1))):Next:o.Close',
	];

	const scPng = join(PNG_DIR, 'winxp_vibeac97_sc.png');
	const mmPng = join(PNG_DIR, 'winxp_moviemaker_ok.png');
	const rawSave = SAVE_OUT.endsWith('.br') ? SAVE_OUT.slice(0, -3) : SAVE_OUT;
	mkdirSync(dirname(rawSave), { recursive: true });

	const args = [
		'run',
		'--engine=rust',
		'winxp',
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
		'mode con: cols=100 lines=45\\r',
		'--ms',
		'500',
		'--type',
		'mkdir C:\\VIBEOS 2>nul\\r',
		'--ms',
		'400',
		'--type',
		'set SP3=C:\\WINDOWS\\Driver Cache\\i386\\sp3.cab\\r',
		'--ms',
		'300',
		'--type',
		'expand "%SP3%" -F:portcls.sys C:\\WINDOWS\\system32\\drivers\\ >nul\\r',
		'--ms',
		'1000',
		'--type',
		'expand "%SP3%" -F:drmk.sys C:\\WINDOWS\\system32\\drivers\\ >nul\\r',
		'--ms',
		'800',
		'--type',
		'expand "%SP3%" -F:drmkaud.sys C:\\WINDOWS\\system32\\drivers\\ >nul\\r',
		'--ms',
		'800',
		'--type',
		'expand "%SP3%" -F:wdmaud.sys C:\\WINDOWS\\system32\\drivers\\ >nul\\r',
		'--ms',
		'800',
		'--type',
		'expand "%SP3%" -F:wdmaud.drv C:\\WINDOWS\\system32\\ >nul\\r',
		'--ms',
		'800',
		'--type',
		`>C:\\VIBEOS\\b64.vbs echo ${vbsLines[0]}\\r`,
		'--ms',
		'300',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[1]}\\r`,
		'--ms',
		'300',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[2]}\\r`,
		'--ms',
		'300',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[3]}\\r`,
		'--ms',
		'300',
		'--type',
		`>>C:\\VIBEOS\\b64.vbs echo ${vbsLines[4]}\\r`,
		'--ms',
		'400',
		'--type',
		'del C:\\VIBEOS\\ac97.b64 2>nul\\r',
		'--ms',
		'300',
	];

	for (const line of chunks) {
		args.push('--type', `>>C:\\VIBEOS\\ac97.b64 echo ${line}\\r`, '--ms', String(WAIT_MS));
	}

	args.push(
		'--type',
		`cscript //nologo C:\\VIBEOS\\b64.vbs C:\\VIBEOS\\ac97.b64 ${GUEST_SYS}\\r`,
		'--ms',
		'6000',
		'--type',
		`for %I in (${GUEST_SYS}) do @echo SIZE=%~zI EXPECTED=${raw.length}\\r`,
		'--ms',
		'800',
		'--type',
		'sc delete vibeac97 >nul 2>&1\\r',
		'--ms',
		'800',
		'--type',
		'sc create vibeac97 type= kernel start= demand binPath= system32\\drivers\\vibeac97.sys\\r',
		'--ms',
		'1500',
		'--type',
		'sc start vibeac97\\r',
		'--ms',
		'3000',
		'--type',
		'sc query vibeac97\\r',
		'--ms',
		'1500',
		'--png',
		scPng,
		'--type',
		'start "" "C:\\Program Files\\Movie Maker\\moviemk.exe"\\r',
		'--ms',
		'6000',
		'--png',
		mmPng,
		'--save',
		rawSave,
	);

	execFileSync(VIBEBOX, args, {
		stdio: 'inherit',
		env: { ...process.env, VIBEBOX_TYPE_MS: TYPE_MS },
	});

	if (existsSync(rawSave) && SAVE_OUT.endsWith('.br')) {
		const compressed = zlib.brotliCompressSync(readFileSync(rawSave), {
			params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
		});
		writeFileSync(SAVE_OUT, compressed);
		const sha256 = createHash('sha256').update(compressed).digest('hex');
		console.log(`[xp-inject-audio] compressed ${SAVE_OUT} (${compressed.length} B, sha256=${sha256})`);
		rmSync(rawSave, { force: true });
	}
}

main();
