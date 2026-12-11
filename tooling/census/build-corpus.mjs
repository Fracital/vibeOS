#!/usr/bin/env node
// Builds the binary corpus that rust/crates/vibe-census scans: every PE, NE and
// MZ file vibeOS ships or hosts, deduplicated by SHA-256 and stored zstd
// compressed under ~/.cache/vibeos-census/corpus (never /tmp: the corpus is
// reused across census runs and is several GB).
//
// Sources:
//   games     public/win32-games/**
//   programs  the Win32 catalog program packs (public/catalogs/index.json.br,
//             programs/<id>.vpack.br on edge, ~/.cache/vibeos-vpack when cached)
//   apps      portable apps (public/catalogs/apps-index.json.br, <id>.vapp.br)
//   disk:<os> the hosted disk images, streamed by tooling/census/edge-pull.py over
//             ssh (edge has no spare disk and no loop devices, so nothing is
//             extracted there)
//
// Layout:
//   corpus/blobs/<aa>/<sha256>.zst   file bytes
//   corpus/manifest.jsonl            one line per (blob, source path)
//   corpus/done.json                 sources already complete; reruns skip them
//
// Usage:
//   node tooling/census/build-corpus.mjs [--only=games,programs,apps,disk:win11]
//     [--out=~/.cache/vibeos-census/corpus] [--host=edge]

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { brotliDecompressSync, zstdCompressSync } from 'node:zlib';

const repoRoot = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const expandHome = (p) => p.replace(/^~/, homedir());
const outDir = resolve(expandHome(arg('out', '~/.cache/vibeos-census/corpus')));
const host = arg('host', 'edge');
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;
const edgeRoot = '/srv/static/pages.eli.gift/vibedos';
const edgeScript = '/tmp/vibeos-census-pull.py';
const vpackCache = join(homedir(), '.cache/vibeos-vpack');

// hosted disk images; osId matches public/catalogs/vm-dir-index.json.br
const DISKS = [
	{ os: 'win101', local: 'scripts/v86/images/windows101.img' },
	{ os: 'msdos4', local: 'scripts/v86/images/msdos4.img' },
	{ os: 'freedos', local: 'scripts/v86/images/freedos722.img' },
	{ os: 'msdos', image: 'images/msdos.img' },
	{ os: 'drdos9', image: 'images/drdos9_boot16_en.img' },
	{ os: 'win2', image: 'images/windows2.img' },
	{ os: 'win30', image: 'images/windows30.img' },
	{ os: 'win31', image: 'images/win31.img' },
	{ os: 'win95', image: 'images/win95.img' },
	{ os: 'win98', image: 'images/win98.img' },
	{ os: 'winme', image: 'images/winme.img' },
	{ os: 'winnt31', image: 'images/winnt31.img' },
	{ os: 'winnt351', image: 'images/winnt351.img' },
	{ os: 'winnt4', image: 'images/winnt4.img' },
	{ os: 'win2k', image: 'images/win2k.img' },
	{ os: 'winxp', image: 'images/xp.img' },
	{ os: 'win7', image: 'tiny7-x86.img', ntfsOffset: 105906176 },
	{ os: 'win81', image: 'tiny81-x86.img' },
	{ os: 'win10', image: 'tiny10-x86.img' },
	{ os: 'win11', image: 'tiny11-x64.img' },
	{ os: 'reactos', image: 'images/reactos.img' },
];

mkdirSync(join(outDir, 'blobs'), { recursive: true });
const manifestPath = join(outDir, 'manifest.jsonl');
const donePath = join(outDir, 'done.json');
const done = existsSync(donePath) ? JSON.parse(readFileSync(donePath, 'utf8')) : {};
const known = new Set();
if (existsSync(manifestPath)) {
	for (const line of readFileSync(manifestPath, 'utf8').split('\n')) {
		if (line) known.add(JSON.parse(line).sha256);
	}
}
let storedBytes = 0;

