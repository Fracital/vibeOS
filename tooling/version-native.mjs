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
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

const listFiles = async (dir) => {
	const out = [];
	const visit = async (folder) => {
		for(const entry of await readdir(folder, {withFileTypes: true})){
			const full = join(folder, entry.name);
			if(entry.isDirectory())await visit(full);
			else if(entry.isFile())out.push(relative(dir, full).split('\\').join('/'));
		}
	};
	await visit(dir);
	return out.sort();
};

try {
	await rm(versions, {recursive: true, force: true});
	await rm(pointer, {force: true});
	// the lite build has no native session
	if(!existsSync(session)){
		console.log(`version-native: ${relative(process.cwd(), dist) || dist} has no native/session/; nothing to version`);
		process.exit(0);
	}
	const files = await listFiles(session);
	const hash = createHash('sha256');
	for(const path of files)hash.update(`${path}\0${createHash('sha256').update(await readFile(join(session, path))).digest('hex')}\n`);
	const version = hash.digest('hex').slice(0, 16);
	const target = join(versions, version);
	// hard links: the same bytes, no second copy on disk (wrangler uploads by
	// content hash, so the deploy does not upload them twice either)
	for(const path of files){
		await mkdir(dirname(join(target, path)), {recursive: true});
		await link(join(session, path), join(target, path));
	}
	await writeFile(pointer, JSON.stringify({base: `/native/v/${version}/`}) + '\n');
	console.log(`version-native: ${files.length} files of native/session/ also at /native/v/${version}/`);
	const {runGate} = await import('./leak-gate.mjs');
	const result = await runGate(dist);
	if(result.failures.length)process.exit(1);
} catch (error) {
	console.error(`version-native: ${error.message}`);
	process.exit(1);
}
