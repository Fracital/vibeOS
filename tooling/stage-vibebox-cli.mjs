// Stages prebuilt vibebox CLI binaries into public/vibebox/bin/<os>-<arch>/
// under Cloudflare Pages' 25 MiB file limit, writes SHA-256 manifests and
// public/vibebox/manifest.json, syncs public/vibebox.sh and public/install.sh
// with public/vibebox/install.sh, and verifies POSIX shell syntax plus the
// estrogen canary leak gate.
//
// Usage:
//   node tooling/stage-vibebox-cli.mjs [--bin <path>] [--target <os>-<arch>] [--force]
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { arch as hostArch, platform as hostPlatform, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estrogenBinary, runGate } from './leak-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const vibeboxDir = join(publicDir, 'vibebox');
const binRootDir = join(vibeboxDir, 'bin');
const installScriptPath = join(vibeboxDir, 'install.sh');
const ps1ScriptPath = join(vibeboxDir, 'install.ps1');
const cmdScriptPath = join(vibeboxDir, 'install.cmd');
const shAliasPaths = [
	join(publicDir, 'install.sh'),
	join(publicDir, 'vibebox.sh'),
	join(publicDir, 'vibedos.sh'),
	join(publicDir, 'vibeos.sh'),
	join(publicDir, 'vibedos', 'install.sh'),
	join(publicDir, 'vibeos', 'install.sh'),
];
const ps1AliasPaths = [
	join(publicDir, 'install.ps1'),
	join(publicDir, 'vibebox.ps1'),
	join(publicDir, 'vibedos.ps1'),
	join(publicDir, 'vibeos.ps1'),
	join(publicDir, 'vibedos', 'install.ps1'),
	join(publicDir, 'vibeos', 'install.ps1'),
];
const cmdAliasPaths = [
	join(publicDir, 'install.cmd'),
	join(publicDir, 'vibebox.cmd'),
	join(publicDir, 'vibedos.cmd'),
	join(publicDir, 'vibeos.cmd'),
	join(publicDir, 'vibedos', 'install.cmd'),
	join(publicDir, 'vibeos', 'install.cmd'),
];
const aliasPaths = [...shAliasPaths, ...ps1AliasPaths, ...cmdAliasPaths];
const rootManifestPath = join(vibeboxDir, 'manifest.json');

const PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;
const DEFAULT_CHUNK_THRESHOLD_BYTES = 20 * 1024 * 1024;
const CHUNK_PART_BYTES = 16 * 1024 * 1024;

const argv = process.argv.slice(2);
const hasFlag = (flag) => argv.includes(flag);
const getOption = (flag, fallback = null) => {
	const idx = argv.indexOf(flag);
	if (idx === -1) return fallback;
	if (idx + 1 >= argv.length) {
		throw new Error(`stage-vibebox-cli: ${flag} requires a value`);
	}
	return argv[idx + 1];
};

function sha256File(filePath) {
	const hash = createHash('sha256');
	hash.update(readFileSync(filePath));
	return hash.digest('hex');
}

