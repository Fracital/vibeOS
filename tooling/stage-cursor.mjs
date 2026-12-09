// Stages the real official Cursor 3.33.38 Linux desktop workbench
// (out/, product.json, package.json, NLS, core extensions, and icon) into
// public/electron-apps/cursor/ packed into <=18 MiB gzipped ASAR chunk(s)
// so every file stays strictly under Cloudflare Pages' 25 MiB limit.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const CURSOR_VERSION = '3.33.38';
const CURSOR_COMMIT = 'a8bfc87b85413db79ee7568771c0de26b85f5150';
const CURSOR_DEB_URL = `https://downloads.cursor.com/production/${CURSOR_COMMIT}/linux/x64/deb/amd64/deb/cursor_${CURSOR_VERSION}_amd64.deb`;
const STAGE_REVISION = '1';
const MAX_PART_BYTES = 18 * 1024 * 1024;
const CLOUDFLARE_LIMIT_BYTES = 25 * 1024 * 1024;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cacheDir = join(root, '.parity', 'cursor-desktop');
const cachedDeb = join(cacheDir, `cursor_${CURSOR_VERSION}_amd64.deb`);
const cachedExtracted = join(cacheDir, 'extracted');

const outDir = join(root, 'public', 'electron-apps', 'cursor');
const outManifest = join(outDir, 'bundle-manifest.json');
const outIcon = join(outDir, 'icon.png');
const outLicense = join(outDir, 'LICENSE');
const outSource = join(outDir, 'SOURCE');
const outStamp = join(outDir, '.stamp');

// Core built-in theme and syntax extensions (skipping multi-megabyte language servers and native binaries).
const INCLUDED_EXTENSIONS = [
	'theme-cursor',
	'theme-defaults',
	'theme-seti',
	'theme-monokai',
	'javascript',
	'typescript-basics',
	'html',
	'css',
	'json',
	'markdown-basics',
	'python',
	'shellscript',
	'c',
	'rust',
	'go',
	'yaml',
	'xml',
	'diff',
	'docker',
	'ini',
	'sql',
	'java',
	'lua',
	'php',
	'ruby',
	'scss',
	'less',
	'bat',
	'powershell',
	'make',
	'log',
	'emmet',
	'configuration-editing',
	'merge-conflict',
];

function isExcludedPath(relPath) {
	const lower = relPath.toLowerCase();
	return (
		lower.endsWith('.map') ||
		lower.endsWith('.node') ||
		lower.endsWith('.so') ||
		lower.endsWith('.dll') ||
		lower.endsWith('.dylib') ||
		lower.endsWith('.exe') ||
		lower.endsWith('.pdb')
	);
}

function computeStamp() {
	return createHash('sha256')
		.update(
			JSON.stringify({
				version: CURSOR_VERSION,
				commit: CURSOR_COMMIT,
				stageRevision: STAGE_REVISION,
				maxPartBytes: MAX_PART_BYTES,
				extensions: INCLUDED_EXTENSIONS,
			})
		)
		.digest('hex');
}