function isExecutable(bytes) {
	return bytes.length >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a;
}

function store(bytes, record) {
	if (!isExecutable(bytes)) return false;
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	if (!known.has(sha256)) {
		const dir = join(outDir, 'blobs', sha256.slice(0, 2));
		mkdirSync(dir, { recursive: true });
		const packed = zstdCompressSync(bytes);
		writeFileSync(join(dir, `${sha256}.zst`), packed);
		storedBytes += packed.length;
		known.add(sha256);
	}
	appendFileSync(manifestPath, JSON.stringify({ sha256, size: bytes.length, ...record }) + '\n');
	return true;
}

function markDone(source, info) {
	done[source] = { ...info, at: new Date().toISOString() };
	writeFileSync(donePath, JSON.stringify(done, null, '\t'));
}

function runCapture(cmd, cmdArgs) {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
		const chunks = [];
		child.stdout.on('data', (c) => chunks.push(c));
		child.on('error', reject);
		child.on('close', (code) => (code === 0 ? resolvePromise(Buffer.concat(chunks)) : reject(new Error(`${cmd} ${cmdArgs.join(' ')} exited ${code}`))));
	});
}

// edge serves the same files as pages.eli.gift; reading them over ssh avoids the CDN
async function fetchEdge(rel) {
	const cached = join(vpackCache, `pages.eli.gift_vibedos_${rel.replaceAll('/', '_')}`);
	if (existsSync(cached)) return readFileSync(cached);
	return runCapture('ssh', ['-o', 'BatchMode=yes', host, `cat ${edgeRoot}/${rel}`]);
}

function loadIndex(rel) {
	return JSON.parse(brotliDecompressSync(readFileSync(join(repoRoot, rel))).toString('utf8'));
}

async function sourceGames() {
	let n = 0;
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (store(readFileSync(p), { source: 'games', os: 'local', path: relative(repoRoot, p) })) n++;
		}
	};
	walk(join(repoRoot, 'public/win32-games'));
	return { files: n };
}

