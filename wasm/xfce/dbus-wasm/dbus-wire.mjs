// D-Bus wire format used by GLib 2.86.0 gio/gdbusmessage.c.
// Keep message bodies opaque on the routing path.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
export const align = (n, a) => Math.ceil(n / a) * a;
const widths = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, h: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, v: 1, '(': 8, '{': 8 };
export const FIELD = { path: 1, interface: 2, member: 3, error: 4, reply: 5, destination: 6, sender: 7, signature: 8, fds: 9 };
const fieldTypes = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g', 9: 'u' };
export const TYPE = { method_call: 1, method_return: 2, error: 3, signal: 4 };
export const BUS = 'org.freedesktop.DBus';
export const BUS_PATH = '/org/freedesktop/DBus';
const MAX_MESSAGE = 128 * 1024 * 1024;

function one(sig, i, depth = 0) {
	if (depth > 32 || !widths[sig[i]]) throw Error('Invalid D-Bus signature');
	const t = sig[i++];
	if (t === 'a') return one(sig, i, depth + 1);
	if (t === '(' || t === '{') {
		const end = t === '(' ? ')' : '}';
		while (sig[i] !== end) i = one(sig, i, depth + 1);
		return i + 1;
	}
	return i;
}
export function types(sig) {
	const result = [];
	for (let i = 0; i < sig.length;) {
		const end = one(sig, i);
		result.push(sig.slice(i, end));
		i = end;
	}
	return result;
}

class Reader {
	constructor(bytes, little, pos = 0, end = bytes.length) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.little = little;
		this.pos = pos;
		this.end = end;
	}
	take(n) {
		const p = this.pos;
		if (p + n > this.end || n < 0) throw Error('Truncated D-Bus value');
		this.pos += n;
		return p;
	}
	pad(a) { this.take(align(this.pos, a) - this.pos); }
	value(sig, decode = true) {
		const t = sig[0];
		this.pad(widths[t]);
		const v = this.view, l = this.little;
		switch (t) {
			case 'y': return v.getUint8(this.take(1));
			case 'n': return v.getInt16(this.take(2), l);
			case 'q': return v.getUint16(this.take(2), l);
			case 'i': return v.getInt32(this.take(4), l);
			case 'u': case 'h': return v.getUint32(this.take(4), l);
			case 'b': return !!v.getUint32(this.take(4), l);
			case 'x': return v.getBigInt64(this.take(8), l);
			case 't': return v.getBigUint64(this.take(8), l);
			case 'd': return v.getFloat64(this.take(8), l);
			case 's': case 'o': case 'g': {
				const n = t === 'g' ? v.getUint8(this.take(1)) : v.getUint32(this.take(4), l);
				const p = this.take(n + 1);
				if (this.bytes[p + n] !== 0) throw Error('Missing string terminator');
				return decode ? decoder.decode(this.bytes.subarray(p, p + n)) : undefined;
			}
			case 'a': {
				const n = v.getUint32(this.take(4), l);
				const child = sig.slice(1);
				this.pad(widths[child[0]]);
				const end = this.pos + n;
				if (end > this.end) throw Error('Truncated D-Bus array');
				if (!decode) { this.pos = end; return; }
				const previous = this.end;
				this.end = end;
				const values = [];
				while (this.pos < end) values.push(this.value(child));
				this.end = previous;
				return values;
			}
			case 'v': {
				const child = this.value('g');
				if (types(child).length !== 1) throw Error('Invalid variant');
				return { signature: child, value: this.value(child, decode) };
			}
			case '(': case '{': {
				const values = types(sig.slice(1, -1)).map(child => this.value(child, decode));
				return decode ? values : undefined;
			}
			default: throw Error('Unknown D-Bus type');
		}
	}
}

