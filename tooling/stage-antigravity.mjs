// Stages the real Antigravity 2.0 Electron ASAR archive into
// public/electron-apps/antigravity/app.asar while keeping the 128x128 RGBA icon.png.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CF_PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceAsar =
	process.env.ANTIGRAVITY_ASAR || '/home/dev/Applications/Antigravity-2.0/resources/app.asar';
const targetDir = join(root, 'public/electron-apps/antigravity');
const targetAsar = join(targetDir, 'app.asar');
const targetIcon = join(targetDir, 'icon.png');

function sha256File(filePath) {
	return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function readAsarPackageJson(asarPath) {
	const buf = readFileSync(asarPath);
	if (buf.length < 16) {
		throw new Error(`ASAR file is too small: ${asarPath}`);
	}
	const headerPayloadSize = buf.readUInt32LE(4);
	const headerJsonLen = buf.readUInt32LE(12);
	const header = JSON.parse(buf.subarray(16, 16 + headerJsonLen).toString('utf8'));
	const dataOffset = 8 + headerPayloadSize;
	const pkgEntry = header?.files?.['package.json'];
	if (!pkgEntry || typeof pkgEntry.size !== 'number') {
		throw new Error(`ASAR archive is missing package.json: ${asarPath}`);
	}
	const pkgOffset = dataOffset + Number(pkgEntry.offset || 0);
	const pkg = JSON.parse(buf.subarray(pkgOffset, pkgOffset + pkgEntry.size).toString('utf8'));
	return { header, buf, dataOffset, pkg };
}

if (!existsSync(sourceAsar)) {
	if (existsSync(targetAsar)) {
		const st = statSync(targetAsar);
		console.log(
			`stage-antigravity: source not found (${sourceAsar}); keeping staged app.asar (${st.size} bytes)`
		);
		process.exit(0);
	}
	throw new Error(`Antigravity 2.0 ASAR not found at ${sourceAsar}`);
}

const sourceStat = statSync(sourceAsar);
if (sourceStat.size > CF_PAGES_MAX_FILE_BYTES) {
	throw new Error(
		`Antigravity ASAR exceeds Cloudflare Pages 25 MiB limit (${sourceStat.size} bytes)`
	);
}

const { header, buf, dataOffset, pkg } = readAsarPackageJson(sourceAsar);
if (pkg.name !== 'antigravity') {
	throw new Error(`Unexpected ASAR package.json name '${pkg.name}' (expected 'antigravity')`);
}

mkdirSync(targetDir, { recursive: true });

const srcHash = sha256File(sourceAsar);
let copied = false;
if (!existsSync(targetAsar) || sha256File(targetAsar) !== srcHash) {
	copyFileSync(sourceAsar, targetAsar);
	copied = true;
}

if (!existsSync(targetIcon)) {
	const iconEntry = header?.files?.['icon.png'];
	if (iconEntry && typeof iconEntry.size === 'number') {
		const iconOffset = dataOffset + Number(iconEntry.offset || 0);
		writeFileSync(targetIcon, buf.subarray(iconOffset, iconOffset + iconEntry.size));
	}
}

const sizeMiB = (sourceStat.size / (1024 * 1024)).toFixed(2);
console.log(
	`stage-antigravity: ${copied ? 'staged' : 'up-to-date'} ${pkg.productName || pkg.name} v${pkg.version} (${sizeMiB} MiB, sha256:${srcHash.slice(0, 12)}) -> ${targetAsar}`
);
