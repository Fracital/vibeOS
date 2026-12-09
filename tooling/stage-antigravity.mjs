// Stages the official Antigravity 2.0 web frontend ("Jetski Web") ZIP archive
// embedded inside the Antigravity 2.0 language_server binary into
// public/electron-apps/antigravity/jetski-web.zip, along with icon.png, SOURCE,
// and LICENSE metadata.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CF_PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;
const KNOWN_ZIP_OFFSET = 0xbbb8c0d;
const KNOWN_ZIP_LENGTH = 6481915;
const ZIP_LOCAL_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EOCD_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP_CD_MAGIC = 0x02014b50;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceBin =
	process.env.ANTIGRAVITY_LANGUAGE_SERVER ||
	'/home/dev/Applications/Antigravity-2.0/resources/bin/language_server';
const sourceAsar =
	process.env.ANTIGRAVITY_ASAR ||
	'/home/dev/Applications/Antigravity-2.0/resources/app.asar';
const targetDir = join(root, 'public/electron-apps/antigravity');
const targetZip = join(targetDir, 'jetski-web.zip');
const targetIcon = join(targetDir, 'icon.png');
const targetSource = join(targetDir, 'SOURCE');
const targetLicense = join(targetDir, 'LICENSE');

function sha256Buf(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function verifyZipBuffer(zipBuf) {
	if (zipBuf.length < 22) {
		throw new Error('ZIP buffer is too small');
	}
	if (!zipBuf.subarray(0, 4).equals(ZIP_LOCAL_MAGIC)) {
		throw new Error('ZIP buffer does not start with PK\\x03\\x04');
	}

	// Find End of Central Directory (EOCD) near the end of the buffer.
	const minPos = Math.max(0, zipBuf.length - 65557);
	let eocdPos = -1;
	for (let pos = zipBuf.length - 22; pos >= minPos; pos--) {
		if (
			zipBuf[pos] === 0x50 &&
			zipBuf[pos + 1] === 0x4b &&
			zipBuf[pos + 2] === 0x05 &&
			zipBuf[pos + 3] === 0x06
		) {
			const commentLen = zipBuf.readUInt16LE(pos + 20);
			if (pos + 22 + commentLen === zipBuf.length) {
				eocdPos = pos;
				break;
			}
		}
	}
	if (eocdPos < 0) {
		throw new Error('ZIP End of Central Directory record not found');
	}

	const entryCount = zipBuf.readUInt16LE(eocdPos + 10);
	const cdSize = zipBuf.readUInt32LE(eocdPos + 12);
	const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
	if (entryCount === 0 || cdOffset + cdSize > eocdPos) {
		throw new Error(`Invalid ZIP central directory (entries=${entryCount}, cdOffset=${cdOffset}, cdSize=${cdSize})`);
	}

	const names = new Set();
	let cursor = cdOffset;
	for (let i = 0; i < entryCount; i++) {
		if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== ZIP_CD_MAGIC) {
			throw new Error(`Corrupt ZIP central directory entry at index ${i}`);
		}
		const nameLen = zipBuf.readUInt16LE(cursor + 28);
		const extraLen = zipBuf.readUInt16LE(cursor + 30);
		const commentLen = zipBuf.readUInt16LE(cursor + 32);
		const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
		names.add(name);
		cursor += 46 + nameLen + extraLen + commentLen;
	}

	if (!names.has('index.html') || !names.has('main.js')) {
		throw new Error('ZIP archive is missing required Jetski Web files (index.html, main.js)');
	}
	return { entryCount, names };
}

function extractEmbeddedZip(binPath) {
	const fd = openSync(binPath, 'r');
	try {
		const st = fstatSync(fd);

		// Fast path: known offset and length in Antigravity 2.0 language_server.
		if (KNOWN_ZIP_OFFSET + KNOWN_ZIP_LENGTH <= st.size) {
			const candidate = Buffer.allocUnsafe(KNOWN_ZIP_LENGTH);
			readSync(fd, candidate, 0, KNOWN_ZIP_LENGTH, KNOWN_ZIP_OFFSET);
			try {
				const meta = verifyZipBuffer(candidate);
				return { zipBuf: candidate, offset: KNOWN_ZIP_OFFSET, ...meta };
			} catch {
				// Fall through to dynamic scan.
			}
		}

		// Dynamic scan: read binary in chunks and locate an embedded ZIP containing index.html + main.js.
		const fullBuf = readFileSync(binPath);
		let searchFrom = 0;
		while (searchFrom < fullBuf.length) {
			const start = fullBuf.indexOf(ZIP_LOCAL_MAGIC, searchFrom);
			if (start < 0) break;
			searchFrom = start + 4;
			// Look for EOCD within 20 MiB after this local header.
			const maxEnd = Math.min(fullBuf.length, start + 20 * 1024 * 1024);
			let eocdSearch = start + 30;
			while (eocdSearch < maxEnd) {
				const eocd = fullBuf.indexOf(ZIP_EOCD_MAGIC, eocdSearch);
				if (eocd < 0 || eocd >= maxEnd) break;
				eocdSearch = eocd + 4;
				const commentLen = fullBuf.readUInt16LE(eocd + 20);
				const end = eocd + 22 + commentLen;
				if (end <= maxEnd) {
					const slice = fullBuf.subarray(start, end);
					try {
						const meta = verifyZipBuffer(slice);
						return { zipBuf: Buffer.from(slice), offset: start, ...meta };
					} catch {
						// Not the Jetski Web ZIP; keep scanning.
					}
				}
			}
		}

		throw new Error(`Could not locate embedded Jetski Web ZIP archive inside ${binPath}`);
	} finally {
		closeSync(fd);
	}
}

