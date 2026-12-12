// Wisp v2 packets the guest network bridge speaks: the INFO handshake, byte credit both ways
// (holyWisp extensions 0xE2 and 0xE4) and the virtual LAN (0xE6). Layouts follow
// holyWisp docs/extensions.md; integers little-endian, vLAN addresses in network byte order.

import { hotWispDecodeVlanAccept, hotWispEncodeVlanJoin } from '../nt/x86hle/vibeHotBridges';

export const WISP_V2_PROTOCOL = 'wisp-v2';
export const WISP_INFO = 0x05;
export const WISP_V2_MAJOR = 2;
export const WISP_V2_MINOR = 1;

export const EXT_UDP = 0x01;
export const EXT_STREAM_CONFIRM = 0x05;
export const EXT_CREDIT = 0xE2;
export const EXT_STREAM_LIMIT = 0xE3;
export const EXT_UPLOAD_CREDIT = 0xE4;
export const EXT_VLAN = 0xE6;

export const VLAN_FLAG_UDP = 0x01;
// server-opened stream ids (ACCEPT) start here; a client never opens one with the top bit set
export const VLAN_SERVER_STREAM_BASE = 0x80000001;

export const VLAN_JOIN = 0x01;
export const VLAN_LEAVE = 0x02;
export const VLAN_LISTEN = 0x03;
export const VLAN_UNLISTEN = 0x04;
export const VLAN_ANNOUNCE = 0x05;
export const VLAN_WITHDRAW = 0x06;
export const VLAN_RENAME = 0x07;
export const VLAN_ASSIGN = 0x81;
export const VLAN_REFUSED = 0x82;
export const VLAN_PEER = 0x83;
export const VLAN_SERVICE = 0x84;
export const VLAN_ACCEPT = 0x85;
export const VLAN_SYNCED = 0x86;
export const VLAN_ROOM = 0x87;
export const VLAN_LEFT = 0x88;

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface WispInfo {
	major: number;
	minor: number;
	exts: Map<number, Uint8Array>;
}

export function parseInfo(pkt: Uint8Array): WispInfo | null {
	if (pkt.length < 7 || pkt[0] !== WISP_INFO) return null;
	const exts = new Map<number, Uint8Array>();
	const v = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
	let p = 7;
	while (p + 5 <= pkt.length) {
		const id = pkt[p];
		const len = v.getUint32(p + 1, true);
		if (p + 5 + len > pkt.length) break;
		exts.set(id, pkt.subarray(p + 5, p + 5 + len));
		p += 5 + len;
	}
	return { major: pkt[5], minor: pkt[6], exts };
}

export function buildInfo(exts: ReadonlyArray<readonly [number, Uint8Array]>): Uint8Array {
	let len = 7;
	for (const [, meta] of exts) len += 5 + meta.length;
	const out = new Uint8Array(len);
	const v = new DataView(out.buffer);
	out[0] = WISP_INFO;
	out[5] = WISP_V2_MAJOR;
	out[6] = WISP_V2_MINOR;
	let p = 7;
	for (const [id, meta] of exts) {
		out[p] = id;
		v.setUint32(p + 1, meta.length, true);
		out.set(meta, p + 5);
		p += 5 + meta.length;
	}
	return out;
}

export function le32(n: number): Uint8Array {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n >>> 0, true);
	return b;
}

// CREDIT (0xE2) and UPLOAD_CREDIT (0xE4): type, stream, limit(u64 LE) counted from the stream's start
export function buildCredit(type: number, streamId: number, limit: number): Uint8Array {
	const out = new Uint8Array(13);
	const v = new DataView(out.buffer);
	out[0] = type;
	v.setUint32(1, streamId >>> 0, true);
	v.setBigUint64(5, BigInt(Math.max(0, Math.floor(limit))), true);
	return out;
}

export function parseCreditLimit(pkt: Uint8Array): number | null {
	if (pkt.length < 13) return null;
	return Number(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getBigUint64(5, true));
}

export function buildVlan(streamId: number, op: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
	const out = new Uint8Array(6 + body.length);
	out[0] = EXT_VLAN;
	new DataView(out.buffer).setUint32(1, streamId >>> 0, true);
	out[5] = op;
	out.set(body, 6);
	return out;
}

// strings: UTF-8 with a length in front, no byte under 0x20, cut to max bytes on a char boundary
function str(s: string, max: number, lenBytes: 1 | 2): Uint8Array {
	let bytes = enc.encode(s.replace(/[\u0000-\u001f]/g, ''));
	if (bytes.length > max) bytes = enc.encode(dec.decode(bytes.subarray(0, max)).replace(/�$/, ''));
	const out = new Uint8Array(lenBytes + bytes.length);
	if (lenBytes === 1) out[0] = bytes.length;
	else new DataView(out.buffer).setUint16(0, bytes.length, true);
	out.set(bytes, lenBytes);
	return out;
}