async function sourcePrograms() {
	const index = loadIndex('public/catalogs/index.json.br');
	let n = 0;
	for (const prog of Object.values(index.programs)) {
		const rel = prog.packUrl.replace(/^https?:\/\/[^/]+\/vibedos\//, '');
		let pack;
		try {
			pack = brotliDecompressSync(await fetchEdge(rel));
		} catch (err) {
			console.warn(`  ! programs/${prog.id}: ${err.message}`);
			continue;
		}
		for (const v of prog.versions || []) {
			const bytes = pack.subarray(v.packOffset, v.packOffset + v.size);
			if (store(bytes, { source: 'programs', os: (v.osIds || []).join(','), path: `${prog.id}/${prog.name}`, program: prog.id, arch: v.arch })) n++;
		}
	}
	return { files: n };
}

async function sourceApps() {
	const index = loadIndex('public/catalogs/apps-index.json.br');
	let n = 0;
	for (const app of Object.values(index.apps)) {
		let manifest;
		let vapp;
		try {
			manifest = JSON.parse(brotliDecompressSync(await fetchEdge(`catalogs/apps/${app.appId}.manifest.json.br`)).toString('utf8'));
			vapp = brotliDecompressSync(await fetchEdge(`catalogs/apps/${app.appId}.vapp.br`));
		} catch (err) {
			console.warn(`  ! apps/${app.appId}: ${err.message}`);
			continue;
		}
		for (const ver of manifest.versions || []) {
			for (const f of ver.files || []) {
				if (typeof f.vappOffset !== 'number') continue;
				const bytes = vapp.subarray(f.vappOffset, f.vappOffset + f.size);
				const entry = ver.entrypoint && f.relPath.toLowerCase() === ver.entrypoint.toLowerCase();
				if (store(bytes, { source: 'apps', os: ver.osId, path: `${ver.installDir}/${f.relPath}`, app: app.appId, version: ver.versionId, entrypoint: entry || undefined })) n++;
			}
		}
		console.log(`  apps/${app.appId}: ${n} binaries so far`);
	}
	return { files: n };
}

// parses edge-pull.py frames from a child's stdout
async function sourceDisk(disk) {
	const pullArgs = disk.ntfsOffset != null ? ['ntfs', disk.image, String(disk.ntfsOffset)] : ['7z', disk.local ? resolve(repoRoot, disk.local) : disk.image];
	const child = disk.local
		? spawn('python3', ['-I', join(repoRoot, 'tooling/census/edge-pull.py'), ...pullArgs], { stdio: ['ignore', 'pipe', 'inherit'] })
		: spawn('ssh', ['-o', 'BatchMode=yes', host, `cd ${edgeRoot} && nice -n19 ionice -c3 python3 ${edgeScript} ${pullArgs.join(' ')}`], { stdio: ['ignore', 'pipe', 'inherit'] });
	let buf = Buffer.alloc(0);
	let head = null;
	let n = 0;
	let seen = 0;
	let end = null;
	// chunks are only joined once a whole frame is available; joining on every
	// 64 KiB pipe read is quadratic for the 30-60 MB DLLs on the Win11 image
	let pending = [];
	let pendingLen = 0;
	for await (const chunk of child.stdout) {
		pending.push(chunk);
		pendingLen += chunk.length;
		if (head ? buf.length + pendingLen < head.size : !chunk.includes(10)) continue;
		buf = Buffer.concat([buf, ...pending]);
		pending = [];
		pendingLen = 0;
		for (;;) {
			if (!head) {
				const nl = buf.indexOf(10);
				if (nl < 0) break;
				head = JSON.parse(buf.subarray(0, nl).toString('utf8'));
				buf = buf.subarray(nl + 1);
				if (head.end) {
					end = head;
					head = null;
					break;
				}
			}
			if (buf.length < head.size) break;
			const bytes = Buffer.from(buf.subarray(0, head.size));
			buf = buf.subarray(head.size);
			seen++;
			if (store(bytes, { source: `disk:${disk.os}`, os: disk.os, path: head.path, aliases: head.aliases?.length ? head.aliases : undefined })) n++;
			head = null;
		}
	}
	const code = await new Promise((r) => child.on('close', r));
	if (!end || code !== 0) throw new Error(`disk:${disk.os}: stream ended early (exit ${code}, ${seen} files)`);
	return { files: n, candidates: seen };
}

async function main() {
	if (!existsSync(join(repoRoot, 'tooling/census/edge-pull.py'))) throw new Error('edge-pull.py missing');
	await runCapture('scp', ['-q', '-o', 'BatchMode=yes', join(repoRoot, 'tooling/census/edge-pull.py'), `${host}:${edgeScript}`]);
	const jobs = [
		['games', sourceGames],
		['programs', sourcePrograms],
		['apps', sourceApps],
		...DISKS.map((d) => [`disk:${d.os}`, () => sourceDisk(d)]),
	];
	for (const [name, fn] of jobs) {
		if (only && !only.has(name)) continue;
		if (done[name] && !only) {
			console.log(`skip ${name} (done ${done[name].at})`);
			continue;
		}
		const t0 = Date.now();
		try {
			const info = await fn();
			markDone(name, info);
			console.log(`${name}: ${JSON.stringify(info)} in ${((Date.now() - t0) / 1000).toFixed(1)} s, corpus +${(storedBytes / 1e6).toFixed(0)} MB`);
		} catch (err) {
			console.warn(`! ${name}: ${err.message}`);
		}
	}
	console.log(`blobs: ${known.size}, stored this run ${(storedBytes / 1e6).toFixed(0)} MB, out ${outDir}`);
	console.log(basename(manifestPath), 'updated');
}

await main();
