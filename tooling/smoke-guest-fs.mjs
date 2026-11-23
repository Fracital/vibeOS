// Real Chromium stress test for src/dom/guestFs.ts, the OPFS guest filesystem
// that replaced Dusk's TFS backend. Every backend here is rooted in a private
// OPFS directory under .vibeos-fs-tests with its own lock name, so user files
// and the live desktop filesystem are never touched. The directory is removed
// in finally.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const runId = 'run-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const pass = (name, detail) => {
	results.push({ name, ok: true });
	console.log('PASS ' + name + (detail === undefined ? '' : ': ' + JSON.stringify(detail)));
};

const openTab = async () => {
	const target = await (await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' })).json();
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	let sequence = 0;
	const pending = new Map();
	const exceptions = [];
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			exceptions.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	socket.addEventListener('close', () => {
		for (const request of pending.values()) request.reject(Error('CDP socket closed'));
		pending.clear();
	});
	const send = (method, params = {}, timeout = 120000) =>
		new Promise((resolve, reject) => {
			const id = ++sequence;
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(Error('Timed out: ' + method));
			}, timeout);
			pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			socket.send(JSON.stringify({ id, method, params }));
		});
	const evaluate = async (expression, timeout) => {
		const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
		if (reply.exceptionDetails)
			throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	};
	await send('Runtime.enable');
	await send('Page.enable');
	// A same-origin static page is enough: these tests import the backend
	// module directly and do not boot the desktop or the Dusk kernel.
	await send('Page.navigate', { url: new URL('/favicon.png', origin).href });
	for (let attempt = 0; attempt < 100; attempt++) {
		try {
			if ((await evaluate('location.origin')) === new URL(origin).origin) break;
		} catch {}
		await pause(100);
	}
	const close = async () => {
		try {
			socket.close();
		} catch {}
		await fetch(endpoint + '/json/close/' + target.id).catch(() => {});
	};
	return { target, send, evaluate, close, exceptions };
};

// Each tab gets a helper that builds a backend on the private test root.
const prelude = (name, extra = '') => `
	const {createGuestFsBackend, testRootName} = await import('/src/dom/guestFs.ts');
	const opfs = await navigator.storage.getDirectory();
	const tests = await opfs.getDirectoryHandle(testRootName, {create: true});
	const root = await tests.getDirectoryHandle(${JSON.stringify(runId)}, {create: true});
	const fs = await createGuestFsBackend({root, lockName: 'vibeos-guest-fs-test-' + ${JSON.stringify(runId)}, ${extra}});
	const name = ${JSON.stringify(name)};
`;

