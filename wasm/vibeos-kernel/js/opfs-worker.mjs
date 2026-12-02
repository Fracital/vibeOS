// The OPFS side of the C kernel's store (src/driver_web.c). kfs-worker.mjs
// runs the C code and blocks on Atomics.wait for each store call; this
// worker does the call, which OPFS only offers asynchronously, and writes
// the answer into the shared reply area. File bytes are written with a
// FileSystemSyncAccessHandle and read with getFile (). The layout is src/dom/guestFs.ts's, and
// so are its error names and its Web Lock, which this worker holds between
// a lock and an unlock call so the C side and guestFs.ts take turns.
//
// Started with one message, { port }, the port kfs-worker.mjs talks on.

import { CAP, HEADER, STATE, STATUS, TOTAL, CHUNK, HAS_BYTES, NUMS, SEQ } from './store-layout.mjs';

const errnos = { ENOENT: 44, ENOTDIR: 54, ENOSPC: 51, ENOTEMPTY: 55, EBUSY: 10, EACCES: 2, EIO: 29, EINVAL: 28 };
// guestFs.ts's translate ()
const errnoOf = (error) => {
	const name = error instanceof DOMException || error instanceof Error ? error.name : '';
	const code =
		name === 'NotFoundError'
			? 'ENOENT'
			: name === 'TypeMismatchError'
				? 'ENOTDIR'
				: name === 'QuotaExceededError'
					? 'ENOSPC'
					: name === 'InvalidModificationError'
						? 'ENOTEMPTY'
						: name === 'NoModificationAllowedError'
							? 'EBUSY'
							: name === 'SecurityError'
								? 'EACCES'
								: 'EIO';
	return -errnos[code];
};

// The conformance test's trap: a navigator.storage.persist () that never
// answers, as Firefox's does until the user answers its prompt, and counts
// the calls. Nothing here asks for persistence or any storage permission;
// the trap proves it.
let persistCalls = 0;
const setPersistTrap = () => {
	if (!self.navigator || !navigator.storage) return;
	Object.defineProperty(navigator.storage, 'persist', {
		configurable: true,
		value: () => {
			persistCalls++;
			return new Promise(() => {});
		},
	});
};

let root = null;
let lockName = 'vibeos-guest-fs';
let release = null;
let sab = null;
let i32 = null;
let f64 = null;
let bytes = null;
// the reply bytes not yet fetched
let pending = null;

const parts = (path) => path.split('/').filter(Boolean);

const parentOf = async (path) => {
	const names = parts(path);
	const name = names.pop();
	let dir = root;
	for (const part of names) dir = await dir.getDirectoryHandle(part);
	return [dir, name];
};

// the entry at PATH, or null when it or a parent is missing or a parent is a file
const entryAt = async (path) => {
	const names = parts(path);
	if (!names.length) return { kind: 'directory', handle: root };
	let dir = root;
	try {
		for (const part of names.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
	} catch (error) {
		if (error.name === 'NotFoundError' || error.name === 'TypeMismatchError') return null;
		throw error;
	}
	const name = names[names.length - 1];
	try {
		return { kind: 'file', handle: await dir.getFileHandle(name) };
	} catch (error) {
		if (error.name === 'NotFoundError') return null;
		if (error.name !== 'TypeMismatchError') throw error;
	}
	return { kind: 'directory', handle: await dir.getDirectoryHandle(name) };
};

// Reads take getFile (), which shares: a read holds only the shared lock,
// and guestFs.ts may read the same file at the same time. A sync access
// handle is exclusive, so it is kept for writes, which hold the exclusive lock.
// getFile () hands back a snapshot with a captured size and modification time;
// reading its bytes after another realm (a reloading tab's unwaited flush)
// rewrote the file throws InvalidStateError or NotReadableError, and a
// createWritable swap can make the already-resolved handle's getFile () throw
// NotFoundError transiently. The handle still resolves the live file, so
// re-fetch the snapshot and read again a few times. Matches src/dom/guestFs.ts
// readSnapshot ().
const snapshotRace = (error) =>
	error instanceof DOMException &&
	(error.name === 'InvalidStateError' || error.name === 'NotReadableError' || error.name === 'NotFoundError');
const readFile = async (handle) => {
	let lastError;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			return new Uint8Array(await (await handle.getFile()).arrayBuffer());
		} catch (error) {
			if (!snapshotRace(error)) throw error;
			lastError = error;
			await new Promise((resolve) => setTimeout(resolve, attempt));
		}
	}
	throw lastError;
};

const writeFile = async (dir, name, data) => {
	const handle = await dir.getFileHandle(name, { create: true });
	const access = await handle.createSyncAccessHandle();
	try {
		access.truncate(0);
		let done = 0;
		while (done < data.length) {
			const n = access.write(data.subarray(done), { at: done });
			if (!Number.isSafeInteger(n) || n <= 0 || n > data.length - done) throw new Error('OPFS write made no progress');
			done += n;
		}
		access.flush();
	} finally {
		access.close();
	}
};

const copyTree = async (from, to) => {
	for await (const [name, handle] of from.entries()) {
		if (handle.kind === 'file') await writeFile(to, name, await readFile(handle));
		else await copyTree(handle, await to.getDirectoryHandle(name, { create: true }));
	}
};