function resolveUpstreamSource() {
	const envAppDir = process.env.CURSOR_APP_DIR;
	if (envAppDir && existsSync(join(envAppDir, 'out', 'main.js'))) {
		const envIcon =
			process.env.CURSOR_ICON_PATH ||
			join(dirname(dirname(dirname(dirname(envAppDir)))), 'pixmaps', 'co.anysphere.cursor.png');
		return { appDir: envAppDir, iconPath: envIcon };
	}

	const extractedAppDir = join(cachedExtracted, 'usr', 'share', 'cursor', 'resources', 'app');
	const extractedIcon = join(cachedExtracted, 'usr', 'share', 'pixmaps', 'co.anysphere.cursor.png');
	if (existsSync(join(extractedAppDir, 'out', 'main.js'))) {
		return { appDir: extractedAppDir, iconPath: extractedIcon };
	}

	mkdirSync(cacheDir, { recursive: true });
	if (!existsSync(cachedDeb)) {
		console.log(`stage-cursor: downloading official Cursor ${CURSOR_VERSION} from ${CURSOR_DEB_URL}`);
		execFileSync('curl', ['-fsSL', '--retry', '3', '-o', cachedDeb, CURSOR_DEB_URL], { stdio: 'inherit' });
	}

	console.log('stage-cursor: extracting cursor deb into .parity/cursor-desktop/extracted/');
	rmSync(cachedExtracted, { recursive: true, force: true });
	mkdirSync(cachedExtracted, { recursive: true });
	execFileSync('dpkg-deb', ['-x', cachedDeb, cachedExtracted], { stdio: 'inherit' });

	if (!existsSync(join(extractedAppDir, 'out', 'main.js'))) {
		throw new Error(`stage-cursor: expected Cursor app at ${extractedAppDir}`);
	}
	return { appDir: extractedAppDir, iconPath: extractedIcon };
}

function collectFilesRecursive(baseDir, relDir, outEntries, filterFn) {
	const absDir = join(baseDir, relDir);
	if (!existsSync(absDir)) return;
	const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name)
	);
	for (const entry of entries) {
		const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
		const absPath = join(absDir, entry.name);
		if (entry.isDirectory()) {
			collectFilesRecursive(baseDir, relPath, outEntries, filterFn);
		} else if (entry.isFile()) {
			if (isExcludedPath(relPath)) continue;
			if (filterFn && !filterFn(relPath)) continue;
			outEntries.push({ relPath, data: readFileSync(absPath) });
		}
	}
}

function addSingleFile(baseDir, relPath, outEntries, required = true) {
	const absPath = join(baseDir, relPath);
	if (!existsSync(absPath)) {
		if (required) throw new Error(`stage-cursor: missing required upstream file: ${relPath}`);
		return;
	}
	outEntries.push({ relPath, data: readFileSync(absPath) });
}

// Build a valid Chromium Pickle + JSON ASAR buffer readable by src/electron/asar.ts.
function packAsar(entries) {
	const rootNode = { files: {} };
	const buffers = [];
	let offset = 0;

	for (const { relPath, data } of entries) {
		const parts = relPath.split('/').filter(Boolean);
		let node = rootNode;
		for (let i = 0; i < parts.length - 1; i++) {
			const part = parts[i];
			if (!node.files[part]) {
				node.files[part] = { files: {} };
			}
			node = node.files[part];
		}
		const fileName = parts[parts.length - 1];
		node.files[fileName] = {
			size: data.length,
			offset: String(offset),
		};
		buffers.push(data);
		offset += data.length;
	}

	const headerJson = Buffer.from(JSON.stringify(rootNode), 'utf8');
	const jsonLen = headerJson.length;
	const paddedJsonLen = Math.ceil(jsonLen / 4) * 4;
	const headerPicklePayloadSize = 4 + paddedJsonLen;
	const headerSize = 4 + headerPicklePayloadSize;

	const headerBuf = Buffer.alloc(16 + paddedJsonLen);
	headerBuf.writeUInt32LE(4, 0);
	headerBuf.writeUInt32LE(headerSize, 4);
	headerBuf.writeUInt32LE(headerPicklePayloadSize, 8);
	headerBuf.writeUInt32LE(jsonLen, 12);
	headerJson.copy(headerBuf, 16);

	return Buffer.concat([headerBuf, ...buffers]);
}

function cleanOldBundles() {
	if (!existsSync(outDir)) return;
	for (const name of readdirSync(outDir)) {
		if (name === 'desktop.asar.gz' || /^desktop\.asar\.gz\.part\d+$/.test(name)) {
			rmSync(join(outDir, name), { force: true });
		}
	}
}

