// Serve the native session from a content-addressed folder (docs/DEPLOY.md,
// "Caching"). The last step of `npm run build`, after protect-build:
//
//   node tooling/version-native.mjs <dir>
//
// /native/session/ keeps fixed file names, so every repeat visit revalidates
// each loader, .wasm and rootfs.data it loads (public/_headers: no-cache).
// This step hashes the protected bytes of DIR/native/session/ and links every
// file into DIR/native/v/<first 16 hex digits>/, which public/_headers serves
// immutable, and writes DIR/native/session.json naming that folder. The page
// (src/dom/nativeSession.ts) loads the session from there; its loaders use
// relative URLs, so every file then comes from the same build. /native/session/
// stays for the tooling that checks it and for tabs of an earlier deploy.
//
// Then it runs the leak gate again: the copies must be byte-identical to the
// listed session scripts (tooling/leak-gate.mjs).
import { sha256, treeHash, listFiles, writeManifest } from './immutable-assets.mjs';
import { existsSync } from 'node:fs';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

const dirArg = process.argv[2];
if(!dirArg || process.argv.length > 3){
	console.error('usage: node tooling/version-native.mjs <dir>');
	process.exit(2);
}
const dist = resolve(dirArg);
const session = join(dist, 'native/session');
const versions = join(dist, 'native/v');
const pointer = join(dist, 'native/session.json');

try {
	await rm(versions, {recursive: true, force: true});
	await rm(pointer, {force: true});
	// the lite build has no native session
	if(!existsSync(session)){
		console.log(`version-native: ${relative(process.cwd(), dist) || dist} has no native/session/; nothing to version`);
		writeManifest(dist);
		const {runGate} = await import('./leak-gate.mjs');
		process.exit((await runGate(dist)).failures.length ? 1 : 0);
	}
	// The staging manifest describes raw files. The deployed manifest must
	// describe the protected files, before it too is included in the hash.
	const manifestPath = join(session, 'manifest.json');
	const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
	for(const item of manifest.files){
		const bytes = await readFile(join(session, item.path));
		item.bytes = bytes.length;
		item.sha256 = sha256(bytes);
	}
	await writeFile(manifestPath, JSON.stringify(manifest, null, '\t') + '\n');
	const files = listFiles(session);
	const version = treeHash(session).slice(0, 16);
	const target = join(versions, version);
	// hard links: the same bytes, no second copy on disk (wrangler uploads by
	// content hash, so the deploy does not upload them twice either)
	for(const path of files){
		await mkdir(dirname(join(target, path)), {recursive: true});
		await link(join(session, path), join(target, path));
	}
	await writeFile(pointer, JSON.stringify({base: `/native/v/${version}/`}) + '\n');
	// Stamp the versioned base into index.html's inline JSON pointer and
	// preload hints (astro.config.mjs preloadHints, src/pages/index.astro).
	// src/dom/nativeSession.ts reads the pointer synchronously, so no
	// /native/session.json round trip gates the session start, and the
	// preload hints and the eventual fetches land on the same immutable
	// /native/v/<hash>/ URLs. Dev builds have no versioned folder, so the
	// fixed /native/session/ URLs remain there and the fetch fallback runs.
	const indexPath = join(dist, 'index.html');
	if(existsSync(indexPath)){
		const html = await readFile(indexPath, 'utf8');
		// estrogen minifies the HTML before this step and drops optional
		// attribute quotes, so this matches both the quoted and the unquoted
		// form of the inline pointer tag.
		const re = /<script\s+type=(?:"application\/json"|application\/json)\s+id=(?:"vibeos-native-pointer"|vibeos-native-pointer)>[^<]*<\/script>/;
		const replacement = `<script type=application/json id=vibeos-native-pointer>{"base":"/native/v/${version}/"}</script>`;
		let rewritten = re.test(html) ? html.replace(re, replacement) : html;
		// Also rewrite any previously stamped /native/v/<16-hex>/ URL so re-running
		// version-native.mjs on an already-stamped index.html never leaves stale
		// preload hashes behind (e.g. apps-catalog.json pointing at an older build).
		rewritten = rewritten.replaceAll('/native/session/', `/native/v/${version}/`);
		rewritten = rewritten.replace(/\/native\/v\/[0-9a-f]{16}\//g, `/native/v/${version}/`);
		if(rewritten !== html){
			await writeFile(indexPath, rewritten);
			console.log(`version-native: stamped /native/v/${version}/ into index.html`);
		}
	}
	console.log(`version-native: ${files.length} files of native/session/ also at /native/v/${version}/`);
	writeManifest(dist);
	const {runGate} = await import('./leak-gate.mjs');
	const result = await runGate(dist);
	if(result.failures.length)process.exit(1);
} catch (error) {
	console.error(`version-native: ${error.message}`);
	process.exit(1);
}
