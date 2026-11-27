// Guest kernel adapter for D-Bus FD transfer. No pathname reopen: ADOPT
// verifies the authenticated sender holds the open description, and hold
// retains that same description under a private, non-process holder.
// The process bridge must translate the local fd to its kh, synchronize
// any local offset/cache, and wait for mint() before closing its fd list.
// Existing KernelFs operation numbers, not a new kernel operation.
const OP = { ADOPT: 18, READ: 13, WRITE: 14 };

const S_IFMT = 0o170000, S_IFREG = 0o100000;
const O_ACCMODE = 3, O_RDONLY = 0, O_WRONLY = 1, O_APPEND = 0o2000;
const maxGrants = 16;
let nextHolder = -1;
const encoder = new TextEncoder(), decoder = new TextDecoder();

function pack(args, bytes) {
	const json = encoder.encode(JSON.stringify(args));
	const data = new Uint8Array(4 + json.length + (bytes?.length ?? 0));
	new DataView(data.buffer).setUint32(0, json.length, true);
	data.set(json, 4);
	if (bytes) data.set(bytes, 4 + json.length);
	return data;
}

async function request(fs, pid, op, handle, b = 0, args = {}, bytes) {
	const result = await fs.request(pid, op, handle, b, pack(args, bytes));
	if (!result || result.value < 0) {
		const error = Error('Guest FD request failed: ' + result?.value);
		error.errno = -(result?.value ?? -8);
		throw error;
	}
	return result;
}

async function retain(fs, pid, handle) {
	if (!Number.isSafeInteger(handle) || handle < 1) throw Error('Invalid guest open description');
	const result = await request(fs, pid, OP.ADOPT, handle);
	const info = JSON.parse(decoder.decode(result.bytes));
	if ((info.attr.mode & S_IFMT) !== S_IFREG || !Number.isSafeInteger(info.attr.size) || info.attr.size < 0 ||
		(info.flags & O_ACCMODE) === O_WRONLY) throw Error('Loop backing must be a readable regular guest file');
	// The handle is never reused; the caller's descriptor must remain
	// open until the export acknowledgement. A distinct negative holder
	// prevents process-exit cleanup from dropping the transferred lease.
	if (nextHolder < -Number.MAX_SAFE_INTEGER) throw Error('FD holder space exhausted');
	const holder = nextHolder--;
	if (!fs.hold(handle, holder)) throw Error('Guest FD closed before retention');
	let released = false;
	const live = () => { if (released) throw Error('Guest FD lease released'); };
	const bounded = (offset, length) => {
		live();
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
			offset > info.attr.size || length > info.attr.size - offset) throw Error('Guest FD backing range');
	};
	const readOnly = (info.flags & O_ACCMODE) === O_RDONLY || !!(info.flags & O_APPEND);
	return {
		backing: {
			name: info.path, size: info.attr.size, readOnly,
			async read(offset, length) {
				bounded(offset, length);
				const result = await request(fs, holder, OP.READ, handle, length, { pos: offset });
				if (result.value > length || result.bytes?.length !== 8 + result.value) throw Error('Invalid guest FD read');
				return result.bytes.slice(8);
			},
			async write(offset, bytes) {
				bounded(offset, bytes.length);
				if (readOnly) throw Error('Guest FD is read-only');
				const result = await request(fs, holder, OP.WRITE, handle, 0, { pos: offset }, bytes);
				if (result.value !== bytes.length) throw Error('Short guest FD write');
			},
			async flush() { live(); await fs.flush(); },
		},
		release() {
			if (released) return;
			released = true;
			// NativeFs queues releaseAll behind outstanding I/O. KernelFs
			// handles it synchronously. Neither closes another holder.
			fs.releaseAll(holder);
		},
	};
}

// One instance per authenticated connection, not per user name or PID
// string supplied by the guest. The trusted kernel alone may mint grants.
export function createGuestFdGrants(fs, pid, { timeout = 25000 } = {}) {
	if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid guest process identity');
	const pending = new Map();
	let closed = false, minting = 0;
	const release = token => {
		const entry = pending.get(token);
		if (!entry) return;
		pending.delete(token);
		clearTimeout(entry.timer);
		entry.lease.release();
	};
	const close = () => {
		closed = true;
		for (const token of pending.keys()) release(token);
	};
	const identity = Object.freeze({
		close,
		pid,
		claimGrant(token) {
			const entry = pending.get(token);
			if (!entry || closed) throw Error('Unknown guest FD grant');
			pending.delete(token);
			clearTimeout(entry.timer);
			return entry.lease;
		},
	});
	return {
		identity,
		async mint(handles) {
			if (closed || !Array.isArray(handles) || !handles.length ||
				pending.size + minting + handles.length > maxGrants) throw Error('Invalid guest FD grant count');
			minting += handles.length;
			const tokens = [];
			try {
				for (const handle of handles) {
					const lease = await retain(fs, pid, handle);
					if (closed) { lease.release(); throw Error('Guest FD sender closed'); }
					const token = crypto.randomUUID();
					const timer = setTimeout(() => release(token), timeout);
					timer.unref?.();
					pending.set(token, { lease, timer });
					tokens.push(token);
				}
				return tokens;
			} catch (error) {
				for (const token of tokens) release(token);
				throw error;
			} finally { minting -= handles.length; }
		},
		close,
	};
}