const tabs = [];
let cleanup = 'not-run';
try {
	for (let index = 0; index < 3; index++) tabs.push(await openTab());

	// 1. Concurrency: three tabs, eight workers each, overlapping mutations
	// on shared and private paths while readers check that a continuously
	// rewritten file is never missing, unreadable or torn.
	const workload = (tab) => `(async () => {
		${prelude('tab' + tab)}
		await fs.mkdir('/shared', {recursive: true});
		await fs.mkdir('/private-' + name, {recursive: true});
		if (${tab} === 0) await fs.writeFile('/shared/hot.txt', 'v0:' + 'x'.repeat(4000));
		const errors = {};
		const torn = [];
		let operations = 0;
		const record = (error, operation) => {
			const key = operation + ' ' + (error?.code ?? error?.name ?? 'unknown') + ' ' + String(error?.message ?? error).slice(0, 80);
			errors[key] = (errors[key] ?? 0) + 1;
		};
		const expected = new Set(['ENOENT', 'EEXIST', 'ENOTEMPTY']);
		const end = Date.now() + 9000;
		const worker = async (id) => {
			let iteration = 0;
			while (Date.now() < end) {
				iteration++;
				const mine = '/private-' + name + '/w' + id + '-' + (iteration % 4);
				const step = async (operation, task, allowed = []) => {
					try {
						await task();
						operations++;
					} catch (error) {
						if (!allowed.includes(error?.code)) record(error, operation);
					}
				};
				await step('write', () => fs.writeFile(mine, 'data-' + iteration));
				await step('stat', () => fs.stat(mine));
				await step('read', async () => {
					const text = await fs.readFile(mine);
					if (!text.startsWith('data-')) throw Error('unexpected private contents ' + text.slice(0, 20));
				});
				await step('chmod', () => fs.chmod(mine, 0o600));
				await step('symlink', () => fs.symlink(mine, mine + '.lnk'), ['EEXIST']);
				await step('readlink', async () => {
					if ((await fs.readlink(mine + '.lnk')) !== mine) throw Error('wrong link target');
				}, ['ENOENT']);
				await step('rename', () => fs.rename(mine, mine + '.moved'));
				await step('rm', () => fs.rm(mine + '.moved'));
				await step('rm-link', () => fs.rm(mine + '.lnk'), ['ENOENT']);
				// Shared-path contention: other tabs create, rename and remove
				// the same names, so ENOENT and EEXIST are legitimate outcomes.
				const contested = '/shared/c' + (iteration % 3);
				await step('shared-write', () => fs.writeFile(contested, name + ':' + iteration), [...expected]);
				await step('shared-rename', () => fs.rename(contested, contested + '.r'), [...expected]);
				await step('shared-rm', () => fs.rm(contested + '.r'), [...expected]);
				await step('shared-mkdir', () => fs.mkdir('/shared/d' + (iteration % 2)), [...expected]);
				await step('shared-rmdir', () => fs.rm('/shared/d' + (iteration % 2)), [...expected]);
				if (id === 0) {
					await step('hot-write', () => fs.writeFile('/shared/hot.txt', name + iteration + ':' + 'x'.repeat(4000 + (iteration % 7))));
				} else {
					await step('hot-read', async () => {
						const text = await fs.readFile('/shared/hot.txt');
						const match = /^(?:v0|tab\\d+):(x+)$/.exec(text);
						if (!match || match[1].length < 4000) torn.push(text.length);
					});
					// Dusk's TFS answered exists() false and stat() EIO or EISDIR
					// for this file while another tab was rewriting it.
					await step('hot-exists', async () => {
						if (!(await fs.exists('/shared/hot.txt'))) throw Error('exists() false negative');
					});
					await step('hot-stat', async () => {
						const stat = await fs.stat('/shared/hot.txt');
						if (!stat.isFile || stat.size < 4002) throw Error('bad stat ' + JSON.stringify(stat));
					});
				}
			}
		};
		await Promise.all(Array.from({length: 8}, (_, id) => worker(id)));
		return {operations, errors, torn: torn.length};
	})()`;
	const concurrency = await Promise.all(tabs.map((tab, index) => tab.evaluate(workload(index), 180000)));
	for (const [index, outcome] of concurrency.entries()) {
		assert.deepEqual(outcome.errors, {}, 'tab ' + index + ' unexpected errors ' + JSON.stringify(outcome.errors));
		assert.equal(outcome.torn, 0, 'tab ' + index + ' observed torn reads');
		assert.ok(outcome.operations > 100, 'tab ' + index + ' made progress');
	}
	pass(
		'three tabs x eight workers: no ENOENT, EIO or torn reads under contention',
		concurrency.map((item) => item.operations)
	);

	const consistency = await tabs[0].evaluate(`(async () => {
		${prelude('check')}
		const inodes = await fs.inodes();
		const missing = [];
		for (const path of inodes.keys()) if (!(await fs.exists(path))) missing.push(path);
		const journal = JSON.parse(await (await (await root.getFileHandle('.vibeos-inodes.json')).getFile()).text());
		const links = [...inodes.values()].filter((inode) => inode.target).length;
		return {entries: inodes.size, missing, format: journal.format, links, listing: await fs.readdir('/')};
	})()`);
	assert.equal(consistency.format, 1);
	assert.deepEqual(consistency.missing, [], 'journal entries must describe existing paths');
	assert.ok(!consistency.listing.some((name) => name.startsWith('.vibeos')), 'journal files are hidden');
	pass('journal parses and has no entries for removed paths after contention', consistency);

	// 2. Crash during a write: a tab rewrites a 4 MiB file with alternating
	// uniform contents and is closed or reloaded mid-write. The survivor must
	// see one complete version, a valid journal and a free lock.
	for (const mode of ['close', 'reload']) {
		const victim = await openTab();
		await victim.evaluate(`(async () => {
			${prelude('victim')}
			globalThis.crashFs = fs;
			await fs.writeFileBytes('/crash.bin', new Uint8Array(4 << 20).fill(65));
			globalThis.crashLoop = (async () => {
				for (let round = 0; ; round++) {
					await fs.writeFileBytes('/crash.bin', new Uint8Array(4 << 20).fill(round % 2 ? 65 : 66));
					await fs.chmod('/crash.bin', round % 2 ? 0o640 : 0o600);
				}
			})();
			return true;
		})()`);
		await pause(700);
		if (mode === 'close') await victim.close();
		else {
			await victim.send('Page.reload', { ignoreCache: true }).catch(() => {});
			await pause(1500);
		}
		const survivor = await tabs[1].evaluate(
			`(async () => {
			${prelude('survivor')}
			const started = performance.now();
			const bytes = await fs.readFileBytes('/crash.bin');
			const first = bytes[0];
			const uniform = bytes.every((value) => value === first);
			const stat = await fs.stat('/crash.bin');
			await fs.writeFile('/after-crash.txt', 'lock-free');
			return {length: bytes.length, first, uniform, mode: (stat.mode & 0o777).toString(8), waitedMs: Math.round(performance.now() - started), after: await fs.readFile('/after-crash.txt')};
		})()`,
			60000
		);
		if (mode === 'reload') await victim.close();
		assert.equal(survivor.length, 4 << 20);
		assert.ok(survivor.uniform && [65, 66].includes(survivor.first), 'crash left a torn file');
		assert.ok(['600', '640'].includes(survivor.mode));
		assert.equal(survivor.after, 'lock-free');
		pass(
			'tab ' + mode + ' during a 4 MiB rewrite leaves a complete file, valid journal and released lock',
			survivor
		);
	}

	// A crash between publishing the generation token and the journal must
	// make other contexts reload rather than trust a stale cache.
	const generation = await tabs[2].evaluate(`(async () => {
		${prelude('gen')}
		await fs.writeFile('/gen.txt', 'one');
		await fs.chmod('/gen.txt', 0o600);
		const handle = await root.getFileHandle('.vibeos-inodes.gen');
		const writable = await handle.createWritable();
		await writable.write(crypto.randomUUID());
		await writable.close();
		const mode = ((await fs.stat('/gen.txt')).mode & 0o777).toString(8);
		await fs.chmod('/gen.txt', 0o640);
		return {mode, after: ((await fs.stat('/gen.txt')).mode & 0o777).toString(8)};
	})()`);
	assert.deepEqual(generation, { mode: '600', after: '640' });
	pass('interrupted generation publish forces a journal reload without losing metadata', generation);

	// 3. Persistence: a fresh backend in a new tab reads what an earlier,
	// now closed tab wrote, including modes, owners, times and symlinks.
	const writer = await openTab();
	const written = await writer.evaluate(`(async () => {
		${prelude('persist')}
		await fs.mkdir('/persist/deep', {recursive: true});
		await fs.writeFile('/persist/deep/file.txt', 'persisted\\n');
		await fs.chmod('/persist/deep/file.txt', 0o751);
		await fs.chown('/persist/deep/file.txt', 1000, 1000);
		await fs.utimes('/persist/deep/file.txt', 1000000000000, 1200000000000);
		await fs.symlink('deep/file.txt', '/persist/link');
		await fs.symlink('/persist/missing', '/persist/dangling');
		return true;
	})()`);
	assert.equal(written, true);
	await writer.close();
	const reader = await openTab();
	const persisted = await reader.evaluate(`(async () => {
		${prelude('persist-read')}
		const file = await fs.stat('/persist/deep/file.txt');
		const link = await fs.lstat('/persist/link');
		return {
			text: await fs.readFile('/persist/deep/file.txt'),
			mode: (file.mode & 0o7777).toString(8),
			type: (file.mode & 0o170000).toString(8),
			mtime: file.mtimeMs,
			link: {symlink: link.isSymlink, type: (link.mode & 0o170000).toString(8), target: await fs.readlink('/persist/link')},
			dangling: await fs.readlink('/persist/dangling'),
			listing: await fs.readdir('/persist'),
		};
	})()`);
	await reader.close();
	assert.deepEqual(persisted, {
		text: 'persisted\n',
		mode: '751',
		type: '100000',
		mtime: 1200000000000,
		link: { symlink: true, type: '120000', target: 'deep/file.txt' },
		dangling: '/persist/missing',
		listing: ['dangling', 'deep', 'link'],
	});
	pass('contents, modes, explicit times and symlinks persist into a new browser context', persisted);

	// 4. Quota exhaustion with a configured cap: clean ENOSPC, no partial
	// files, previous contents kept, space reusable after removal.
	const quota = await tabs[0].evaluate(`(async () => {
		const {createGuestFsBackend, testRootName} = await import('/src/dom/guestFs.ts');
		const opfs = await navigator.storage.getDirectory();
		const tests = await opfs.getDirectoryHandle(testRootName, {create: true});
		const root = await (await tests.getDirectoryHandle(${JSON.stringify(runId)}, {create: true})).getDirectoryHandle('quota', {create: true});
		const fs = await createGuestFsBackend({root, lockName: 'vibeos-guest-fs-quota-' + ${JSON.stringify(runId)}, quotaBytes: 64 * 1024});
		const attempt = async (task) => { try { await task(); return 'ok'; } catch (error) { return error.code + '|' + error.message; } };
		const first = await attempt(() => fs.writeFileBytes('/a.bin', new Uint8Array(40 * 1024).fill(1)));
		const second = await attempt(() => fs.writeFileBytes('/b.bin', new Uint8Array(40 * 1024).fill(2)));
		const bExists = await fs.exists('/b.bin');
		const grow = await attempt(() => fs.writeFileBytes('/a.bin', new Uint8Array(70 * 1024).fill(3)));
		const aBytes = await fs.readFileBytes('/a.bin');
		const handle = await fs.openHandle('/c.bin', 64 | 512);
		await fs.writeHandle(handle.handle, new Uint8Array(30 * 1024), 0);
		const close = await attempt(() => fs.closeHandle(handle.handle));
		const cExists = await fs.exists('/c.bin');
		const cSize = cExists ? (await fs.stat('/c.bin')).size : -1;
		const usage = await fs.usage();
		await fs.rm('/a.bin');
		const after = await attempt(() => fs.writeFileBytes('/b.bin', new Uint8Array(40 * 1024).fill(2)));
		return {first, second, bExists, grow, aLength: aBytes.length, aFirst: aBytes[0], close, cExists, cSize, usage, after, usageAfter: await fs.usage()};
	})()`);
	assert.equal(quota.first, 'ok');
	assert.match(quota.second, /^ENOSPC\|ENOSPC: no space left on device, write '\/b\.bin'$/);
	assert.equal(quota.bExists, false);
	assert.match(quota.grow, /^ENOSPC\|/);
	assert.equal(quota.aLength, 40 * 1024);
	assert.equal(quota.aFirst, 1);
	assert.match(quota.close, /^ENOSPC\|/);
	assert.equal(quota.cSize, 0, 'O_CREAT file stays empty when its flush exceeds the cap');
	assert.equal(quota.usage.used, 40 * 1024);
	assert.equal(quota.after, 'ok');
	assert.equal(quota.usageAfter.used, 40 * 1024);
	pass('configured size cap reports ENOSPC without partial files and frees space after rm', quota);

	// Real browser quota: shrink the origin quota through CDP so OPFS itself
	// raises QuotaExceededError, then restore it in finally.
	const usage = await tabs[0].evaluate('navigator.storage.estimate().then((value) => value.usage)');
	await tabs[0].send('Storage.overrideQuotaForOrigin', {
		origin: new URL(origin).origin,
		quotaSize: usage + 256 * 1024,
	});
	try {
		const real = await tabs[0].evaluate(`(async () => {
			${prelude('real-quota')}
			const attempt = async (task) => { try { await task(); return 'ok'; } catch (error) { return error.code + '|' + error.message; } };
			await fs.writeFile('/real.txt', 'small');
			const huge = await attempt(() => fs.writeFileBytes('/real.txt', new Uint8Array(8 << 20)));
			const fresh = await attempt(() => fs.writeFileBytes('/real-new.bin', new Uint8Array(8 << 20)));
			return {huge, fresh, text: await fs.readFile('/real.txt'), freshExists: await fs.exists('/real-new.bin')};
		})()`);
		assert.match(real.huge, /^ENOSPC\|ENOSPC: no space left on device, write '\/real\.txt'$/);
		assert.match(real.fresh, /^ENOSPC\|/);
		assert.equal(real.text, 'small');
		assert.equal(real.freshExists, false);
		pass('browser QuotaExceededError maps to ENOSPC and keeps the previous contents', real);
	} finally {
		await tabs[0].send('Storage.overrideQuotaForOrigin', { origin: new URL(origin).origin });
	}

	const exceptions = tabs.flatMap((tab) => tab.exceptions);
	assert.deepEqual(exceptions, [], 'uncaught page exceptions');
	pass('no uncaught page exceptions');
} finally {
	if (tabs[0]) {
		cleanup = await tabs[0]
			.evaluate(
				`(async () => {
				const {testRootName} = await import('/src/dom/guestFs.ts');
				const opfs = await navigator.storage.getDirectory();
				const tests = await opfs.getDirectoryHandle(testRootName, {create: true});
				await tests.removeEntry(${JSON.stringify(runId)}, {recursive: true});
				let remaining = 0;
				for await (const _ of tests.keys()) remaining++;
				if (!remaining) await opfs.removeEntry(testRootName, {recursive: true});
				return 'removed';
			})()`
			)
			.catch((error) => 'FAILED: ' + error.message);
	}
	for (const tab of tabs) await tab.close();
	console.log('GUEST_FS_SUMMARY ' + JSON.stringify({ passed: results.length, cleanup }));
}
if (cleanup !== 'removed') process.exitCode = 1;