function cat(...parts: Uint8Array[]): Uint8Array {
	let n = 0;
	for (const p of parts) n += p.length;
	const out = new Uint8Array(n);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

function u16(n: number): Uint8Array {
	const b = new Uint8Array(2);
	new DataView(b.buffer).setUint16(0, n & 0xFFFF, true);
	return b;
}

export function vlanJoinBody(room: string, name: string, clientKey: Uint8Array): Uint8Array {
	const hotPkt = hotWispEncodeVlanJoin(room, name || 'vibeOS', clientKey);
	if (hotPkt && hotPkt.length >= 6) {
		return hotPkt.subarray(6);
	}
	const key = new Uint8Array(16);
	key.set(clientKey.subarray(0, 16));
	return cat(str(room, 64, 1), str(name || 'vibeOS', 32, 1), key);
}

export function vlanPortBody(proto: number, port: number): Uint8Array {
	return cat(new Uint8Array([proto]), u16(port));
}

export function vlanAnnounceBody(serviceId: number, proto: number, port: number, name: string, txt: Uint8Array): Uint8Array {
	return cat(u16(serviceId), new Uint8Array([proto]), u16(port), str(name, 64, 1), u16(Math.min(txt.length, 1024)), txt.subarray(0, 1024));
}

export function vlanRenameBody(name: string): Uint8Array {
	return str(name, 32, 1);
}

export function vlanWithdrawBody(serviceId: number): Uint8Array {
	return u16(serviceId);
}

// 4 bytes in network byte order to the host-order number the guest stack uses
export function vipFrom(b: Uint8Array, off: number): number {
	return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

export type VlanEvent =
	| { op: 'assign'; vip: number; memberId: number; playerId: Uint8Array; membersMax: number }
	| { op: 'refused'; refusedOp: number; reason: number }
	| { op: 'peer'; joined: boolean; memberId: number; vip: number; playerId: Uint8Array; name: string }
	| { op: 'service'; added: boolean; memberId: number; serviceId: number; proto: number; port: number; name: string; txt: Uint8Array }
	| { op: 'accept'; streamId: number; proto: number; srcVip: number; srcPort: number; dstVip: number; dstPort: number }
	| { op: 'synced' }
	| { op: 'room'; flags: number; ownerMemberId: number }
	| { op: 'left'; reason: number };

// a VLAN packet from the server; null when it is short or an op the client does not take
export function parseVlan(pkt: Uint8Array): VlanEvent | null {
	if (pkt.length < 6 || pkt[0] !== EXT_VLAN) return null;
	const v = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
	const streamId = v.getUint32(1, true);
	const op = pkt[5];
	const b = 6;
	const need = (n: number): boolean => pkt.length >= b + n;
	const readStr = (off: number, lenBytes: 1 | 2): { s: string; end: number } | null => {
		if (pkt.length < off + lenBytes) return null;
		const len = lenBytes === 1 ? pkt[off] : v.getUint16(off, true);
		if (pkt.length < off + lenBytes + len) return null;
		return { s: dec.decode(pkt.subarray(off + lenBytes, off + lenBytes + len)), end: off + lenBytes + len };
	};
	switch (op) {
		case VLAN_ASSIGN:
			if (!need(18)) return null;
			return { op: 'assign', vip: vipFrom(pkt, b), memberId: v.getUint32(b + 4, true), playerId: pkt.slice(b + 8, b + 16), membersMax: v.getUint16(b + 16, true) };
		case VLAN_REFUSED:
			if (!need(2)) return null;
			return { op: 'refused', refusedOp: pkt[b], reason: pkt[b + 1] };
		case VLAN_PEER: {
			if (!need(17)) return null;
			const name = readStr(b + 17, 1);
			if (!name) return null;
			return { op: 'peer', joined: pkt[b] === 1, memberId: v.getUint32(b + 1, true), vip: vipFrom(pkt, b + 5), playerId: pkt.slice(b + 9, b + 17), name: name.s };
		}
		case VLAN_SERVICE: {
			if (!need(10)) return null;
			const name = readStr(b + 10, 1);
			if (!name || pkt.length < name.end + 2) return null;
			const txtLen = v.getUint16(name.end, true);
			if (pkt.length < name.end + 2 + txtLen) return null;
			return {
				op: 'service', added: pkt[b] === 1, memberId: v.getUint32(b + 1, true), serviceId: v.getUint16(b + 5, true),
				proto: pkt[b + 7], port: v.getUint16(b + 8, true), name: name.s, txt: pkt.slice(name.end + 2, name.end + 2 + txtLen),
			};
		}
		case VLAN_ACCEPT: {
			const hotAcc = hotWispDecodeVlanAccept(streamId, op, pkt.subarray(b));
			if (hotAcc) {
				return {
					op: 'accept',
					streamId: hotAcc.streamId,
					proto: hotAcc.proto,
					srcVip: hotAcc.srcVip,
					srcPort: hotAcc.srcPort,
					dstVip: hotAcc.dstVip,
					dstPort: hotAcc.dstPort,
				};
			}
			if (!need(13)) return null;
			return { op: 'accept', streamId, proto: pkt[b], srcVip: vipFrom(pkt, b + 1), srcPort: v.getUint16(b + 5, true), dstVip: vipFrom(pkt, b + 7), dstPort: v.getUint16(b + 11, true) };
		}
		case VLAN_SYNCED:
			return { op: 'synced' };
		case VLAN_ROOM:
			if (!need(5)) return null;
			return { op: 'room', flags: pkt[b], ownerMemberId: v.getUint32(b + 1, true) };
		case VLAN_LEFT:
			if (!need(1)) return null;
			return { op: 'left', reason: pkt[b] };
		default:
			return null;
	}
}

const CLIENT_KEY_STORAGE = 'vibeos.vlan.clientKey';

// the 16 byte vLAN identity, made once and kept in local storage so a host keeps its vIP and
// ownership across reconnects; where storage is missing (a worker, private mode) it is the
// anonymous all-zero key
export function loadVlanClientKey(): Uint8Array {
	const key = new Uint8Array(16);
	try {
		const store = (globalThis as { localStorage?: Storage }).localStorage;
		if (!store) return key;
		const hex = store.getItem(CLIENT_KEY_STORAGE);
		if (hex && /^[0-9a-f]{32}$/.test(hex)) {
			for (let i = 0; i < 16; i++) key[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
			return key;
		}
		crypto.getRandomValues(key);
		store.setItem(CLIENT_KEY_STORAGE, [...key].map((b) => b.toString(16).padStart(2, '0')).join(''));
	} catch {
		key.fill(0);
	}
	return key;
}
