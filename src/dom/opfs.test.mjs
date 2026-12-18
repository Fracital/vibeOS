import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { safeGetOpfsDirectory, resetOpfsWarningForTests, createMemoryDirectoryHandle } = await import('./opfs.ts');
const { createGuestFsBackend } = await import('./guestFs.ts');
const { GVfsMetadataStore } = await import('../gvfs/metadata.ts');

const withStubbedNavigator = async (stub, fn) => {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
	Object.defineProperty(globalThis, 'navigator', {
		configurable: true,
		writable: true,
		value: stub,
	});
	try {
		return await fn();
	} finally {
		if (descriptor) {
			Object.defineProperty(globalThis, 'navigator', descriptor);
		} else {
			delete globalThis.navigator;
		}
	}
};

test('OPFS SecurityError falls back cleanly to ephemeral in-memory VFS with zero unhandled rejections', async () => {
	const unhandled = [];
	const onUnhandled = (reason) => unhandled.push(reason);
	process.on('unhandledRejection', onUnhandled);
	resetOpfsWarningForTests();

	const originalWarn = console.warn;
	const warnings = [];
	console.warn = (...args) => warnings.push(args);

	try {
		await withStubbedNavigator(
			{
				storage: {
					getDirectory: async () => {
						throw new DOMException('Security error when calling GetDirectory', 'SecurityError');
					},
				},
			},
			async () => {
				const dir = await safeGetOpfsDirectory();
				assert.equal(dir, null);
				assert.equal(warnings.length, 1);

				// Repeated calls stay silent and return null
				const dir2 = await safeGetOpfsDirectory();
				assert.equal(dir2, null);
				assert.equal(warnings.length, 1);

				// createGuestFsBackend falls back to ephemeral in-memory VFS even without Web Locks
				const fs = await createGuestFsBackend({ lockName: 'opfs-security-error-test' });
				assert.equal(fs.ephemeral, true);

				await fs.mkdir('/docs/sub', { recursive: true });
				await fs.writeFile('/docs/sub/hello.txt', 'hello from firefox private mode');
				assert.equal(await fs.readFile('/docs/sub/hello.txt'), 'hello from firefox private mode');

				const listing = await fs.readdir('/docs/sub');
				assert.deepEqual(listing, ['hello.txt']);

				await fs.symlink('/docs/sub/hello.txt', '/docs/link.txt');
				assert.equal(await fs.readlink('/docs/link.txt'), '/docs/sub/hello.txt');

				await fs.rename('/docs/sub/hello.txt', '/docs/sub/renamed.txt');
				assert.equal(await fs.exists('/docs/sub/hello.txt'), false);
				assert.equal(await fs.readFile('/docs/sub/renamed.txt'), 'hello from firefox private mode');

				await fs.rm('/docs', { recursive: true });
				assert.equal(await fs.exists('/docs'), false);
			}
		);

		// Drain microtasks to ensure no stray unhandled rejections fire
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(unhandled, []);
	} finally {
		console.warn = originalWarn;
		process.off('unhandledRejection', onUnhandled);
	}
});

test('GVfsMetadataStore handles OPFS SecurityError cleanly without throwing or retrying', async () => {
	const unhandled = [];
	const onUnhandled = (reason) => unhandled.push(reason);
	process.on('unhandledRejection', onUnhandled);

	let getDirectoryCalls = 0;
	try {
		await withStubbedNavigator(
			{
				storage: {
					getDirectory: async () => {
						getDirectoryCalls++;
						throw new DOMException('Security error when calling GetDirectory', 'SecurityError');
					},
				},
			},
			async () => {
				const store = new GVfsMetadataStore({ storage: null, opfsDebounceMs: 1 });
				await store.hydrateFromOpfs();
				assert.equal(getDirectoryCalls, 1);

				store.setMetadata('file:///home/user/notes.txt', 'metadata::annotation', 'private-browsing');
				await store.flushToOpfs();
				// Disabled after the first SecurityError: no repeated getDirectory() calls
				assert.equal(getDirectoryCalls, 1);
				assert.equal(store.getMetadata('file:///home/user/notes.txt', 'metadata::annotation'), 'private-browsing');
			}
		);

		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(unhandled, []);
	} finally {
		process.off('unhandledRejection', onUnhandled);
	}
});

test('MemoryFileHandle.createWritable supports seek, partial overwrite, shrink truncate, and zero-extending truncate', async () => {
	const root = createMemoryDirectoryHandle('root');
	const fh = await root.getFileHandle('data.bin', { create: true });

	// Sequential write + seek + partial overwrite
	let writable = await fh.createWritable();
	await writable.write('ABCDEFGH');
	await writable.seek(2);
	await writable.write('xy');
	await writable.close();

	let bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
	assert.equal(new TextDecoder().decode(bytes), 'ABxyEFGH');

	// Positional write object + keepExistingData
	writable = await fh.createWritable({ keepExistingData: true });
	await writable.write({ type: 'write', data: '123', position: 5 });
	await writable.close();

	bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
	assert.equal(new TextDecoder().decode(bytes), 'ABxyE123');

	// Shrink truncate(n)
	writable = await fh.createWritable({ keepExistingData: true });
	await writable.truncate(4);
	await writable.close();

	bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
	assert.equal(bytes.byteLength, 4);
	assert.equal(new TextDecoder().decode(bytes), 'ABxy');

	// Zero-extending truncate(n) + seek command object + write past EOF zero-fill
	writable = await fh.createWritable({ keepExistingData: true });
	await writable.truncate(7);
	await writable.write({ type: 'seek', position: 9 });
	await writable.write(new Uint8Array([0x5a]));
	await writable.close();

	bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
	assert.deepEqual([...bytes], [0x41, 0x42, 0x78, 0x79, 0, 0, 0, 0, 0, 0x5a]);

	// Command-object truncate
	writable = await fh.createWritable({ keepExistingData: true });
	await writable.write({ type: 'truncate', size: 2 });
	await writable.close();

	bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
	assert.equal(new TextDecoder().decode(bytes), 'AB');
});