const ops = {
	async open(rootPath, lock) {
		let dir = await navigator.storage.getDirectory();
		for (const part of parts(rootPath)) dir = await dir.getDirectoryHandle(part, { create: true });
		root = dir;
		lockName = lock || 'vibeos-guest-fs';
		return 0;
	},
	async close() {
		ops.unlock();
		root = null;
		return 0;
	},
	async kind(path) {
		const entry = await entryAt(path);
		if (!entry) return { nums: [0, 0, 0] };
		if (entry.kind === 'directory') return { nums: [2, 0, 0] };
		const file = await entry.handle.getFile();
		return { nums: [1, file.size, file.lastModified] };
	},
	async read(path) {
		const entry = await entryAt(path);
		if (!entry) return -errnos.ENOENT;
		if (entry.kind !== 'file') return -31;
		return { bytes: await readFile(entry.handle) };
	},
	async write(path, data) {
		const [dir, name] = await parentOf(path);
		await writeFile(dir, name, data);
		return 0;
	},
	async mkdir(path) {
		const [dir, name] = await parentOf(path);
		await dir.getDirectoryHandle(name, { create: true });
		return 0;
	},
	async remove(path, recursive) {
		const [dir, name] = await parentOf(path);
		await dir.removeEntry(name, { recursive });
		return 0;
	},
	async list(path) {
		const entry = await entryAt(path);
		if (!entry) return -errnos.ENOENT;
		if (entry.kind !== 'directory') return -errnos.ENOTDIR;
		const names = [];
		for await (const name of entry.handle.keys()) names.push(name);
		return { bytes: new TextEncoder().encode(names.map((name) => name + '\0').join('')) };
	},
	// guestFs.ts's rename: a copy, then the source removed
	async move(from, to, isDir, replace) {
		const [sourceParent, sourceName] = await parentOf(from);
		const [targetParent, targetName] = await parentOf(to);
		if (!isDir) {
			const source = await sourceParent.getFileHandle(sourceName);
			await writeFile(targetParent, targetName, await readFile(source));
			await sourceParent.removeEntry(sourceName);
			return 0;
		}
		if (replace) await targetParent.removeEntry(targetName, { recursive: true });
		await copyTree(
			await sourceParent.getDirectoryHandle(sourceName),
			await targetParent.getDirectoryHandle(targetName, { create: true })
		);
		await sourceParent.removeEntry(sourceName, { recursive: true });
		return 0;
	},
	async lock(exclusive) {
		if (release) return -errnos.EINVAL;
		await new Promise((granted, rejected) => {
			// A failed Web Locks request must wake the C caller too. Grant
			// only after installing release, not before.
			navigator.locks.request(lockName, { mode: exclusive ? 'exclusive' : 'shared' }, () =>
				new Promise((done) => {
					release = done;
					granted();
				})
			).catch(rejected);
		});
		return 0;
	},
	unlock() {
		if (release) release();
		release = null;
		return 0;
	},
	async token() {
		return { bytes: new TextEncoder().encode(crypto.randomUUID()) };
	},
};

const answer = (seq, status, reply) => {
	const out = reply && reply.bytes ? reply.bytes : null;
	i32[STATUS] = status;
	i32[HAS_BYTES] = out ? 1 : 0;
	if (reply && reply.nums) f64.set(reply.nums, NUMS);
	pending = out;
	sendChunk(seq, 0);
};

// seq is the number of the message answered; kfs-worker.mjs checks it
const sendChunk = (seq, offset) => {
	const out = pending;
	const n = out ? Math.min(CAP, out.length - offset) : 0;
	i32[TOTAL] = out ? out.length : 0;
	i32[CHUNK] = n;
	if (n > 0) bytes.set(out.subarray(offset, offset + n));
	if (out && offset + n >= out.length) pending = null;
	Atomics.store(i32, SEQ, seq);
	Atomics.store(i32, STATE, 1);
	if (lateNotify) Atomics.wait(pause, 0, 0, 3);
	Atomics.notify(i32, STATE);
};

const onMessage = async ({ data }) => {
	if (data.sab) {
		sab = data.sab;
		i32 = new Int32Array(sab, 0, HEADER / 4);
		f64 = new Float64Array(sab, 0, HEADER / 8);
		bytes = new Uint8Array(sab, HEADER, CAP);
		return;
	}
	if (data.op === 'persistCalls') {
		answer(data.seq, persistCalls, null);
		return;
	}
	if (data.op === 'fetch') {
		sendChunk(data.seq, data.offset);
		return;
	}
	try {
		const result = await ops[data.op](...data.args);
		if (typeof result === 'number') answer(data.seq, result, null);
		else answer(data.seq, 0, result);
	} catch (error) {
		answer(data.seq, errnoOf(error), null);
	}
};

// conformance run L only: the answer is in before its notify goes out, by
// more than kfs-worker.mjs's pause, so the notify reaches the next call's wait
let lateNotify = false;
const pause = new Int32Array(new SharedArrayBuffer(4));

self.onmessage = ({ data }) => {
	if (data.persistTrap) setPersistTrap();
	lateNotify = !!data.lateNotify;
	data.port.onmessage = (event) => {
		void onMessage(event);
	};
};
