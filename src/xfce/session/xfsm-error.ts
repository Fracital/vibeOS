// xfce4-session f6e8535b, xfsm-error.h and xfsm-error.c.
// Copyright (c) 2008 Brian Tarricone.
// GPL-2.0-only. The JS D-Bus peer uses names directly in error replies.
export const XfsmErrorCode = { BadState: 0, BadValue: 1, Unsupported: 2 } as const;
export type XfsmErrorCode = typeof XfsmErrorCode[keyof typeof XfsmErrorCode];

export const xfsmErrorNames: Record<XfsmErrorCode, string> = {
	[XfsmErrorCode.BadState]: 'org.xfce.SessionManager.Error.Failed',
	[XfsmErrorCode.BadValue]: 'org.xfce.SessionManager.Error.General',
	[XfsmErrorCode.Unsupported]: 'org.xfce.SessionManager.Error.Unsupported',
};

export class XfsmError extends Error {
	readonly code: XfsmErrorCode;
	constructor(code: XfsmErrorCode, message: string) {
		super(message);
		this.code = code;
		this.name = xfsmErrorNames[code];
	}
}

export function throwError(code: XfsmErrorCode, message: string): never {
	throw new XfsmError(code, message);
}