class Writer {
	constructor(little) {
		this.little = little;
		this.bytes = new Uint8Array(256);
		this.pos = 0;
	}
	take(n) {
		const p = this.pos;
		this.pos += n;
		if (this.pos > this.bytes.length) {
			const b = new Uint8Array(Math.max(this.pos, this.bytes.length * 2));
			b.set(this.bytes);
			this.bytes = b;
		}
		return p;
	}
	pad(a) { this.take(align(this.pos, a) - this.pos); }
	get view() { return new DataView(this.bytes.buffer); }
	raw(bytes) { const p = this.take(bytes.length); this.bytes.set(bytes, p); }
	value(sig, value) {
		const t = sig[0], l = this.little;
		this.pad(widths[t]);
		let p;
		switch (t) {
			case 'y': p = this.take(1); this.view.setUint8(p, value); break;
			case 'n': p = this.take(2); this.view.setInt16(p, value, l); break;
			case 'q': p = this.take(2); this.view.setUint16(p, value, l); break;
			case 'i': p = this.take(4); this.view.setInt32(p, value, l); break;
			case 'u': case 'h': case 'b': p = this.take(4); this.view.setUint32(p, Number(value), l); break;
			case 'x': p = this.take(8); this.view.setBigInt64(p, BigInt(value), l); break;
			case 't': p = this.take(8); this.view.setBigUint64(p, BigInt(value), l); break;
			case 'd': p = this.take(8); this.view.setFloat64(p, value, l); break;
			case 's': case 'o': case 'g': {
				const bytes = encoder.encode(value);
				if (t === 'g' && bytes.length > 255) throw Error('Signature too long');
				this.value(t === 'g' ? 'y' : 'u', bytes.length);
				this.raw(bytes);
				this.take(1);
				break;
			}
			case 'a': {
				p = this.take(4);
				const child = sig.slice(1);
				this.pad(widths[child[0]]);
				const start = this.pos;
				for (const item of value) this.value(child, item);
				this.view.setUint32(p, this.pos - start, l);
				break;
			}
			case 'v':
				this.value('g', value.signature);
				this.value(value.signature, value.value);
				break;
			case '(': case '{':
				types(sig.slice(1, -1)).forEach((child, i) => this.value(child, value[i]));
				break;
			default: throw Error('Unknown D-Bus type');
		}
	}
	finish() { return this.bytes.slice(0, this.pos).buffer; }
}

export function messageSize(bytes) {
	if (bytes.length < 16) return 0;
	if (bytes[0] !== 108 && bytes[0] !== 66 || bytes[3] !== 1) throw Error('Invalid D-Bus fixed header');
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 108;
	const size = align(16 + v.getUint32(12, little), 8) + v.getUint32(4, little);
	if (size > MAX_MESSAGE) throw Error('D-Bus message too large');
	return size;
}

export function parseMessage(buffer) {
	const bytes = new Uint8Array(buffer), size = messageSize(bytes);
	if (!size || size !== bytes.length) throw Error('Invalid D-Bus frame length');
	const little = bytes[0] === 108;
	const r = new Reader(bytes, little, 16);
	const headerEnd = 16 + r.view.getUint32(12, little);
	r.end = headerEnd;
	const fields = new Map();
	const ranges = new Map();
	while (r.pos < headerEnd) {
		r.pad(8);
		const start = r.pos;
		const id = r.value('y'), variant = r.value('v');
		if (fieldTypes[id] && variant.signature !== fieldTypes[id] || fields.has(id)) throw Error('Invalid D-Bus header field');
		fields.set(id, variant);
		ranges.set(id, [start, r.pos]);
	}
	const bodyOffset = align(headerEnd, 8), serial = r.view.getUint32(8, little);
	if (!serial || bytes[1] < 1 || bytes[1] > 4) throw Error('Invalid D-Bus message type or serial');
	return { buffer, little, type: bytes[1], flags: bytes[2], serial, fields, ranges, headerEnd, bodyOffset };
}

export const header = (message, field) => message.fields.get(FIELD[field])?.value;
export function readBody(message) {
	const bytes = new Uint8Array(message.buffer);
	const r = new Reader(bytes, message.little, message.bodyOffset);
	const values = types(header(message, 'signature') ?? '').map(sig => r.value(sig));
	if (r.pos !== bytes.length) throw Error('D-Bus body length mismatch');
	return values;
}
export function messageArg(message, n, allowPath) {
	const sigs = types(header(message, 'signature') ?? '');
	if (sigs[n] !== 's' && !(allowPath && sigs[n] === 'o')) return null;
	const r = new Reader(new Uint8Array(message.buffer), message.little, message.bodyOffset);
	for (let i = 0; i < n; i++) r.value(sigs[i], false);
	return r.value(sigs[n]);
}