function readAsarPackageAndIcon(asarPath) {
	if (!existsSync(asarPath)) return { pkg: null, iconBuf: null };
	const buf = readFileSync(asarPath);
	if (buf.length < 16) return { pkg: null, iconBuf: null };
	const headerPayloadSize = buf.readUInt32LE(4);
	const headerJsonLen = buf.readUInt32LE(12);
	const header = JSON.parse(buf.subarray(16, 16 + headerJsonLen).toString('utf8'));
	const dataOffset = 8 + headerPayloadSize;
	let pkg = null;
	const pkgEntry = header?.files?.['package.json'];
	if (pkgEntry && typeof pkgEntry.size === 'number') {
		const pkgOffset = dataOffset + Number(pkgEntry.offset || 0);
		pkg = JSON.parse(buf.subarray(pkgOffset, pkgOffset + pkgEntry.size).toString('utf8'));
	}
	let iconBuf = null;
	const iconEntry = header?.files?.['icon.png'];
	if (iconEntry && typeof iconEntry.size === 'number') {
		const iconOffset = dataOffset + Number(iconEntry.offset || 0);
		iconBuf = buf.subarray(iconOffset, iconOffset + iconEntry.size);
	}
	return { pkg, iconBuf };
}

if (!existsSync(sourceBin)) {
	if (existsSync(targetZip)) {
		const st = statSync(targetZip);
		console.log(
			`stage-antigravity: source binary not found (${sourceBin}); keeping staged jetski-web.zip (${st.size} bytes)`
		);
		process.exit(0);
	}
	throw new Error(`Antigravity 2.0 language_server binary not found at ${sourceBin}`);
}

const { zipBuf, offset, entryCount } = extractEmbeddedZip(sourceBin);
if (zipBuf.length > CF_PAGES_MAX_FILE_BYTES) {
	throw new Error(
		`Antigravity jetski-web.zip exceeds Cloudflare Pages 25 MiB limit (${zipBuf.length} bytes)`
	);
}

const { pkg, iconBuf } = readAsarPackageAndIcon(sourceAsar);
const version = pkg?.version || '2.38.0';
const productName = pkg?.productName || 'Antigravity';

mkdirSync(targetDir, { recursive: true });

const zipHash = sha256Buf(zipBuf);
let wroteZip = false;
if (!existsSync(targetZip) || sha256Buf(readFileSync(targetZip)) !== zipHash) {
	writeFileSync(targetZip, zipBuf);
	wroteZip = true;
}

if (!existsSync(targetIcon) && iconBuf) {
	writeFileSync(targetIcon, iconBuf);
}

const sourceMeta = [
	`Product: ${productName} 2.0 (Jetski Web frontend)`,
	`Version: ${version}`,
	`Extracted from: ${sourceBin} (offset 0x${offset.toString(16)}, length ${zipBuf.length} bytes)`,
	`Archive entries: ${entryCount}`,
	`SHA-256: ${zipHash}`,
	`Homepage: https://antigravity.google`,
	'',
].join('\n');
writeFileSync(targetSource, sourceMeta, 'utf8');

const licenseMeta = [
	'Google Antigravity 2.0 (Jetski Web frontend)',
	'Copyright Google LLC. All rights reserved.',
	'Staged locally from the installed Antigravity 2.0 desktop application for offline/same-origin execution in vibeOS.',
	'See https://antigravity.google for terms of service and license notices.',
	'',
].join('\n');
writeFileSync(targetLicense, licenseMeta, 'utf8');

const sizeMiB = (zipBuf.length / (1024 * 1024)).toFixed(2);
console.log(
	`stage-antigravity: ${wroteZip ? 'staged' : 'up-to-date'} ${productName} v${version} Jetski Web (${entryCount} files, ${sizeMiB} MiB, offset 0x${offset.toString(16)}, sha256:${zipHash.slice(0, 12)}) -> ${targetZip}`
);