function main() {
	const force = process.argv.includes('--force');
	const expectedStamp = computeStamp();
	if (
		!force &&
		existsSync(outStamp) &&
		readFileSync(outStamp, 'utf8').trim() === expectedStamp &&
		existsSync(outManifest) &&
		existsSync(outIcon) &&
		existsSync(outLicense) &&
		existsSync(outSource)
	) {
		return;
	}

	const { appDir, iconPath } = resolveUpstreamSource();
	mkdirSync(outDir, { recursive: true });

	const entries = [];

	// Core metadata, main process bundle, preload scripts, and NLS tables.
	addSingleFile(appDir, 'package.json', entries, true);
	addSingleFile(appDir, 'product.json', entries, true);
	addSingleFile(appDir, 'out/main.js', entries, true);
	addSingleFile(appDir, 'out/bootstrap-fork.js', entries, true);
	addSingleFile(appDir, 'out/nls.messages.json', entries, true);
	addSingleFile(appDir, 'out/nls.keys.json', entries, true);
	addSingleFile(appDir, 'out/nls.messages.js', entries, false);

	addSingleFile(appDir, 'out/vs/base/parts/sandbox/electron-sandbox/preload.js', entries, true);
	addSingleFile(appDir, 'out/vs/base/parts/sandbox/electron-sandbox/preload-aux.js', entries, false);

	// Desktop workbench entry HTML, JS, CSS, Anysphere UI bundles, and React runtime.
	collectFilesRecursive(appDir, 'out/vs/code/electron-sandbox/workbench', entries);
	addSingleFile(appDir, 'out/vs/workbench/workbench.desktop.main.js', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/workbench.desktop.main.css', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/workbench.anysphere-ui.js', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/workbench.anysphere-ui-automations.js', entries, false);
	addSingleFile(appDir, 'out/vs/workbench/workbench.xai-commerce-prepaid.js', entries, false);
	collectFilesRecursive(appDir, 'out/vs/workbench/react-runtime', entries);

	// Web workers and webview preloads.
	addSingleFile(appDir, 'out/vs/editor/common/services/editorWebWorkerMain.js', entries, true);
	addSingleFile(appDir, 'out/vs/workbench/api/worker/extensionHostWorkerMain.js', entries, true);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/textMate/browser/backgroundTokenization/worker/textMateTokenizationWorker.workerMain.js',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/languageDetection/browser/languageDetectionWebWorkerMain.js',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/services/agentData/browser/cloudAgentTranscriptIndexWorkerMain.js',
		entries,
		false
	);
	addSingleFile(
		appDir,
		'out/vs/workbench/contrib/notebook/common/services/notebookWebWorkerMain.js',
		entries,
		false
	);

	collectFilesRecursive(appDir, 'out/vs/workbench/contrib/webview/browser/pre', entries);
	collectFilesRecursive(appDir, 'out/media', entries);
	collectFilesRecursive(
		appDir,
		'out/vs/glass/browser/media',
		entries,
		(relPath) => /\.(png|svg|ico|webp)$/i.test(relPath)
	);

	// TextMate and Oniguruma runtime dependencies (skipping .d.ts and native binaries).
	collectFilesRecursive(
		appDir,
		'node_modules/vscode-oniguruma',
		entries,
		(relPath) => !relPath.endsWith('.d.ts')
	);
	collectFilesRecursive(
		appDir,
		'node_modules/vscode-textmate',
		entries,
		(relPath) => !relPath.endsWith('.d.ts')
	);

	// Core built-in themes (including theme-cursor) and syntax extensions.
	const maxExtFileBytes = 2 * 1024 * 1024;
	const stagedExtensions = [];
	for (const extName of INCLUDED_EXTENSIONS) {
		const extAbs = join(appDir, 'extensions', extName);
		if (!existsSync(extAbs) || !statSync(extAbs).isDirectory()) continue;
		stagedExtensions.push(extName);
		collectFilesRecursive(appDir, `extensions/${extName}`, entries, (relPath) => {
			try {
				return statSync(join(appDir, relPath)).size <= maxExtFileBytes;
			} catch {
				return false;
			}
		});
	}

	// Deduplicate by relPath (last wins).
	const dedupMap = new Map();
	for (const entry of entries) {
		dedupMap.set(entry.relPath, entry);
	}
	const finalEntries = [...dedupMap.values()];

	console.log(
		`stage-cursor: packing ${finalEntries.length} files (${stagedExtensions.length} extensions) into ASAR + gzip...`
	);
	const asarBuffer = packAsar(finalEntries);
	const gzipBuffer = gzipSync(asarBuffer, { level: 6 });
	const gzipSha256 = createHash('sha256').update(gzipBuffer).digest('hex');

	cleanOldBundles();

	const parts = [];
	if (gzipBuffer.length <= MAX_PART_BYTES) {
		const fileName = 'desktop.asar.gz';
		writeFileSync(join(outDir, fileName), gzipBuffer);
		parts.push({ file: fileName, bytes: gzipBuffer.length });
	} else {
		let offset = 0;
		let index = 0;
		while (offset < gzipBuffer.length) {
			const end = Math.min(offset + MAX_PART_BYTES, gzipBuffer.length);
			const slice = gzipBuffer.subarray(offset, end);
			if (slice.length >= CLOUDFLARE_LIMIT_BYTES) {
				throw new Error(`stage-cursor: chunk ${index} exceeds 25 MiB Cloudflare Pages limit`);
			}
			const fileName = `desktop.asar.gz.part${String(index).padStart(2, '0')}`;
			writeFileSync(join(outDir, fileName), slice);
			parts.push({ file: fileName, bytes: slice.length });
			offset = end;
			index++;
		}
	}

	const manifest = {
		version: CURSOR_VERSION,
		commit: CURSOR_COMMIT,
		format: 'asar.gz',
		gzipSha256,
		gzipBytes: gzipBuffer.length,
		uncompressedBytes: asarBuffer.length,
		fileCount: finalEntries.length,
		parts,
	};
	writeFileSync(outManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

	if (iconPath && existsSync(iconPath)) {
		copyFileSync(iconPath, outIcon);
	} else {
		const fallbackLogo = join(appDir, 'out', 'media', 'logo.png');
		if (existsSync(fallbackLogo)) {
			copyFileSync(fallbackLogo, outIcon);
		}
	}

	const licenseSrc = join(appDir, 'LICENSE.txt');
	if (existsSync(licenseSrc)) {
		copyFileSync(licenseSrc, outLicense);
	}

	const sourceLines = [
		'Cursor Desktop Workbench (official upstream Linux x64 .deb)',
		`Version: ${CURSOR_VERSION}`,
		`Commit: ${CURSOR_COMMIT}`,
		`Upstream URL: ${CURSOR_DEB_URL}`,
		`Gzip SHA-256: ${gzipSha256}`,
		`Gzip size: ${gzipBuffer.length} bytes (${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB)`,
		`Uncompressed ASAR size: ${asarBuffer.length} bytes (${(asarBuffer.length / (1024 * 1024)).toFixed(2)} MiB)`,
		`Parts (${parts.length}): ${parts.map((p) => `${p.file} (${(p.bytes / (1024 * 1024)).toFixed(2)} MiB)`).join(', ')}`,
		`Staged files: ${finalEntries.length}`,
		`Staged extensions (${stagedExtensions.length}): ${stagedExtensions.join(', ')}`,
		'',
	];
	writeFileSync(outSource, sourceLines.join('\n'), 'utf8');
	writeFileSync(outStamp, expectedStamp + '\n', 'utf8');

	console.log(
		`stage-cursor: staged ${parts.length} part(s) in ${relative(root, outDir)} (${(gzipBuffer.length / (1024 * 1024)).toFixed(2)} MiB gzip, ${(asarBuffer.length / (1024 * 1024)).toFixed(2)} MiB raw, ${finalEntries.length} files)`
	);
}

main();
