import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { BundleOverlayFs } = await import('./runner.ts');

function createCountingBackingFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const counts = {
		writeFile: 0,
		writeFileBytes: 0,
		readFileBytes: 0,
		mkdir: 0,
		stat: 0,
	};

	const fs = {
		counts,
		files,
		dirs,
		async readFile(p) {
			return new TextDecoder().decode(await fs.readFileBytes(p));
		},
		async writeFile(p, data) {
			counts.writeFile++;
			files.set(p.toLowerCase(), new TextEncoder().encode(data));
		},
		async readFileBytes(p) {
			counts.readFileBytes++;
			const hit = files.get(p.toLowerCase());
			if (!hit) throw new Error(`ENOENT: ${p}`);
			return hit;
		},
		async writeFileBytes(p, data) {
			counts.writeFileBytes++;
			files.set(p.toLowerCase(), new Uint8Array(data));
		},
		async readdir(p) {
			const norm = p === '/' ? '/' : p.replace(/\/+$/, '');
			const prefix = norm === '/' ? '/' : `${norm}/`;
			const out = new Set();
			for (const k of files.keys()) {
				if (k.startsWith(prefix.toLowerCase())) {
					const rest = k.slice(prefix.length);
					const slash = rest.indexOf('/');
					out.add(slash >= 0 ? rest.slice(0, slash) : rest);
				}
			}
			return Array.from(out);
		},
		async mkdir(p) {
			counts.mkdir++;
			dirs.add(p.toLowerCase());
		},
		async rm(p) {
			files.delete(p.toLowerCase());
			dirs.delete(p.toLowerCase());
		},
		async exists(p) {
			return files.has(p.toLowerCase()) || dirs.has(p.toLowerCase());
		},
		async stat(p) {
			counts.stat++;
			const key = p.toLowerCase();
			const hit = files.get(key);
			if (hit) return { isFile: true, isDirectory: false, size: hit.byteLength, mtimeMs: 1 };
			if (dirs.has(key)) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1 };
			throw new Error(`ENOENT: ${p}`);
		},
		async rename(from, to) {
			const hit = files.get(from.toLowerCase());
			if (!hit) throw new Error(`ENOENT: ${from}`);
			files.set(to.toLowerCase(), hit);
			files.delete(from.toLowerCase());
		},
	};
	return fs;
}

test('BundleOverlayFs mounts 6090 files in well under 1s with zero backing writes', async () => {
	const backing = createCountingBackingFs();
	const overlay = new BundleOverlayFs(backing);
	const payload = new Uint8Array(64);
	payload.fill(0x42);

	const entries = [];
	const dirs = ['/home/user/.wine/drive_c/app'];
	for (let i = 0; i < 6090; i++) {
		const sub = `content/pack_${i % 40}`;
		entries.push({
			path: `/home/user/.wine/drive_c/app/${sub}/asset_${i}.bin`,
			data: payload,
		});
	}

	const start = performance.now();
	const mounted = overlay.mountBatch(entries, dirs);
	const elapsedMs = performance.now() - start;

	assert.equal(mounted, 6090);
	assert.equal(overlay.fileCount, 6090);
	assert.equal(backing.counts.writeFileBytes, 0);
	assert.equal(backing.counts.mkdir, 0);
	assert.ok(elapsedMs < 1000, `Expected mount <1000ms, got ${elapsedMs.toFixed(1)}ms`);

	// Case-insensitive O(1) read & stat without hitting backing FS.
	const read = await overlay.readFileBytes('/HOME/USER/.WINE/DRIVE_C/APP/CONTENT/PACK_5/ASSET_5.BIN');
	assert.equal(read, payload);
	const st = await overlay.stat('/home/user/.wine/drive_c/app/content/pack_5/asset_5.bin');
	assert.equal(st.isFile, true);
	assert.equal(st.size, 64);
	assert.equal(backing.counts.readFileBytes, 0);
	assert.equal(backing.counts.stat, 0);
});

test('BundleOverlayFs passes writable guest files through to backing FS and handles overwrite/rm/rename', async () => {
	const backing = createCountingBackingFs();
	const overlay = new BundleOverlayFs(backing);

	overlay.mountBatch([
		{ path: '/c/app/AppSettings.xml', data: new TextEncoder().encode('<Old/>') },
		{ path: '/c/app/remove.txt', data: new TextEncoder().encode('gone') },
		{ path: '/c/app/move.txt', data: new TextEncoder().encode('moved') },
	]);

	// Writable AppData/log/cookie paths go straight to backing FS.
	await overlay.writeFile('/c/Users/user/AppData/Local/Roblox/logs/studio.log', 'boot ok');
	assert.equal(backing.counts.writeFile, 1);
	assert.equal(await overlay.readFile('/c/Users/user/AppData/Local/Roblox/logs/studio.log'), 'boot ok');

	// Overwriting a mounted bundle file unshadows it and persists in backing FS.
	await overlay.writeFileBytes('/c/app/AppSettings.xml', new TextEncoder().encode('<New/>'));
	assert.equal(backing.counts.writeFileBytes, 1);
	assert.equal(await overlay.readFile('/c/app/AppSettings.xml'), '<New/>');

	// Deleting a mounted bundle file hides it from exists/stat/readdir.
	await overlay.rm('/c/app/remove.txt');
	assert.equal(await overlay.exists('/c/app/remove.txt'), false);

	// Renaming a mounted bundle file writes destination to backing FS and hides source.
	await overlay.rename('/c/app/move.txt', '/c/app/moved.txt');
	assert.equal(await overlay.exists('/c/app/move.txt'), false);
	assert.equal(await overlay.readFile('/c/app/moved.txt'), 'moved');
});
