import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

// a bundle written the way tooling/build-app-bundles.mjs writes one
function makeBundle(key, parts) {
	let offset = 0;
	const entries = parts.map(({ meta, stored }) => {
		const e = { ...meta, offset, size: stored.byteLength };
		offset += stored.byteLength;
		return e;
	});
	const header = Buffer.from(JSON.stringify({ schemaVersion: 1, key, entries }));
	const out = new Uint8Array(8 + header.byteLength + offset);
	out.set([0x56, 0x41, 0x42, 0x31], 0);
	new DataView(out.buffer).setUint32(4, header.byteLength, true);
	out.set(header, 8);
	let at = 8 + header.byteLength;
	for (const p of parts) {
		out.set(p.stored, at);
		at += p.stored.byteLength;
	}
	return out;
}

const exe = new Uint8Array(4096);
exe[0] = 0x4d;
exe[1] = 0x5a;
exe.fill(7, 64);
const snapshot = new Uint8Array(brotliCompressSync(Buffer.from('VSNP snapshot body')));
const manifestPayload = new Uint8Array(Buffer.from('{"id":"explorer","versions":[{"versionId":"winxp"}]}'));
const companionPe = new Uint8Array(256);
companionPe[0] = 0x4d;
companionPe[1] = 0x5a;
companionPe.fill(0x42, 32);
const bundle = makeBundle('win2k-notepad@winxp', [
	{
		meta: { kind: 'bin', osId: 'winxp', name: 'notepad.exe', arch: 'x86', path: 'WINDOWS/system32/notepad.exe', sha256: 'ab', sourceOsId: 'winxp', rawSize: exe.byteLength, encoding: 'br' },
		stored: new Uint8Array(brotliCompressSync(exe)),
	},
	{ meta: { kind: 'url', url: 'https://example.invalid/snapshots/notepad.vsnap.br' }, stored: snapshot },
	{ meta: { kind: 'url', url: 'https://example.invalid/apps/explorer.manifest.json.br#v=winxp' }, stored: manifestPayload },
	{ meta: { kind: 'url', url: 'https://example.invalid/companions/mfc42u.dll.br' }, stored: new Uint8Array(brotliCompressSync(companionPe)) },
]);
const sha = createHash('sha256').update(bundle).digest('hex');
const bundleUrl = `/app-bundles/win2k-notepad.winxp.${sha.slice(0, 12)}.vab`;

const requests = [];
globalThis.location = { href: 'http://vibeos.test/', origin: 'http://vibeos.test' };
globalThis.fetch = async (input) => {
	const url = String(input);
	requests.push(url);
	if (url === '/app-bundles/index.json') {
		return new Response(JSON.stringify({ schemaVersion: 1, generatedAt: '', bundles: { 'win2k-notepad@winxp': { url: bundleUrl, bytes: bundle.byteLength, sha256: sha, entries: 2 } } }));
	}
	if (url === bundleUrl) return new Response(bundle.slice());
	return new Response(null, { status: 404 });
};

const { openAppBundle, waitBundledCatalogBinary, waitBundledCompanionDll, waitBundledUrl, parseAppBundle, fetchWithAppBundle } = await import('./appBundles.ts');

test('parseAppBundle reads the header and payload offsets', () => {
	const { header, payload } = parseAppBundle(bundle);
	assert.equal(header.key, 'win2k-notepad@winxp');
	assert.equal(header.entries.length, 4);
	assert.equal(payload.byteLength, header.entries.reduce((s, e) => s + e.size, 0));
});

test('a key without a bundle resolves false and fetches only the index', async () => {
	assert.equal(await openAppBundle('vapp-gimp@win2k'), false);
	assert.deepEqual(requests, ['/app-bundles/index.json']);
});

test('lookups made while the bundle loads wait for it and fetch nothing else', async () => {
	const open = openAppBundle('win2k-notepad@winxp');
	const binPromise = waitBundledCatalogBinary('WinXP', 'C:\\WINDOWS\\system32\\NOTEPAD.EXE', 'x86');
	const urlPromise = waitBundledUrl('https://example.invalid/snapshots/notepad.vsnap.br');
	assert.equal(await open, true);
	const bin = await binPromise;
	assert.ok(bin, 'binary served from the bundle');
	assert.deepEqual(bin.bytes, exe);
	assert.equal(bin.entry.path, 'WINDOWS/system32/notepad.exe');
	assert.deepEqual(await urlPromise, snapshot);
	assert.deepEqual(requests, ['/app-bundles/index.json', bundleUrl]);
});

test('a URL the bundle does not carry goes to the network', async () => {
	const res = await fetchWithAppBundle('https://example.invalid/other.br');
	assert.equal(res.status, 404);
	assert.equal(requests.at(-1), 'https://example.invalid/other.br');
	assert.equal(await waitBundledCatalogBinary('winxp', 'notepad.exe', 'x64'), null);
});

test('cross-edition fallback resolves bundled x86 PE binaries for Win10/Win11/Win8.1 callers', async () => {
	const hit = await waitBundledCatalogBinary('win10', 'notepad.exe', 'x86');
	assert.ok(hit, 'win10 caller should fall back to loaded winxp notepad.exe');
	assert.deepEqual(hit.bytes, exe);
	assert.equal(await waitBundledCatalogBinary('win10', 'notepad.exe', 'x64'), null);
});

test('waitBundledUrl matches #v= fragment URLs and waitBundledCompanionDll decodes companion PE DLLs', async () => {
	const manifest = await waitBundledUrl('https://example.invalid/apps/explorer.manifest.json.br');
	assert.deepEqual(manifest, manifestPayload);
	const mfc = await waitBundledCompanionDll('C:\\WINDOWS\\system32\\MFC42U.DLL');
	assert.ok(mfc, 'companion mfc42u.dll must resolve from loaded .vab bundle');
	assert.deepEqual(mfc, companionPe);
	assert.equal(await waitBundledCompanionDll('nonexistent.dll'), null);
});