function sha256Buffer(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function detectHostTarget() {
	let osName;
	if (hostPlatform() === 'linux') osName = 'linux';
	else if (hostPlatform() === 'darwin') osName = 'darwin';
	else if (hostPlatform() === 'win32') osName = 'windows';
	else throw new Error(`stage-vibebox-cli: unsupported host platform ${hostPlatform()}`);

	const cpu = hostArch();
	let archName;
	if (cpu === 'x64') archName = 'x86_64';
	else if (cpu === 'arm64') archName = osName === 'darwin' || osName === 'windows' ? 'arm64' : 'aarch64';
	else throw new Error(`stage-vibebox-cli: unsupported host architecture ${cpu}`);

	return `${osName}-${archName}`;
}

function discoverBinary(explicitBin) {
	if (explicitBin) {
		const resolved = resolve(explicitBin);
		if (!existsSync(resolved)) {
			throw new Error(`stage-vibebox-cli: --bin does not exist: ${resolved}`);
		}
		return resolved;
	}
	const candidates = [
		process.env.VIBEBOX_RELEASE_BIN ? resolve(process.env.VIBEBOX_RELEASE_BIN) : null,
		process.env.CARGO_TARGET_DIR ? join(resolve(process.env.CARGO_TARGET_DIR), 'release', 'vibebox') : null,
		'/home/dev/.cache/vibeos-cargo-target/release/vibebox',
		join(root, 'rust', 'target', 'release', 'vibebox'),
		'/usr/local/bin/vibebox',
	].filter(Boolean);

	for (const candidate of candidates) {
		if (existsSync(candidate) && statSync(candidate).isFile()) {
			return candidate;
		}
	}
	return null;
}

function readPackageVersion() {
	try {
		const cargoToml = readFileSync(join(root, 'rust', 'crates', 'vibe-box', 'Cargo.toml'), 'utf8');
		const match = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
		if (match) return match[1];
	} catch {}
	return '0.1.0';
}

function partSuffix(index) {
	const first = Math.floor(index / 26);
	const second = index % 26;
	if (first >= 26) {
		throw new Error(`stage-vibebox-cli: too many archive parts (${index})`);
	}
	return String.fromCharCode(97 + first) + String.fromCharCode(97 + second);
}

function stripBinary(binPath, target) {
	if (target.startsWith('darwin-')) {
		const res = spawnSync('strip', ['-x', binPath], { stdio: 'ignore' });
		if (res.status === 0) return;
	} else {
		const res = spawnSync('strip', ['--strip-unneeded', binPath], { stdio: 'ignore' });
		if (res.status === 0) return;
	}
	spawnSync('strip', [binPath], { stdio: 'ignore' });
}

function buildZip(workDir, binName, archivePath) {
	const pyRes = spawnSync(
		'python3',
		['-m', 'zipfile', '-c', archivePath, binName],
		{ cwd: workDir, encoding: 'utf8' }
	);
	if (pyRes.status === 0) return;
	const zipRes = spawnSync('zip', ['-q', '-j', archivePath, binName], { cwd: workDir, encoding: 'utf8' });
	if (zipRes.status === 0) return;
	throw new Error(`stage-vibebox-cli: zip failed: ${pyRes.stderr || zipRes.stderr || pyRes.status}`);
}

function buildTarXz(workDir, binName, archivePath) {
	const tarPath = join(workDir, 'vibebox.tar');
	let tarRes = spawnSync(
		'tar',
		['-C', workDir, '--owner=0', '--group=0', '--numeric-owner', '--mtime=@0', '-cf', tarPath, binName],
		{ encoding: 'utf8' }
	);
	if (tarRes.status !== 0) {
		tarRes = spawnSync('tar', ['-C', workDir, '-cf', tarPath, binName], { encoding: 'utf8' });
	}
	if (tarRes.status !== 0) {
		throw new Error(`stage-vibebox-cli: tar failed: ${tarRes.stderr || tarRes.status}`);
	}

	const xzRes = spawnSync('xz', ['-9', '-T0', '-c', tarPath], {
		maxBuffer: 128 * 1024 * 1024,
	});
	if (xzRes.status !== 0 || !xzRes.stdout) {
		const stderr = xzRes.stderr ? xzRes.stderr.toString('utf8') : String(xzRes.status);
		throw new Error(`stage-vibebox-cli: xz -9 failed: ${stderr}`);
	}
	writeFileSync(archivePath, xzRes.stdout);
	rmSync(tarPath, { force: true });
}

function verifyExistingTarget(targetDir, meta) {
	if (!meta || !existsSync(targetDir)) return false;
	const manifestFile = join(targetDir, 'manifest.sha256');
	if (!existsSync(manifestFile)) return false;
	const archiveName = meta.archive || 'vibebox.tar.xz';
	if (meta.chunked) {
		if (!Array.isArray(meta.parts) || meta.parts.length === 0) return false;
		const concatHash = createHash('sha256');
		for (const part of meta.parts) {
			const partPath = join(targetDir, part.name);
			if (!existsSync(partPath)) return false;
			const buf = readFileSync(partPath);
			if (buf.byteLength !== part.bytes || sha256Buffer(buf) !== part.sha256) return false;
			concatHash.update(buf);
		}
		return concatHash.digest('hex') === meta.archiveSha256;
	}
	const archivePath = join(targetDir, archiveName);
	if (!existsSync(archivePath)) return false;
	const st = statSync(archivePath);
	return st.size === meta.archiveBytes && sha256File(archivePath) === meta.archiveSha256;
}

function loadExistingManifest() {
	if (!existsSync(rootManifestPath)) return null;
	try {
		return JSON.parse(readFileSync(rootManifestPath, 'utf8'));
	} catch {
		return null;
	}
}

function stageTargetBinary(binSource, target, chunkThresholdBytes, force) {
	const sourceSha256 = sha256File(binSource);
	const existing = loadExistingManifest();
	const existingTarget = existing?.targets?.[target] ?? null;
	const targetDir = join(binRootDir, target);

	if (
		!force &&
		existingTarget &&
		existingTarget.sourceSha256 === sourceSha256 &&
		existingTarget.chunked === (existingTarget.archiveBytes > chunkThresholdBytes) &&
		verifyExistingTarget(targetDir, existingTarget)
	) {
		console.log(
			`[stage-vibebox-cli] ${target} up to date (${(existingTarget.archiveBytes / 1048576).toFixed(2)} MiB compressed, sha256=${existingTarget.archiveSha256.slice(0, 12)}...)`
		);
		return existingTarget;
	}

	const isWindows = target.startsWith('windows-');
	const binName = isWindows ? 'vibebox.exe' : 'vibebox';
	const archiveName = isWindows ? 'vibebox.zip' : 'vibebox.tar.xz';
	const workDir = mkdtempSync(join(tmpdir(), 'vibebox-stage-'));
	try {
		const stagedBin = join(workDir, binName);
		copyFileSync(binSource, stagedBin);
		chmodSync(stagedBin, 0o755);
		if (!isWindows) stripBinary(stagedBin, target);

		const binaryBytes = statSync(stagedBin).size;
		const binarySha256 = sha256File(stagedBin);

		const archivePath = join(workDir, archiveName);
		console.log(
			`[stage-vibebox-cli] compressing ${target} binary (${(binaryBytes / 1048576).toFixed(2)} MiB) into ${archiveName}...`
		);
		if (isWindows) buildZip(workDir, binName, archivePath);
		else buildTarXz(workDir, binName, archivePath);

		const archiveBuf = readFileSync(archivePath);
		const archiveBytes = archiveBuf.byteLength;
		const archiveSha256 = sha256Buffer(archiveBuf);

		mkdirSync(targetDir, { recursive: true });
		for (const entry of readdirSync(targetDir)) {
			if (
				entry === 'manifest.sha256' ||
				entry.startsWith('vibebox.tar.xz') ||
				entry.startsWith('vibebox.zip')
			) {
				rmSync(join(targetDir, entry), { force: true });
			}
		}

		const manifestLines = [];
		const parts = [];
		const chunked = archiveBytes > chunkThresholdBytes;

		if (chunked) {
			const partCount = Math.ceil(archiveBytes / CHUNK_PART_BYTES);
			for (let i = 0; i < partCount; i++) {
				const start = i * CHUNK_PART_BYTES;
				const end = Math.min(start + CHUNK_PART_BYTES, archiveBytes);
				const slice = archiveBuf.subarray(start, end);
				const name = `${archiveName}.part-${partSuffix(i)}`;
				const sha = sha256Buffer(slice);
				writeFileSync(join(targetDir, name), slice);
				parts.push({ name, bytes: slice.byteLength, sha256: sha });
				manifestLines.push(`${sha}  ${name}`);
			}
		} else {
			writeFileSync(join(targetDir, archiveName), archiveBuf);
		}

		manifestLines.push(`${archiveSha256}  ${archiveName}`);
		manifestLines.push(`${binarySha256}  ${binName}`);
		writeFileSync(join(targetDir, 'manifest.sha256'), `${manifestLines.join('\n')}\n`, 'utf8');

		console.log(
			`[stage-vibebox-cli] staged ${relative(root, targetDir)}: ${(archiveBytes / 1048576).toFixed(2)} MiB (${archiveBytes} bytes, ${chunked ? `${parts.length} chunks` : 'single archive'})`
		);

		return {
			archive: archiveName,
			archiveBytes,
			archiveSha256,
			binaryBytes,
			binarySha256,
			sourceSha256,
			chunked,
			parts,
		};
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

function syncInstallerGroup(srcPath, destPaths, mode) {
	if (!existsSync(srcPath)) {
		throw new Error(`stage-vibebox-cli: missing ${relative(root, srcPath)}`);
	}
	chmodSync(srcPath, mode);
	const body = readFileSync(srcPath);
	for (const aliasPath of destPaths) {
		mkdirSync(dirname(aliasPath), { recursive: true });
		writeFileSync(aliasPath, body);
		chmodSync(aliasPath, mode);
	}
}

function syncInstallerScripts() {
	syncInstallerGroup(installScriptPath, shAliasPaths, 0o755);
	syncInstallerGroup(ps1ScriptPath, ps1AliasPaths, 0o644);
	syncInstallerGroup(cmdScriptPath, cmdAliasPaths, 0o644);
}

function verifyInstallerScripts() {
	for (const shell of ['sh', 'dash']) {
		const probe = spawnSync('sh', ['-c', `command -v ${shell}`], { encoding: 'utf8' });
		if (probe.status !== 0) continue;
		const check = spawnSync(shell, ['-n', installScriptPath], { encoding: 'utf8' });
		if (check.status !== 0) {
			throw new Error(
				`stage-vibebox-cli: ${shell} -n failed on ${relative(root, installScriptPath)}:\n${check.stderr || check.stdout}`
			);
		}
	}

	const psText = readFileSync(ps1ScriptPath, 'utf8');
	let depth = 0;
	for (const ch of psText) {
		if (ch === '{') depth++;
		else if (ch === '}') depth--;
		if (depth < 0) {
			throw new Error(`stage-vibebox-cli: unmatched closing brace in ${relative(root, ps1ScriptPath)}`);
		}
	}
	if (depth !== 0) {
		throw new Error(`stage-vibebox-cli: unbalanced braces (depth=${depth}) in ${relative(root, ps1ScriptPath)}`);
	}
	for (const req of ['SecurityProtocolType]::Tls12', 'Get-FileHash', 'vibedos', 'vibeos']) {
		if (!psText.includes(req)) {
			throw new Error(`stage-vibebox-cli: ${relative(root, ps1ScriptPath)} missing expected token ${req}`);
		}
	}

	const cmdText = readFileSync(cmdScriptPath, 'utf8');
	if (!cmdText.includes('@echo off')) {
		throw new Error(`stage-vibebox-cli: ${relative(root, cmdScriptPath)} must begin with @echo off`);
	}

	for (const scriptPath of [installScriptPath, ps1ScriptPath, cmdScriptPath]) {
		const text = readFileSync(scriptPath, 'utf8');
		if (text.includes('fracit' + '.al')) {
			throw new Error(`stage-vibebox-cli: ${relative(root, scriptPath)} contains forbidden canary domain string`);
		}
	}
}

function verifySizes() {
	const filesToCheck = [...aliasPaths];
	const walk = (dir) => {
		if (!existsSync(dir)) return;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) filesToCheck.push(full);
		}
	};
	walk(vibeboxDir);

	for (const filePath of filesToCheck) {
		const size = statSync(filePath).size;
		if (size >= PAGES_MAX_FILE_BYTES) {
			throw new Error(
				`stage-vibebox-cli: ${relative(root, filePath)} is ${size} bytes (>= 25 MiB Cloudflare Pages limit)`
			);
		}
	}
	return filesToCheck.length;
}

async function verifyLeakGate() {
	const scratch = mkdtempSync(join(tmpdir(), 'vibebox-leakcheck-'));
	try {
		writeFileSync(join(scratch, 'index.html'), '<!doctype html><title>vibebox-check</title>\n', 'utf8');
		cpSync(vibeboxDir, join(scratch, 'vibebox'), { recursive: true });
		for (const aliasPath of aliasPaths) {
			const dst = join(scratch, relative(publicDir, aliasPath));
			mkdirSync(dirname(dst), { recursive: true });
			copyFileSync(aliasPath, dst);
		}

		const est = spawnSync(
			estrogenBinary(),
			['--no-vm', '--quiet', '-c', join(root, 'estrogen.toml'), '--canary', join(root, 'estrogen.canaries.json'), scratch],
			{ encoding: 'utf8' }
		);
		if (est.status !== 0) {
			throw new Error(
				`stage-vibebox-cli: estrogen failed (exit ${est.status}):\n${est.stderr || est.stdout}`
			);
		}

		const gate = await runGate(scratch, { log: () => {} });
		if (gate.failures.length > 0) {
			throw new Error(`stage-vibebox-cli: leak-gate failed:\n${gate.failures.join('\n')}`);
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function main() {
	const target = getOption('--target', detectHostTarget());
	const explicitBin = getOption('--bin', null);
	const force = hasFlag('--force');
	const chunkThresholdBytes = hasFlag('--force-chunk')
		? 8 * 1024 * 1024
		: Number(getOption('--chunk-threshold', String(DEFAULT_CHUNK_THRESHOLD_BYTES)));

	mkdirSync(binRootDir, { recursive: true });
	syncInstallerScripts();
	verifyInstallerScripts();

	const existing = loadExistingManifest();
	const targets = { ...(existing?.targets ?? {}) };
	const binSource = discoverBinary(explicitBin);

	if (binSource) {
		targets[target] = stageTargetBinary(binSource, target, chunkThresholdBytes, force);
	} else if (targets[target] && verifyExistingTarget(join(binRootDir, target), targets[target])) {
		console.log(
			`[stage-vibebox-cli] no local release binary found; keeping existing staged ${target} archive`
		);
	} else {
		throw new Error(
			'stage-vibebox-cli: no vibebox release binary found (build with CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo build --release -p vibe-box in rust/)'
		);
	}

	// Prune any manifest targets whose directories were removed.
	for (const key of Object.keys(targets)) {
		if (!existsSync(join(binRootDir, key, 'manifest.sha256'))) {
			delete targets[key];
		}
	}

	const version = readPackageVersion();
	const installerSha256 = sha256File(installScriptPath);
	const rootManifest = {
		name: 'vibebox',
		version,
		installer: '/vibebox/install.sh',
		installers: {
			sh: '/vibebox/install.sh',
			ps1: '/vibebox/install.ps1',
			cmd: '/vibebox/install.cmd',
		},
		aliases: aliasPaths.map((p) => `/${relative(publicDir, p).replace(/\\/g, '/')}`),
		installerSha256,
		installersSha256: {
			sh: installerSha256,
			ps1: sha256File(ps1ScriptPath),
			cmd: sha256File(cmdScriptPath),
		},
		targets,
	};
	writeFileSync(rootManifestPath, `${JSON.stringify(rootManifest, null, '\t')}\n`, 'utf8');

	const checkedFiles = verifySizes();
	await verifyLeakGate();
	console.log(
		`[stage-vibebox-cli] verified ${checkedFiles} staged files (< 25 MiB, sh/dash/ps1/cmd checks ok, estrogen + leak-gate 0 leaks)`
	);
}

await main();