// g_dbus_message_to_blob iterates a GHashTable with g_direct_hash keys.
// Reproduce ghash.c's bucket placement, including resize eviction, instead
// of imposing a different header order on otherwise identical messages.
// This table has only byte-sized keys and no deletions.
function glibHeaderEntries(fields) {
	const primes = [7, 13, 31, 61, 127, 251, 509];
	let buckets = Array(8).fill(null), shift = 0, count = 0;
	const hash = entry => Math.max(2, entry[0]);
	const index = entry => hash(entry) * 11 % primes[shift];
	for (const entry of fields) {
		let i = index(entry), step = 0;
		while (buckets[i] !== null) i = (i + ++step) & (buckets.length - 1);
		buckets[i] = entry;
		count++;
		if (buckets.length > count + Math.floor(count / 16)) continue;
		const oldSize = buckets.length;
		shift = Math.max(0, Math.floor(Math.log2(Math.floor(count * 1.333))) - 2);
		const size = 8 << shift;
		buckets.length = size;
		buckets.fill(null, oldSize);
		const moved = new Uint8Array(size);
		for (let j = 0; j < oldSize; j++) {
			if (buckets[j] === null || moved[j]) continue;
			let item = buckets[j];
			buckets[j] = null;
			while (item !== null) {
				let k = index(item), probe = 0;
				while (moved[k]) k = (k + ++probe) & (size - 1);
				moved[k] = 1;
				[item, buckets[k]] = [buckets[k], item];
			}
		}
	}
	return buckets.filter(entry => entry !== null);
}

function writeHeader(w, type, flags, serial, fields) {
	w.take(16);
	for (const [id, variant] of glibHeaderEntries(fields)) {
		w.pad(8);
		w.value('y', id);
		w.value('v', variant);
	}
	w.view.setUint32(12, w.pos - 16, w.little);
	w.pad(8);
	w.bytes.set([w.little ? 108 : 66, type, flags, 1]);
	w.view.setUint32(8, serial, w.little);
	return w.pos;
}

export function makeMessage({ type, flags = 0, serial, fields = {}, signature = '', values = [], little = true, emptySignature = false }) {
	const map = new Map(Object.entries(fields).filter(([key, value]) => key !== 'fds' && value != null)
		.map(([key, value]) => [FIELD[key], { signature: fieldTypes[FIELD[key]], value }]));
	if (signature || emptySignature) map.set(FIELD.signature, { signature: 'g', value: signature });
	// GDBus attaches the GUnixFDList after setting the body/signature.
	// The insertion order affects GLib's hash table iteration.
	if (fields.fds != null) map.set(FIELD.fds, { signature: 'u', value: fields.fds });
	const w = new Writer(little), start = writeHeader(w, type, flags, serial, map);
	types(signature).forEach((sig, i) => w.value(sig, values[i]));
	w.view.setUint32(4, w.pos - start, little);
	return w.finish();
}

// Reuse the original allocation if the rewritten header fits its aligned span.
// Otherwise the wire format requires moving the body; never decode it.
export function rewriteHeaders(message, updates) {
	const fields = new Map(message.fields);
	for (const [key, value] of Object.entries(updates)) {
		const id = FIELD[key];
		fields.set(id, { signature: fieldTypes[id], value });
	}
	const w = new Writer(message.little);
	const start = writeHeader(w, message.type, message.flags, message.serial, fields);
	const body = new Uint8Array(message.buffer, message.bodyOffset);
	w.view.setUint32(4, body.length, message.little);
	if (start === message.bodyOffset) {
		new Uint8Array(message.buffer).set(w.bytes.subarray(0, start));
		return message.buffer;
	}
	w.raw(body);
	return w.finish();
}

// A MessagePort is a byte stream, not a D-Bus packet transport.
export class ByteStream {
	bytes = new Uint8Array(0);
	push(buffer) {
		const next = new Uint8Array(buffer);
		if (!this.bytes.length) this.bytes = next;
		else {
			const merged = new Uint8Array(this.bytes.length + next.length);
			merged.set(this.bytes);
			merged.set(next, this.bytes.length);
			this.bytes = merged;
		}
	}
	take(n) {
		if (n === this.bytes.length && this.bytes.byteOffset === 0 && n === this.bytes.buffer.byteLength) {
			const buffer = this.bytes.buffer;
			this.bytes = new Uint8Array(0);
			return buffer;
		}
		const buffer = this.bytes.slice(0, n).buffer;
		this.bytes = this.bytes.subarray(n);
		return buffer;
	}
	message() {
		const n = messageSize(this.bytes);
		return n && n <= this.bytes.length ? parseMessage(this.take(n)) : null;
	}
	line() {
		const n = this.bytes.indexOf(10);
		if (n < 0) {
			if (this.bytes.length > 65536) throw Error('SASL line too long');
			return null;
		}
		const line = new Uint8Array(this.take(n + 1));
		if (line[n - 1] !== 13) throw Error('Invalid SASL line');
		return decoder.decode(line.subarray(0, n - 1));
	}
}
