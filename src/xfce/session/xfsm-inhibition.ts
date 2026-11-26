// xfce4-session f6e8535b, xfsm-inhibition.c and xfsm-inhibition.h.
// Copyright (C) 2021 Matias De lellis <mati86dl@gmail.com>.
// GPL-2.0-or-later. GObject notification and construct properties are
// represented by the shared JS GObject; no browser or OS inhibition.
import { GObject } from '../../vgtk/object.ts';

export const InhibitionFlag = { Logout: 1 << 0, Switch: 1 << 1, Suspend: 1 << 2, Idle: 1 << 3 } as const;
const MAX_INT32 = 0x7fffffff;
function randomCookie(): number {
	// g_random_int_range (1, G_MAXINT32) has an exclusive upper bound.
	let value: number;
	do { value = crypto.getRandomValues(new Uint32Array(1))[0] & MAX_INT32; }
	while (value === 0 || value === MAX_INT32);
	return value;
}

export class XfsmInhibition extends GObject {
	constructor(appId: string, toplevelXid: number, flags: number, reason: string, cookie = randomCookie()) {
		super({ 'app-id': appId, reason, flags: flags >>> 0, 'toplevel-xid': toplevelXid >>> 0, cookie });
	}
	setAppId(value: string): void { this.setProperty('app-id',value); }
	setReason(value: string): void { this.setProperty('reason',value); }
	setCookie(value: number): void { this.setProperty('cookie',value >>> 0); }
	setFlags(value: number): void { this.setProperty('flags',value >>> 0); }
	setToplevelXid(value: number): void { this.setProperty('toplevel-xid',value >>> 0); }
	getAppId(): string { return this.getProperty('app-id'); }
	getReason(): string { return this.getProperty('reason'); }
	getFlags(): number { return this.getProperty('flags'); }
	getToplevelXid(): number { return this.getProperty('toplevel-xid'); }
	getCookie(): number { return this.getProperty('cookie'); }
	// C exposes a pointer to cookie for the hash-table key. JS Map keys
	// are values, so this is the same cookie, without a native pointer.
	peekCookie(): number { return this.getCookie(); }
}
