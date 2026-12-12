// wininet.dll and urlmon.dll exports that no other handler takes: the per-process cookie jar,
// the URL cache, URL canonicalization, HttpSendRequestEx bodies, status callbacks, FTP over the
// Wisp relay, connection state, and the urlmon URL moniker, IUri, bind context and zone objects.
//
// Request, connect and session handles belong to Win32NetEngine in winNet.ts; this pack reads
// them through winInetHandle() and hears about every WinInet request through winInetObserver,
// which is how responses fill the cookie jar and the URL cache.

import { CoverageCall, ComClass, callComMethod, def, readGuid, writeGuid } from './apiCoverageCore';
import { isDomainLegalCookieDomain } from './coverageMiscOrdinals';
import { Win32NetEngine } from './winNet';
import { defaultWinNetStreamOpener, type WinNetStream } from './wispStream';

const WI = 'wininet.dll';
const UM = 'urlmon.dll';
const K32 = 'kernel32.dll';
const OLE = 'ole32.dll';

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_NO_MORE_FILES = 18;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_FILE_EXISTS = 80;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_NEGATIVE_SEEK = 131;
const ERROR_MORE_DATA = 234;
const ERROR_NO_MORE_ITEMS = 259;
const ERROR_CANCELLED = 1223;
const ERROR_INTERNET_EXTENDED_ERROR = 12003;
const ERROR_INTERNET_INVALID_URL = 12005;
const ERROR_INTERNET_UNRECOGNIZED_SCHEME = 12006;
const ERROR_INTERNET_LOGIN_FAILURE = 12015;
const ERROR_INTERNET_INVALID_OPERATION = 12016;
const ERROR_INTERNET_INCORRECT_HANDLE_TYPE = 12018;
const ERROR_INTERNET_INCORRECT_HANDLE_STATE = 12019;
const ERROR_INTERNET_CANNOT_CONNECT = 12029;
const ERROR_FTP_TRANSFER_IN_PROGRESS = 12110;

const S_OK = 0;
const S_FALSE = 1;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const E_OUTOFMEMORY = 0x8007_000e;
const E_INVALIDARG = 0x8007_0057;
const INET_E_RESOURCE_NOT_FOUND = 0x800c_0005;
const INET_E_DOWNLOAD_FAILURE = 0x800c_0008;
const INET_E_CANNOT_INSTANTIATE_OBJECT = 0x800c_0010;

const INTERNET_SERVICE_FTP = 1;
const INTERNET_FLAG_ASYNC = 0x1000_0000;
const INTERNET_INVALID_STATUS_CALLBACK = 0xffff_ffff;
const INTERNET_STATUS_SENDING_REQUEST = 30;
const INTERNET_STATUS_REQUEST_SENT = 31;
const INTERNET_STATUS_RECEIVING_RESPONSE = 40;
const INTERNET_STATUS_RESPONSE_RECEIVED = 41;
const INTERNET_STATUS_REQUEST_COMPLETE = 100;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

const latin1 = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
	return s;
};
const latin1Bytes = (s: string): Uint8Array => {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
	return b;
};

const engineOf = (c: CoverageCall): Win32NetEngine => (c.host as unknown as { net: Win32NetEngine }).net;

// ---------------------------------------------------------------------------
// per-process WinInet state, keyed by the network engine of the process

interface Cookie {
	name: string;
	value: string;
	domain: string;
	// a cookie without a Domain attribute only goes back to the host that set it
	hostOnly: boolean;
	path: string;
	secure: boolean;
	httpOnly: boolean;
	// 0 for a session cookie
	expires: number;
	created: number;
}

interface CacheEntry {
	url: string;
	localFile: string;
	type: number;
	// bytes an HTTP download left that are not on disk yet
	data: Uint8Array | null;
	size: number;
	headers: string;
	ext: string;
	useCount: number;
	hitRate: number;
	modified: number;
	expires: number;
	accessed: number;
	synced: number;
	locks: number;
	pendingDelete: boolean;
}

interface CacheDirs {
	content: string;
	cookies: string;
	history: string;
	subdirs: string[];
}

interface FtpFind {
	entries: FtpListEntry[];
	index: number;
}

interface FtpWrite {
	session: FtpSession;
	data: WinNetStream;
}

interface InetState {
	cookies: Cookie[];
	perSite: Map<string, number>;
	privacy: Map<string, { template: number; pref: string }>;
	cache: Map<string, CacheEntry>;
	dirs: CacheDirs | null;
	quotaKb: number;
	syncMode: number;
	headerData: Uint32Array;
	cacheEnums: Map<number, { list: CacheEntry[]; index: number }>;
	cacheStreams: Map<number, { entry: CacheEntry; data: Uint8Array }>;
	nextHandle: number;
	callbacks: Map<number, number>;
	sendEx: Map<number, { parts: Uint8Array[]; context: number }>;
	ftp: Map<number, FtpSession>;
	ftpFinds: Map<number, FtpFind>;
	ftpWrites: Map<number, FtpWrite>;
	// InternetGetLastResponseInfo, per thread: the error category and the server text
	lastResponse: Map<number, { error: number; text: string }>;
}

const states = new WeakMap<Win32NetEngine, InetState>();

function stateFor(engine: Win32NetEngine): InetState {
	let st = states.get(engine);
	if (!st) {
		st = {
			cookies: [],
			perSite: new Map(),
			privacy: new Map(),
			cache: new Map(),
			dirs: null,
			quotaKb: 0,
			syncMode: 4, // WININET_SYNC_MODE_AUTOMATIC
			headerData: new Uint32Array(32),
			cacheEnums: new Map(),
			cacheStreams: new Map(),
			nextHandle: 0x4500_0100,
			callbacks: new Map(),
			sendEx: new Map(),
			ftp: new Map(),
			ftpFinds: new Map(),
			ftpWrites: new Map(),
			lastResponse: new Map(),
		};
		states.set(engine, st);
	}
	return st;
}

const st = (c: CoverageCall): InetState => stateFor(engineOf(c));

const newHandle = (s: InetState): number => {
	const h = s.nextHandle;
	s.nextHandle = (s.nextHandle + 4) >>> 0;
	return h;
};

const currentTid = (c: CoverageCall): Promise<number> => c.callHle(K32, 'GetCurrentThreadId', []);

// ---------------------------------------------------------------------------
// the request observer: cookies go out with each request, Set-Cookie and the body come back

Win32NetEngine.winInetObserver = (engine, phase, handle) => {
	const s = stateFor(engine);
	const h = engine.winInetHandle(handle);
	if (phase === 'close') {
		s.callbacks.delete(handle);
		s.sendEx.delete(handle);
		s.ftpFinds.delete(handle);
		const w = s.ftpWrites.get(handle);
		if (w) {
			// closing the data connection ends the STOR; its 226 is read before the next command
			w.data.close();
			w.session.busy = false;
			w.session.unreadReplies++;
			s.ftpWrites.delete(handle);
		}
		const f = s.ftp.get(handle);
		if (f) {
			f.link?.send('QUIT');
			f.link?.stream.close();
			s.ftp.delete(handle);
		}
		return;
	}
	if (!h || h.kind !== 'request') return;
	const url = engine.winInetRequestUrl(handle);
	const now = Date.now();
	if (phase === 'send') {
		if (!h.requestHeaders.has('cookie')) {
			const jar = cookiesFor(s, url, now, true);
			if (jar.length > 0) h.requestHeaders.set('cookie', { name: 'Cookie', value: formatCookies(jar) });
		}
		return;
	}
	for (const [k, v] of Object.entries(h.responseHeaders)) {
		if (k.toLowerCase() !== 'set-cookie') continue;
		for (const one of v.split(/,(?=\s*[^;,=\s]+=)/)) setCookie(s, url, one.trim(), now, true);
	}
	if (h.method.toUpperCase() === 'GET' && h.responseStatus === 200) {
		const headLines = [`HTTP/1.1 ${h.responseStatus} ${h.responseStatusText}`];
		for (const [k, v] of Object.entries(h.responseHeaders)) headLines.push(`${k}: ${v}`);
		const lastMod = Date.parse(findHeader(h.responseHeaders, 'last-modified') ?? '');
		const exp = Date.parse(findHeader(h.responseHeaders, 'expires') ?? '');
		addCacheEntry(s, url, h.responseBody.slice(), `${headLines.join('\r\n')}\r\n\r\n`, {
			modified: Number.isNaN(lastMod) ? 0 : lastMod,
			expires: Number.isNaN(exp) ? 0 : exp,
		});
	}
};

function findHeader(headers: Record<string, string>, name: string): string | null {
	for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
	return null;
}

// ---------------------------------------------------------------------------
// cookie jar

function httpUrl(url: string): URL | null {
	try {
		const u = new URL(url);
		return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
	} catch {
		return null;
	}
}

function domainMatch(host: string, c: Cookie): boolean {
	if (c.hostOnly) return host === c.domain;
	return host === c.domain || host.endsWith(`.${c.domain}`);
}

function pathMatch(path: string, cookiePath: string): boolean {
	if (path === cookiePath) return true;
	if (!path.startsWith(cookiePath)) return false;
	return cookiePath.endsWith('/') || path[cookiePath.length] === '/';
}

function cookiesFor(s: InetState, url: string, now: number, withHttpOnly: boolean): Cookie[] {
	const u = httpUrl(url);
	if (!u) return [];
	const host = u.hostname.toLowerCase();
	const path = u.pathname || '/';
	s.cookies = s.cookies.filter((k) => k.expires === 0 || k.expires > now);
	return s.cookies
		.filter((k) => domainMatch(host, k) && pathMatch(path, k.path) && (!k.secure || u.protocol === 'https:') && (withHttpOnly || !k.httpOnly))
		.sort((a, b) => b.path.length - a.path.length || a.created - b.created);
}

const formatCookies = (list: Cookie[]): string =>
	list.map((k) => (k.name && k.value ? `${k.name}=${k.value}` : k.name || k.value)).join('; ');

// a Set-Cookie header value (or an InternetSetCookie string) into the jar
function setCookie(s: InetState, url: string, header: string, now: number, fromHttp: boolean): boolean {
	const u = httpUrl(url);
	if (!u) return false;
	const host = u.hostname.toLowerCase();
	// a site the user rejected (InternetSetPerSiteCookieDecision) gets no cookies from responses
	if (fromHttp && s.perSite.get(host) === 5) return false;
	const parts = header.split(';');
	const first = parts.shift() ?? '';
	const eq = first.indexOf('=');
	const name = eq >= 0 ? first.slice(0, eq).trim() : '';
	const value = eq >= 0 ? first.slice(eq + 1).trim() : first.trim();
	const dir = u.pathname.lastIndexOf('/');
	const ck: Cookie = {
		name,
		value,
		domain: host,
		hostOnly: true,
		path: dir > 0 ? u.pathname.slice(0, dir) : '/',
		secure: false,
		httpOnly: false,
		expires: 0,
		created: now,
	};
	let maxAge: number | null = null;
	for (const p of parts) {
		const i = p.indexOf('=');
		const k = (i >= 0 ? p.slice(0, i) : p).trim().toLowerCase();
		const v = i >= 0 ? p.slice(i + 1).trim() : '';
		if (k === 'expires') {
			const t = Date.parse(v.replace(/-/g, ' '));
			if (!Number.isNaN(t)) ck.expires = t;
		} else if (k === 'max-age' && /^-?\d+$/.test(v)) maxAge = Number(v);
		else if (k === 'path' && v.startsWith('/')) ck.path = v;
		else if (k === 'domain' && v) {
			const d = v.replace(/^\./, '').toLowerCase();
			if (!isDomainLegalCookieDomain(d, host)) return false;
			ck.domain = d;
			ck.hostOnly = false;
		} else if (k === 'secure') ck.secure = true;
		else if (k === 'httponly') ck.httpOnly = true;
	}
	if (maxAge !== null) ck.expires = maxAge <= 0 ? 1 : now + maxAge * 1000;
	const same = (k: Cookie): boolean => k.name === ck.name && k.domain === ck.domain && k.path === ck.path;
	const old = s.cookies.find(same);
	if (old) ck.created = old.created;
	s.cookies = s.cookies.filter((k) => !same(k));
	if (ck.expires === 0 || ck.expires > now) s.cookies.push(ck);
	return true;
}

// InternetGetCookie(Ex)A/W: the A form counts characters with the NUL; the W form reports that
// count in bytes, as the real one does
async function getCookie(c: CoverageCall, nameFilter: string | null, flags: number): Promise<void> {
	const [urlP, , dataP, sizeP] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (urlP === 0 || sizeP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const url = c.argStr(0);
	if (!httpUrl(url)) return c.ret(0);
	const withHttpOnly = (flags & 0x2000) !== 0; // INTERNET_COOKIE_HTTPONLY
	const list = cookiesFor(st(c), url, Date.now(), withHttpOnly).filter((k) => nameFilter === null || k.name === nameFilter);
	const text = formatCookies(list);
	const cch = text.length + 1;
	const scale = c.wide ? 2 : 1;
	if (text.length === 0) {
		c.mem.writeU32(sizeP, 0);
		return c.fail(ERROR_NO_MORE_ITEMS);
	}
	if (dataP !== 0) {
		const have = c.mem.readU32(sizeP);
		if (cch > have) {
			c.mem.writeU32(sizeP, cch * scale);
			return c.fail(ERROR_INSUFFICIENT_BUFFER);
		}
		c.putStr(dataP, text, cch);
	}
	c.mem.writeU32(sizeP, cch * scale);
	c.ret(1);
}

def(WI, ['InternetGetCookieA', 'InternetGetCookieW'], 4, (c) => getCookie(c, null, 0));
def(WI, ['InternetGetCookieExA', 'InternetGetCookieExW'], 6, (c) => {
	if (c.arg(5) !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	return getCookie(c, c.arg(1) !== 0 ? c.argStr(1) : null, c.arg(4));
});

// InternetSetCookie(url, name, data): "name=data", or data alone when the name is NULL, read
// like a Set-Cookie header (expires, path, domain, secure)
const setCookieApi = (c: CoverageCall): boolean | null => {
	if (c.arg(0) === 0 || c.arg(2) === 0) return null;
	const data = c.argStr(2);
	const text = c.arg(1) !== 0 ? `${c.argStr(1)}=${data}` : data;
	return setCookie(st(c), c.argStr(0), text, Date.now(), false);
};
def(WI, ['InternetSetCookieA', 'InternetSetCookieW'], 3, (c) => {
	const ok = setCookieApi(c);
	if (ok === null) return c.fail(ERROR_INVALID_PARAMETER);
	if (!ok) return c.fail(ERROR_INTERNET_UNRECOGNIZED_SCHEME);
	c.ret(1);
});
// returns COOKIE_STATE_ACCEPT (1), or COOKIE_STATE_UNKNOWN (0) on failure
def(WI, ['InternetSetCookieExA', 'InternetSetCookieExW'], 5, (c) => {
	const ok = setCookieApi(c);
	if (ok === null) return c.fail(ERROR_INVALID_PARAMETER);
	if (!ok) return c.fail(ERROR_INTERNET_UNRECOGNIZED_SCHEME);
	c.ret(1);
});

// per-site decisions: COOKIE_STATE_UNKNOWN (0) clears, ACCEPT (1) and REJECT (5) are stored;
// rejecting a site also drops its persistent cookies
def(WI, ['InternetSetPerSiteCookieDecisionA', 'InternetSetPerSiteCookieDecisionW'], 2, (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const host = c.argStr(0).toLowerCase();
	const d = c.arg(1);
	const s = st(c);
	if (d === 0) return c.ret(s.perSite.delete(host) ? 1 : 0);
	if (d !== 1 && d !== 5) return c.ret(0);
	s.perSite.set(host, d);
	if (d === 5) s.cookies = s.cookies.filter((k) => !(k.expires !== 0 && (k.domain === host || k.domain.endsWith(`.${host}`))));
	c.ret(1);
});
def(WI, ['InternetGetPerSiteCookieDecisionA', 'InternetGetPerSiteCookieDecisionW'], 2, (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const d = st(c).perSite.get(c.argStr(0).toLowerCase());
	if (d === undefined) return c.ret(0);
	c.mem.writeU32(c.arg(1), d);
	c.ret(1);
});
// (pszSiteName, pcSiteNameSize, pdwDecision, dwIndex): RegEnumKeyEx rules, the size counts the NUL
def(WI, ['InternetEnumPerSiteCookieDecisionA', 'InternetEnumPerSiteCookieDecisionW'], 4, (c) => {
	const [nameP, sizeP, decP, index] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (sizeP === 0 || nameP === 0 || decP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const sites = [...st(c).perSite.entries()];
	if (index >= sites.length) return c.fail(ERROR_NO_MORE_ITEMS);
	const [host, d] = sites[index];
	const have = c.mem.readU32(sizeP);
	if (have <= host.length) return c.fail(ERROR_MORE_DATA);
	c.putStr(nameP, host, have);
	c.mem.writeU32(sizeP, host.length + 1);
	c.mem.writeU32(decP, d);
	c.ret(1);
});
def(WI, 'InternetClearAllPerSiteCookieDecisions', 0, (c) => {
	st(c).perSite.clear();
	c.ret(1);
});

// PrivacySetZonePreferenceW(dwZone, dwType, dwTemplate, pszPreference) and the Get form: zones 0
// to 4 and the user range 1000 to 10000, first (0) or third (1) party; templates 0 to 5, CUSTOM
// 100, ADVANCED 101. The Internet zone starts on MEDIUM (3), the others hold no setting
const PRIVACY_TEMPLATE_CUSTOM = 100;
const PRIVACY_TEMPLATE_ADVANCED = 101;
const validZone = (z: number): boolean => z <= 4 || (z >= 1000 && z <= 10000);
def(WI, 'PrivacySetZonePreferenceW', 4, (c) => {
	const [zone, type, tmpl, prefP] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (!validZone(zone) || type > 1) return c.ret(ERROR_INVALID_PARAMETER);
	if (tmpl > 5 && tmpl !== PRIVACY_TEMPLATE_CUSTOM && tmpl !== PRIVACY_TEMPLATE_ADVANCED) return c.ret(ERROR_INVALID_PARAMETER);
	if (prefP !== 0 && tmpl !== PRIVACY_TEMPLATE_CUSTOM && tmpl !== PRIVACY_TEMPLATE_ADVANCED) return c.ret(ERROR_INVALID_PARAMETER);
	if (prefP === 0 && tmpl === PRIVACY_TEMPLATE_CUSTOM) return c.ret(ERROR_INVALID_PARAMETER);
	st(c).privacy.set(`${zone}:${type}`, { template: tmpl, pref: prefP !== 0 ? c.argStr(3, true) : '' });
	c.ret(0);
});
def(WI, 'PrivacyGetZonePreferenceW', 5, (c) => {
	const [zone, type, tmplP, bufP, lenP] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!validZone(zone) || type > 1) return c.ret(ERROR_INVALID_PARAMETER);
	if ((bufP === 0) !== (lenP === 0)) return c.ret(ERROR_INVALID_PARAMETER);
	const set = st(c).privacy.get(`${zone}:${type}`) ?? (zone === 3 ? { template: 3, pref: '' } : { template: PRIVACY_TEMPLATE_CUSTOM, pref: '' });
	let err = 0;
	if (bufP !== 0) {
		const have = c.mem.readU32(lenP);
		if (set.pref.length < have) c.putStr(bufP, set.pref, have, true);
		else err = ERROR_MORE_DATA;
		c.mem.writeU32(lenP, set.pref.length + 1);
	}
	if (tmplP !== 0) c.mem.writeU32(tmplP, set.template);
	c.ret(err);
});

// ---------------------------------------------------------------------------
// InternetCanonicalizeUrl: shlwapi UrlCanonicalize with ICU_NO_ENCODE flipped, so escaping of
// unsafe characters is on by default. ICU_DECODE 0x10000000 unescapes %XX first,
// ICU_NO_META 0x08000000 keeps . and .. segments, ICU_ENCODE_SPACES_ONLY 0x04000000,
// ICU_BROWSER_MODE 0x02000000 leaves the part after ? or # alone, ICU_ENCODE_PERCENT 0x1000

const ICU_NO_ENCODE = 0x2000_0000;
const ICU_DECODE = 0x1000_0000;
const ICU_NO_META = 0x0800_0000;
const ICU_ENCODE_SPACES_ONLY = 0x0400_0000;
const ICU_BROWSER_MODE = 0x0200_0000;
const ICU_ENCODE_PERCENT = 0x1000;

const HIER_SCHEMES = new Set(['http', 'https', 'ftp', 'file', 'gopher', 'telnet', 'wais', 'nntp']);

export function canonicalizeInternetUrl(input: string, flags: number): string {
	let s = input.trim();
	if (flags & ICU_DECODE) s = s.replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
	const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/s.exec(s);
	let head = '';
	let rest = s;
	if (m && m[1].length > 1) {
		const scheme = m[1].toLowerCase();
		head = `${scheme}:`;
		rest = m[2];
		if (HIER_SCHEMES.has(scheme)) {
			rest = rest.replace(/\\/g, '/');
			const hm = /^\/\/([^/?#]*)(.*)$/s.exec(rest);
			if (hm) {
				head += `//${hm[1]}`;
				rest = hm[2];
				if (rest === '' || rest[0] === '?' || rest[0] === '#') rest = `/${rest}`;
			}
			if ((flags & ICU_NO_META) === 0) {
				const q = rest.search(/[?#]/);
				const path = q >= 0 ? rest.slice(0, q) : rest;
				const out: string[] = [];
				const segs = path.split('/');
				segs.forEach((seg, i) => {
					if (seg === '.') {
						if (i === segs.length - 1) out.push('');
						return;
					}
					if (seg === '..') {
						if (out.length > 1) out.pop();
						if (i === segs.length - 1) out.push('');
						return;
					}
					out.push(seg);
				});
				rest = out.join('/') + (q >= 0 ? rest.slice(q) : '');
			}
		}
	}
	const encode = (flags & ICU_NO_ENCODE) === 0;
	if (!encode && (flags & ICU_ENCODE_SPACES_ONLY) === 0 && (flags & ICU_ENCODE_PERCENT) === 0) return head + rest;
	let stop = rest.length;
	if (flags & ICU_BROWSER_MODE) {
		const q = rest.search(/[?#]/);
		if (q >= 0) stop = q;
	}
	let out = '';
	for (let i = 0; i < rest.length; i++) {
		const ch = rest[i];
		const code = ch.charCodeAt(0);
		let esc = false;
		if (i < stop) {
			if (flags & ICU_ENCODE_SPACES_ONLY) esc = ch === ' ';
			else if (encode) esc = code <= 0x20 || code >= 0x7f || '"<>\\^`{|}'.includes(ch);
			if (ch === '%' && flags & ICU_ENCODE_PERCENT) esc = true;
		}
		out += esc ? `%${code.toString(16).toUpperCase().padStart(2, '0')}` : ch;
	}
	return head + out;
}

def(WI, ['InternetCanonicalizeUrlA', 'InternetCanonicalizeUrlW'], 4, (c) => {
	const [urlP, bufP, lenP, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (urlP === 0 || bufP === 0 || lenP === 0 || c.mem.readU32(lenP) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const text = canonicalizeInternetUrl(c.argStr(0), flags);
	const have = c.mem.readU32(lenP);
	if (have <= text.length) {
		c.mem.writeU32(lenP, text.length + 1);
		return c.fail(ERROR_INSUFFICIENT_BUFFER);
	}
	c.putStr(bufP, text, have);
	c.mem.writeU32(lenP, text.length);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// URL cache: entries live here, their files under Temporary Internet Files\Content.IE5 in four
// subdirectories with random eight-character names; persistent cookies show up as Cookie:
// entries with their text files in the Cookies folder

const NORMAL_CACHE_ENTRY = 0x1;
const STICKY_CACHE_ENTRY = 0x4;
const COOKIE_CACHE_ENTRY = 0x10_0000;
const URLHISTORY_CACHE_ENTRY = 0x20_0000;
const CACHE_INFO_SIZE = 80;

function addCacheEntry(
	s: InetState,
	url: string,
	data: Uint8Array | null,
	headers: string,
	opt: { modified?: number; expires?: number; type?: number; localFile?: string; ext?: string; size?: number }
): CacheEntry {
	const now = Date.now();
	const old = s.cache.get(url);
	const e: CacheEntry = {
		url,
		localFile: opt.localFile ?? old?.localFile ?? '',
		type: opt.type ?? NORMAL_CACHE_ENTRY,
		data,
		size: data ? data.length : (opt.size ?? 0),
		headers,
		ext: opt.ext ?? urlExtension(url),
		useCount: old?.useCount ?? 0,
		hitRate: old?.hitRate ?? 0,
		modified: opt.modified ?? 0,
		expires: opt.expires ?? 0,
		accessed: now,
		synced: now,
		locks: old?.locks ?? 0,
		pendingDelete: false,
	};
	s.cache.set(url, e);
	return e;
}

function urlExtension(url: string): string {
	const path = url.replace(/[?#].*$/s, '');
	const seg = path.slice(path.lastIndexOf('/') + 1);
	const dot = seg.lastIndexOf('.');
	return dot > 0 ? seg.slice(dot + 1) : '';
}

async function shFolder(c: CoverageCall, csidl: number): Promise<string> {
	const p = c.scratch(520);
	await c.callHle('shell32.dll', 'SHGetFolderPathW', [0, csidl, 0, 0, p]);
	const s = c.mem.readWString(p, 260);
	free(c, p);
	return s.replace(/\\$/, '');
}

const randomDirName = (): string => {
	const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
	let s = '';
	for (let i = 0; i < 8; i++) s += abc[Math.floor(Math.random() * abc.length)];
	return s;
};

async function cacheDirs(c: CoverageCall, s: InetState): Promise<CacheDirs> {
	if (s.dirs) return s.dirs;
	const local = await shFolder(c, 0x1c); // CSIDL_LOCAL_APPDATA
	const profile = await shFolder(c, 0x28); // CSIDL_PROFILE
	const xp = /\\Local Settings\\Application Data$/i.test(local);
	const roaming = xp ? '' : await shFolder(c, 0x1a); // CSIDL_APPDATA
	s.dirs = {
		content: xp ? `${profile}\\Local Settings\\Temporary Internet Files\\Content.IE5` : `${local}\\Microsoft\\Windows\\Temporary Internet Files\\Content.IE5`,
		cookies: xp ? `${profile}\\Cookies` : `${roaming}\\Microsoft\\Windows\\Cookies`,
		history: xp ? `${profile}\\Local Settings\\History\\History.IE5` : `${local}\\Microsoft\\Windows\\History\\History.IE5`,
		subdirs: [randomDirName(), randomDirName(), randomDirName(), randomDirName()],
	};
	return s.dirs;
}

async function writeVfs(c: CoverageCall, winPath: string, data: Uint8Array): Promise<void> {
	const posix = c.winToPosix(winPath);
	const dir = posix.slice(0, posix.lastIndexOf('/'));
	try {
		await c.host.kernel.fs.mkdir(dir, { recursive: true });
	} catch {
		// an existing directory
	}
	await c.host.kernel.fs.writeFileBytes(posix, data);
}

// a fresh "name[N].ext" in one of the content subdirectories
async function newCacheFileName(c: CoverageCall, s: InetState, url: string, ext: string): Promise<string> {
	const d = await cacheDirs(c, s);
	const path = url.replace(/[?#].*$/s, '');
	let base = path.slice(path.lastIndexOf('/') + 1) || 'default';
	const dot = base.lastIndexOf('.');
	if (dot > 0) {
		if (!ext) ext = base.slice(dot + 1);
		base = base.slice(0, dot);
	}
	base = base.replace(/[\\/:*?"<>|%]/g, '_').slice(0, 64) || 'default';
	const sub = d.subdirs[Math.floor(Math.random() * d.subdirs.length)];
	for (let n = 1; ; n++) {
		const file = `${d.content}\\${sub}\\${base}[${n}]${ext ? `.${ext}` : ''}`;
		const taken = [...s.cache.values()].some((e) => e.localFile.toLowerCase() === file.toLowerCase());
		if (!taken && !(await c.exists(file))) return file;
	}
}

const cookieUser = (c: CoverageCall): string => (c.host.env.get('USERNAME') ?? c.host.env.get('username') ?? 'user').toLowerCase();

// persistent cookies grouped by domain and path, as the Cookie: entries of the cookie container
function cookieEntries(c: CoverageCall, s: InetState, dirs: CacheDirs): CacheEntry[] {
	const now = Date.now();
	const groups = new Map<string, Cookie[]>();
	for (const k of s.cookies) {
		if (k.expires === 0 || k.expires <= now) continue;
		const key = `${k.domain}${k.path}`;
		groups.set(key, [...(groups.get(key) ?? []), k]);
	}
	const user = cookieUser(c);
	const out: CacheEntry[] = [];
	for (const [key, list] of groups) {
		const site = key.slice(0, key.indexOf('/')).replace(/^www\./, '');
		const text = list
			.map((k) => {
				const e = BigInt(k.expires) * 10000n + 116444736000000000n;
				const cr = BigInt(k.created) * 10000n + 116444736000000000n;
				const lo = (v: bigint): number => Number(v & 0xffff_ffffn);
				const hi = (v: bigint): number => Number(v >> 32n);
				return `${k.name}\n${k.value}\n${key}\n${k.secure ? 1 : 0}\n${lo(e)}\n${hi(e)}\n${lo(cr)}\n${hi(cr)}\n*\n`;
			})
			.join('');
		out.push({
			url: `Cookie:${user}@${key}`,
			localFile: `${dirs.cookies}\\${user}@${site}[1].txt`,
			type: COOKIE_CACHE_ENTRY,
			data: latin1Bytes(text),
			size: text.length,
			headers: '',
			ext: 'txt',
			useCount: 0,
			hitRate: 0,
			modified: Math.max(...list.map((k) => k.created)),
			expires: Math.max(...list.map((k) => k.expires)),
			accessed: now,
			synced: now,
			locks: 0,
			pendingDelete: false,
		});
	}
	return out;
}

// names and writes the files of entries that so far only exist in memory
async function flushCache(c: CoverageCall, s: InetState): Promise<void> {
	for (const e of s.cache.values()) {
		if (e.data === null) continue;
		if (!e.localFile) e.localFile = await newCacheFileName(c, s, e.url, e.ext);
		try {
			await writeVfs(c, e.localFile, e.data);
			e.data = null;
		} catch {
			// a read-only volume keeps the bytes in memory for streams
		}
	}
}

async function entryBytes(c: CoverageCall, e: CacheEntry): Promise<Uint8Array> {
	if (e.data) return e.data;
	if (!e.localFile) return new Uint8Array(0);
	try {
		return await c.host.kernel.fs.readFileBytes(c.winToPosix(e.localFile));
	} catch {
		return new Uint8Array(0);
	}
}

function cacheInfoSize(e: CacheEntry, wide: boolean): number {
	const cw = wide ? 2 : 1;
	let n = CACHE_INFO_SIZE + (e.url.length + 1) * cw;
	if (e.localFile) n += (e.localFile.length + 1) * cw;
	if (e.headers) n += (e.headers.length + 1) * cw;
	if (e.ext) n += (e.ext.length + 1) * cw;
	return (n + 3) & ~3;
}

// INTERNET_CACHE_ENTRY_INFO (80 bytes) followed by its strings; false with the needed size in
// *lpcb when the buffer is too small
function writeCacheInfo(c: CoverageCall, e: CacheEntry, buf: number, sizeP: number, wide: boolean): boolean {
	const need = cacheInfoSize(e, wide);
	const have = sizeP !== 0 ? c.mem.readU32(sizeP) : 0;
	if (sizeP !== 0) c.mem.writeU32(sizeP, need);
	if (buf === 0 || have < need) {
		c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
		return false;
	}
	c.mem.zero(buf, CACHE_INFO_SIZE);
	let p = buf + CACHE_INFO_SIZE;
	const put = (text: string): number => {
		const at = p;
		c.putStr(at, text, text.length + 1, wide);
		p += (text.length + 1) * (wide ? 2 : 1);
		return at;
	};
	c.mem.writeU32(buf, CACHE_INFO_SIZE);
	c.mem.writeU32(buf + 4, put(e.url));
	if (e.localFile) c.mem.writeU32(buf + 8, put(e.localFile));
	c.mem.writeU32(buf + 12, e.type);
	c.mem.writeU32(buf + 16, e.useCount);
	c.mem.writeU32(buf + 20, e.hitRate);
	c.mem.writeU32(buf + 24, e.size >>> 0);
	c.mem.writeU32(buf + 28, Math.floor(e.size / 0x1_0000_0000));
	if (e.modified) c.writeFileTime(buf + 32, e.modified);
	if (e.expires) c.writeFileTime(buf + 40, e.expires);
	c.writeFileTime(buf + 48, e.accessed);
	c.writeFileTime(buf + 56, e.synced);
	if (e.headers) {
		c.mem.writeU32(buf + 64, put(e.headers));
		c.mem.writeU32(buf + 68, e.headers.length);
	}
	if (e.ext) c.mem.writeU32(buf + 72, put(e.ext));
	return true;
}

const liveEntry = (s: InetState, url: string): CacheEntry | undefined => {
	const e = s.cache.get(url);
	return e && !e.pendingDelete ? e : undefined;
};

// the search pattern picks the container: "cookie:", "visited:", or the content container
async function cacheList(c: CoverageCall, s: InetState, pattern: string, filter: number): Promise<CacheEntry[]> {
	await flushCache(c, s);
	const p = pattern.toLowerCase();
	let list: CacheEntry[];
	if (p.startsWith('cookie:')) list = cookieEntries(c, s, await cacheDirs(c, s));
	else if (p.startsWith('visited:')) list = [];
	else list = [...s.cache.values()].filter((e) => !e.pendingDelete);
	return list.filter((e) => filter === 0xffff_ffff || filter === 0 || (e.type & filter) !== 0 || ((filter & NORMAL_CACHE_ENTRY) !== 0 && (e.type & (COOKIE_CACHE_ENTRY | URLHISTORY_CACHE_ENTRY)) === 0));
}

async function findFirst(c: CoverageCall, pattern: string, filter: number, buf: number, sizeP: number): Promise<void> {
	if (sizeP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const list = await cacheList(c, s, pattern, filter);
	if (list.length === 0) return c.fail(ERROR_NO_MORE_ITEMS);
	if (!writeCacheInfo(c, list[0], buf, sizeP, c.wide)) return c.ret(0);
	const h = newHandle(s);
	s.cacheEnums.set(h, { list, index: 1 });
	c.ret(h);
}

function findNext(c: CoverageCall, buf: number, sizeP: number): void {
	const en = st(c).cacheEnums.get(c.arg(0));
	if (!en) return c.fail(ERROR_INVALID_HANDLE);
	if (sizeP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (en.index >= en.list.length) return c.fail(ERROR_NO_MORE_ITEMS);
	if (!writeCacheInfo(c, en.list[en.index], buf, sizeP, c.wide)) return c.ret(0);
	en.index++;
	c.ret(1);
}

def(WI, ['FindFirstUrlCacheEntryA', 'FindFirstUrlCacheEntryW'], 3, (c) =>
	findFirst(c, c.arg(0) !== 0 ? c.argStr(0) : '', 0xffff_ffff, c.arg(1), c.arg(2))
);
// (pattern, dwFlags, dwFilter, GroupId (64-bit), info, lpcb, lpGroupAttributes, lpcbGroupAttributes, lpReserved)
def(WI, ['FindFirstUrlCacheEntryExA', 'FindFirstUrlCacheEntryExW'], 10, (c) =>
	findFirst(c, c.arg(0) !== 0 ? c.argStr(0) : '', c.arg(2), c.arg(5), c.arg(6))
);
def(WI, ['FindNextUrlCacheEntryA', 'FindNextUrlCacheEntryW'], 3, (c) => findNext(c, c.arg(1), c.arg(2)));
def(WI, ['FindNextUrlCacheEntryExA', 'FindNextUrlCacheEntryExW'], 6, (c) => findNext(c, c.arg(1), c.arg(2)));
def(WI, 'FindCloseUrlCache', 1, (c) => {
	if (!st(c).cacheEnums.delete(c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	c.ret(1);
});

def(WI, ['GetUrlCacheEntryInfoA', 'GetUrlCacheEntryInfoW'], 3, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	await flushCache(c, s);
	const e = liveEntry(s, c.argStr(0));
	if (!e) return c.fail(ERROR_FILE_NOT_FOUND);
	if (c.arg(2) === 0) return c.ret(1);
	c.ret(writeCacheInfo(c, e, c.arg(1), c.arg(2), c.wide) ? 1 : 0);
});

async function dropEntry(c: CoverageCall, s: InetState, e: CacheEntry): Promise<void> {
	s.cache.delete(e.url);
	if (!e.localFile) return;
	try {
		await c.host.kernel.fs.rm(c.winToPosix(e.localFile));
	} catch {
		// the file was already gone
	}
}

// a locked entry is marked and goes away with its last unlock
def(WI, ['DeleteUrlCacheEntryA', 'DeleteUrlCacheEntryW', 'DeleteUrlCacheEntry'], 1, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const url = c.argStr(0);
	const ck = /^cookie:[^@]*@([^/]+)(\/.*)$/i.exec(url);
	if (ck) {
		const before = s.cookies.length;
		const dom = ck[1].toLowerCase();
		s.cookies = s.cookies.filter((k) => !(k.expires !== 0 && k.domain === dom && k.path === ck[2]));
		if (s.cookies.length === before) return c.fail(ERROR_FILE_NOT_FOUND);
		return c.ret(1);
	}
	const e = liveEntry(s, url);
	if (!e) return c.fail(ERROR_FILE_NOT_FOUND);
	if (e.locks > 0) e.pendingDelete = true;
	else await dropEntry(c, s, e);
	c.ret(1);
});

async function unlockEntry(c: CoverageCall, s: InetState, e: CacheEntry): Promise<void> {
	if (e.locks > 0) e.locks--;
	if (e.locks === 0 && e.pendingDelete) await dropEntry(c, s, e);
}

// (url, info, lpcb, dwReserved): the file is on disk and the entry stays locked until unlocked
def(WI, ['RetrieveUrlCacheEntryFileA', 'RetrieveUrlCacheEntryFileW'], 4, async (c) => {
	if (c.arg(0) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	await flushCache(c, s);
	const e = liveEntry(s, c.argStr(0));
	if (!e) return c.fail(ERROR_FILE_NOT_FOUND);
	if (c.arg(1) === 0 || c.mem.readU32(c.arg(2)) < cacheInfoSize(e, c.wide)) return c.ret(writeCacheInfo(c, e, c.arg(1), c.arg(2), c.wide) ? 1 : 0);
	e.locks++;
	e.useCount++;
	e.hitRate++;
	e.accessed = Date.now();
	writeCacheInfo(c, e, c.arg(1), c.arg(2), c.wide);
	c.ret(1);
});
def(WI, ['UnlockUrlCacheEntryFileA', 'UnlockUrlCacheEntryFileW', 'UnlockUrlCacheEntryFile'], 2, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const e = s.cache.get(c.argStr(0));
	if (!e || e.locks === 0) return c.fail(ERROR_FILE_NOT_FOUND);
	await unlockEntry(c, s, e);
	c.ret(1);
});

// (url, info, lpcb, fRandomRead, dwReserved) -> a stream handle for ReadUrlCacheEntryStream
def(WI, ['RetrieveUrlCacheEntryStreamA', 'RetrieveUrlCacheEntryStreamW'], 5, async (c) => {
	if (c.arg(0) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	await flushCache(c, s);
	const e = liveEntry(s, c.argStr(0));
	if (!e) return c.fail(ERROR_FILE_NOT_FOUND);
	if (c.arg(1) === 0 || c.mem.readU32(c.arg(2)) < cacheInfoSize(e, c.wide)) return c.ret(writeCacheInfo(c, e, c.arg(1), c.arg(2), c.wide) ? 1 : 0);
	e.locks++;
	e.useCount++;
	e.hitRate++;
	e.accessed = Date.now();
	writeCacheInfo(c, e, c.arg(1), c.arg(2), c.wide);
	const h = newHandle(s);
	s.cacheStreams.set(h, { entry: e, data: await entryBytes(c, e) });
	c.ret(h);
});
// (hStream, dwLocation, lpBuffer, lpdwLen, reserved): random access from dwLocation
def(WI, 'ReadUrlCacheEntryStream', 5, (c) => {
	const so = st(c).cacheStreams.get(c.arg(0));
	if (!so) return c.fail(ERROR_INVALID_HANDLE);
	const [at, buf, lenP] = [c.arg(1), c.arg(2), c.arg(3)];
	if (lenP === 0 || buf === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const n = Math.max(0, Math.min(c.mem.readU32(lenP), so.data.length - at));
	if (n > 0) c.mem.writeBytes(buf, so.data.subarray(at, at + n));
	c.mem.writeU32(lenP, n);
	c.ret(1);
});
def(WI, 'UnlockUrlCacheEntryStream', 2, async (c) => {
	const s = st(c);
	const so = s.cacheStreams.get(c.arg(0));
	if (!so) return c.fail(ERROR_INVALID_HANDLE);
	s.cacheStreams.delete(c.arg(0));
	await unlockEntry(c, s, so.entry);
	c.ret(1);
});

// CreateUrlCacheEntry(url, dwExpectedFileSize, lpszFileExtension, lpszFileName[MAX_PATH], reserved)
def(WI, ['CreateUrlCacheEntryA', 'CreateUrlCacheEntryW'], 5, async (c) => {
	if (c.arg(0) === 0 || c.arg(3) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const ext = c.arg(2) !== 0 ? c.argStr(2).replace(/^\./, '') : '';
	const file = await newCacheFileName(c, s, c.argStr(0), ext);
	try {
		await writeVfs(c, file, new Uint8Array(0));
	} catch {
		return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	}
	c.putStr(c.arg(3), file, 260);
	c.ret(1);
});
// CommitUrlCacheEntry(url, localFile, ExpireTime, LastModifiedTime, CacheEntryType, lpHeaderInfo,
// cchHeaderInfo, lpszFileExtension, lpszOriginalUrl); the FILETIMEs are passed by value
def(WI, ['CommitUrlCacheEntryA', 'CommitUrlCacheEntryW'], 11, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const url = c.argStr(0);
	let local = '';
	let size = 0;
	if (c.arg(1) !== 0) {
		local = c.fullPath(c.argStr(1));
		try {
			size = (await c.host.kernel.fs.stat(c.winToPosix(local))).size;
		} catch {
			return c.fail(ERROR_FILE_NOT_FOUND);
		}
	}
	const ft = (i: number): number => {
		const v = (BigInt(c.arg(i + 1)) << 32n) | BigInt(c.arg(i));
		return v === 0n ? 0 : Number((v - 116444736000000000n) / 10000n);
	};
	const hdr = c.arg(7) !== 0 ? c.str(c.arg(7), c.wide, c.arg(8) > 0 ? c.arg(8) : 4096) : '';
	const old = s.cache.get(url);
	if (old && old.locks > 0) return c.fail(ERROR_SHARING_VIOLATION);
	addCacheEntry(s, url, null, hdr, {
		expires: ft(2),
		modified: ft(4),
		type: c.arg(6) || NORMAL_CACHE_ENTRY,
		localFile: local,
		ext: c.arg(9) !== 0 ? c.argStr(9).replace(/^\./, '') : urlExtension(url),
		size,
	});
	c.ret(1);
});

// FreeUrlCacheSpace(lpszCachePath, dwSize (percent of the cache to free, 100 = all), dwFilter):
// unlocked, non-sticky entries go oldest first
def(WI, ['FreeUrlCacheSpaceA', 'FreeUrlCacheSpaceW'], 3, async (c) => {
	const pct = c.arg(1);
	if (pct > 100) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const list = [...s.cache.values()].filter((e) => e.locks === 0 && (e.type & STICKY_CACHE_ENTRY) === 0).sort((a, b) => a.accessed - b.accessed);
	const total = [...s.cache.values()].reduce((n, e) => n + e.size, 0);
	let goal = Math.ceil((total * pct) / 100);
	for (const e of list) {
		if (goal <= 0 && pct < 100) break;
		goal -= e.size;
		await dropEntry(c, s, e);
	}
	c.ret(1);
});

// INTERNET_CACHE_CONFIG_INFO (300 bytes): dwStructSize, dwContainer, dwQuota (KB), dwReserved4,
// fPerUser, dwSyncMode, dwNumCachePaths, CachePath[260], dwCacheSize, dwNormalUsage, dwExemptUsage
const CACHE_CONFIG_SYNC_MODE_FC = 0x80;
const CACHE_CONFIG_DISK_CACHE_PATHS_FC = 0x40;
const CACHE_CONFIG_CONTENT_PATHS_FC = 0x100;
const CACHE_CONFIG_COOKIES_PATHS_FC = 0x200;
const CACHE_CONFIG_HISTORY_PATHS_FC = 0x400;
const CACHE_CONFIG_QUOTA_FC = 0x800;
const CACHE_CONFIG_CONTENT_USAGE_FC = 0x2000;

async function cacheQuotaKb(c: CoverageCall, s: InetState): Promise<number> {
	if (s.quotaKb !== 0) return s.quotaKb;
	// the default content cache is 1/32 of the system drive
	const root = c.allocStr('C:\\', false);
	const q = c.scratch(24);
	const ok = await c.callHle(K32, 'GetDiskFreeSpaceExA', [root, q, q + 8, q + 16]);
	const total = ok ? Number(c.mem.readU64(q + 8)) : 0;
	free(c, root, q);
	s.quotaKb = total > 0 ? Math.max(1024, Math.floor(total / 32 / 1024)) : 256 * 1024;
	return s.quotaKb;
}

def(WI, ['GetUrlCacheConfigInfoA', 'GetUrlCacheConfigInfoW'], 3, async (c) => {
	const [info, , fc] = [c.arg(0), c.arg(1), c.arg(2)];
	if (info === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const dirs = await cacheDirs(c, s);
	const ie5 = c.mem.readU32(info) === (c.wide ? 300 + 260 + 4 : 300);
	if (fc & CACHE_CONFIG_SYNC_MODE_FC) c.mem.writeU32(info + 20, s.syncMode);
	let container = c.mem.readU32(info + 4);
	if (fc & CACHE_CONFIG_CONTENT_PATHS_FC) container = 0;
	else if (fc & CACHE_CONFIG_HISTORY_PATHS_FC) container = 2;
	else if (fc & CACHE_CONFIG_COOKIES_PATHS_FC) container = 1;
	c.mem.writeU32(info + 4, container);
	c.mem.writeU32(info + 16, 1); // fPerUser
	const quota = container === 0 ? await cacheQuotaKb(c, s) : 8192;
	const used = Math.ceil([...s.cache.values()].reduce((n, e) => n + e.size, 0) / 1024);
	if (container <= 2) {
		const path = [dirs.content, dirs.cookies, dirs.history][container];
		c.putStr(info + 28, `${path}\\`, 260);
		const after = info + 28 + 260 * (c.wide ? 2 : 1);
		c.mem.writeU32(after, quota);
		c.mem.writeU32(info + 8, quota);
		c.mem.writeU32(info + 24, 1);
		if (ie5 && fc & CACHE_CONFIG_CONTENT_USAGE_FC) c.mem.writeU32(after + 4, container === 0 ? used : 0);
		if (ie5) c.mem.writeU32(after + 8, 0);
	} else if (fc & CACHE_CONFIG_QUOTA_FC) c.mem.writeU32(info + 8, quota);
	c.ret(1);
});
def(WI, ['SetUrlCacheConfigInfoA', 'SetUrlCacheConfigInfoW'], 2, (c) => {
	const [info, fc] = [c.arg(0), c.arg(1)];
	if (info === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (fc & CACHE_CONFIG_DISK_CACHE_PATHS_FC) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	if (fc & CACHE_CONFIG_SYNC_MODE_FC) s.syncMode = c.mem.readU32(info + 20);
	if (fc & CACHE_CONFIG_QUOTA_FC && c.mem.readU32(info + 4) === 0 && c.mem.readU32(info + 8) !== 0) s.quotaKb = c.mem.readU32(info + 8);
	c.ret(1);
});

// IncrementUrlCacheHeaderData(nIdx, lpdwData): the 32 header DWORDs of the content container
def(WI, 'IncrementUrlCacheHeaderData', 2, (c) => {
	const [i, out] = [c.arg(0), c.arg(1)];
	if (i > 31 || out === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	s.headerData[i] = (s.headerData[i] + 1) >>> 0;
	c.mem.writeU32(out, s.headerData[i]);
	c.ret(1);
});

// UpdateUrlCacheContentPath(szNewPath): new entries go under the new content path
def(WI, 'UpdateUrlCacheContentPath', 1, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const d = await cacheDirs(c, s);
	d.content = `${c.fullPath(c.argStr(0, false)).replace(/\\$/, '')}\\Content.IE5`;
	c.ret(1);
});

// DeleteWpadCacheForNetworks(WPAD_CACHE_DELETE): no WPAD script was ever downloaded, so the
// per-network cache is already empty
def(WI, 'DeleteWpadCacheForNetworks', 1, (c) => c.ret(1));

// ---------------------------------------------------------------------------
// status callbacks: set per handle, looked up through the request, connect and session

def(WI, ['InternetSetStatusCallback', 'InternetSetStatusCallbackA', 'InternetSetStatusCallbackW'], 2, (c) => {
	const h = c.arg(0);
	if (h === 0) return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE, INTERNET_INVALID_STATUS_CALLBACK);
	if (!engineOf(c).winInetHandle(h)) return c.fail(ERROR_INVALID_HANDLE, INTERNET_INVALID_STATUS_CALLBACK);
	const s = st(c);
	const prev = s.callbacks.get(h) ?? 0;
	if (c.arg(1) === 0) s.callbacks.delete(h);
	else s.callbacks.set(h, c.arg(1));
	c.ret(prev);
});

function callbackFor(c: CoverageCall, handle: number): { cb: number; async: boolean } {
	const e = engineOf(c);
	const s = st(c);
	let h = e.winInetHandle(handle);
	let cb = 0;
	let async = false;
	while (h) {
		if (cb === 0) cb = s.callbacks.get(h.handle) ?? 0;
		if (h.kind === 'session') {
			async = (h.flags & INTERNET_FLAG_ASYNC) !== 0;
			break;
		}
		h = e.winInetHandle(h.kind === 'request' ? (h.connectHandle || h.sessionHandle) : h.sessionHandle);
	}
	return { cb, async };
}

// a callback only runs for a non-zero context value
async function notify(c: CoverageCall, handle: number, context: number, status: number, info: number, infoLen: number): Promise<void> {
	if (context === 0) return;
	const { cb } = callbackFor(c, handle);
	if (cb === 0) return;
	await c.callGuest(cb, [handle, context, status, info, infoLen]);
}

async function notifyDword(c: CoverageCall, handle: number, context: number, status: number, value: number): Promise<void> {
	const p = c.scratch(8);
	c.mem.writeU32(p, value);
	await notify(c, handle, context, status, p, 4);
	free(c, p);
}

// ---------------------------------------------------------------------------
// HttpSendRequestEx / InternetWriteFile / HttpEndRequest: the body is collected and sent through
// the same HttpSendRequest path once HttpEndRequest arrives

const requestOf = (c: CoverageCall, h: number) => {
	const r = engineOf(c).winInetHandle(h);
	return r?.kind === 'request' ? r : undefined;
};

// INTERNET_BUFFERS: dwStructSize, Next, lpcszHeader, dwHeadersLength, dwHeadersTotal, lpvBuffer,
// dwBufferLength, dwBufferTotal, dwOffsetLow, dwOffsetHigh (40 bytes, chained through Next)
def(WI, ['HttpSendRequestExA', 'HttpSendRequestExW'], 5, async (c) => {
	const [h, bufsIn, , , ctx] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const engine = engineOf(c);
	const any = engine.winInetHandle(h);
	if (!any) return c.fail(ERROR_INVALID_HANDLE);
	if (any.kind !== 'request') return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE);
	const parts: Uint8Array[] = [];
	let headerText = '';
	for (let b = bufsIn, n = 0; b !== 0 && n < 64; b = c.mem.readU32(b + 4), n++) {
		if (c.mem.readU32(b) !== 40) return c.fail(ERROR_INVALID_PARAMETER);
		const hp = c.mem.readU32(b + 8);
		if (hp !== 0) {
			const hl = c.mem.readU32(b + 12);
			headerText += c.str(hp, c.wide, hl === 0xffff_ffff || hl === 0 ? 8192 : hl);
		}
		const dp = c.mem.readU32(b + 20);
		const dl = c.mem.readU32(b + 24);
		if (dp !== 0 && dl > 0) parts.push(c.mem.readBytes(dp, dl).slice());
	}
	if (headerText) {
		const p = c.allocStr(headerText, false);
		await c.callHle(WI, 'HttpAddRequestHeadersA', [h, p, headerText.length, 0x2000_0000]); // HTTP_ADDREQ_FLAG_ADD
		free(c, p);
	}
	st(c).sendEx.set(h, { parts, context: ctx });
	await notify(c, h, ctx, INTERNET_STATUS_SENDING_REQUEST, 0, 0);
	await notifyDword(c, h, ctx, INTERNET_STATUS_REQUEST_SENT, parts.reduce((n, p) => n + p.length, 0));
	c.ret(1);
});

def(WI, 'InternetWriteFile', 4, (c) => {
	const [h, buf, len, outP] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const any = engineOf(c).winInetHandle(h);
	if (!any) return c.fail(ERROR_INVALID_HANDLE);
	if (outP === 0 || (buf === 0 && len > 0)) return c.fail(ERROR_INVALID_PARAMETER);
	const s = st(c);
	const w = s.ftpWrites.get(h);
	if (w) {
		if (len > 0) w.data.send(c.mem.readBytes(buf, len).slice());
		c.mem.writeU32(outP, len);
		return c.ret(1);
	}
	if (any.kind !== 'request') return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE);
	const pending = s.sendEx.get(h);
	if (!pending) return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_STATE);
	if (len > 0) pending.parts.push(c.mem.readBytes(buf, len).slice());
	c.mem.writeU32(outP, len);
	c.ret(1);
});

def(WI, ['HttpEndRequestA', 'HttpEndRequestW'], 4, async (c) => {
	const h = c.arg(0);
	const ctx = c.arg(3);
	const req = requestOf(c, h);
	if (!engineOf(c).winInetHandle(h)) return c.fail(ERROR_INVALID_HANDLE);
	if (!req) return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE);
	const s = st(c);
	const pending = s.sendEx.get(h);
	if (!pending) return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_STATE);
	s.sendEx.delete(h);
	req.requestBodyParts.push(...pending.parts);
	await notify(c, h, ctx, INTERNET_STATUS_RECEIVING_RESPONSE, 0, 0);
	const ok = await c.callHle(WI, 'HttpSendRequestA', [h, 0, 0, 0, 0]);
	const err = c.mem.getLastError();
	if (ok) await notifyDword(c, h, ctx, INTERNET_STATUS_RESPONSE_RECEIVED, req.responseBody.length);
	if (callbackFor(c, h).async) {
		// INTERNET_ASYNC_RESULT { dwResult, dwError }
		const r = c.scratch(8);
		c.mem.writeU32(r, ok);
		c.mem.writeU32(r + 4, ok ? 0 : err);
		await notify(c, h, ctx, INTERNET_STATUS_REQUEST_COMPLETE, r, 8);
		free(c, r);
	}
	c.mem.setLastError(ok ? 0 : err);
	c.ret(ok ? 1 : 0);
});

// InternetReadFileEx(hFile, lpBuffersOut, dwFlags, dwContext): one InternetReadFile into the
// INTERNET_BUFFERS buffer, its length updated to the bytes read
def(WI, ['InternetReadFileExA', 'InternetReadFileExW'], 4, async (c) => {
	const [h, bufs] = [c.arg(0), c.arg(1)];
	if (bufs === 0 || c.mem.readU32(bufs) !== 40) return c.fail(ERROR_INVALID_PARAMETER);
	const got = c.scratch(4);
	const ok = await c.callHle(WI, 'InternetReadFile', [h, c.mem.readU32(bufs + 20), c.mem.readU32(bufs + 24), got]);
	if (ok) c.mem.writeU32(bufs + 24, c.mem.readU32(got));
	free(c, got);
	c.ret(ok ? 1 : 0);
});

// InternetSetFilePointer(hFile, lDistanceToMove, pReserved, dwMoveMethod, dwContext): the whole
// response body is held, so every HTTP request handle with a response can seek
def(WI, 'InternetSetFilePointer', 5, (c) => {
	const [h, dist, , method] = [c.arg(0), c.argI(1), c.arg(2), c.arg(3)];
	const any = engineOf(c).winInetHandle(h);
	if (!any) return c.fail(ERROR_INVALID_HANDLE, 0xffff_ffff);
	if (any.kind !== 'request') return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE, 0xffff_ffff);
	if (!any.received) return c.fail(ERROR_INTERNET_INVALID_OPERATION, 0xffff_ffff);
	const len = any.responseBody.length;
	let pos: number;
	if (method === 0) pos = dist >>> 0;
	else if (method === 1) {
		if (dist < 0 && -dist > any.readOffset) return c.fail(ERROR_NEGATIVE_SEEK, 0xffff_ffff);
		pos = any.readOffset + dist;
	} else if (method === 2) {
		if (dist < 0 && -dist > len) return c.fail(ERROR_NEGATIVE_SEEK, 0xffff_ffff);
		pos = len + dist;
	} else return c.fail(ERROR_INVALID_PARAMETER, 0xffff_ffff);
	any.readOffset = pos;
	c.ret(pos);
});

// InternetGetLastResponseInfo(lpdwError, lpszBuffer, lpdwBufferLength): the last server text of
// this thread (FTP replies); TRUE with a zero length when there is none
def(WI, ['InternetGetLastResponseInfoA', 'InternetGetLastResponseInfoW'], 3, async (c) => {
	const [errP, buf, lenP] = [c.arg(0), c.arg(1), c.arg(2)];
	if (errP === 0 || lenP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const last = st(c).lastResponse.get(await currentTid(c));
	const have = buf === 0 ? 0 : c.mem.readU32(lenP);
	if (buf !== 0 && have > 0) c.putStr(buf, '', 1);
	c.mem.writeU32(errP, last?.error ?? 0);
	if (!last || last.text.length === 0) {
		c.mem.writeU32(lenP, 0);
		return c.ret(1);
	}
	const need = last.text.length + 1;
	if (have < need) {
		if (have > 0) c.putStr(buf, last.text, have);
		c.mem.writeU32(lenP, need);
		return c.fail(ERROR_INSUFFICIENT_BUFFER);
	}
	c.putStr(buf, last.text, have);
	c.mem.writeU32(lenP, last.text.length);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// connection state: the machine is on a LAN behind the relay, nothing is dialed

def(WI, ['InternetGetConnectedStateEx', 'InternetGetConnectedStateExA', 'InternetGetConnectedStateExW'], 4, async (c) => {
	const [flagsP, nameP, nameLen] = [c.arg(0), c.arg(1), c.arg(2)];
	const ok = await c.callHle(WI, 'InternetGetConnectedState', [flagsP, 0]);
	if (nameP !== 0 && nameLen > 0) c.putStr(nameP, 'LAN Connection', nameLen);
	c.ret(ok);
});
// InternetAutodial(dwFlags, hwndParent) and InternetGoOnline(lpszURL, hwndParent, dwFlags):
// with the LAN up there is nothing to dial and nothing to bring online
def(WI, 'InternetAutodial', 2, (c) => c.ret(1));
def(WI, ['InternetGoOnline', 'InternetGoOnlineA', 'InternetGoOnlineW'], 3, (c) => c.ret(1));
// InternetInitializeAutoProxyDll(dwReserved): the proxy is direct, so there is no script to load
def(WI, 'InternetInitializeAutoProxyDll', 1, (c) => c.ret(1));

const streamOpener = (c: CoverageCall) => engineOf(c).getTransport().openStream ?? defaultWinNetStreamOpener();

// InternetCheckConnection(lpszUrl, dwFlags, dwReserved): a TCP connection to the URL's host and
// port through the relay (an HTTP HEAD where no raw streams exist)
def(WI, ['InternetCheckConnectionA', 'InternetCheckConnectionW'], 3, async (c) => {
	if (c.arg(0) === 0) return c.fail(2250); // ERROR_NOT_CONNECTED: no server was contacted yet
	let u: URL;
	try {
		u = new URL(c.argStr(0));
	} catch {
		return c.fail(ERROR_INTERNET_INVALID_URL);
	}
	const defPort: Record<string, number> = { 'http:': 80, 'https:': 443, 'ftp:': 21, 'gopher:': 70 };
	const port = u.port ? Number(u.port) : defPort[u.protocol];
	if (!port || !u.hostname) return c.fail(ERROR_INTERNET_UNRECOGNIZED_SCHEME);
	const open = streamOpener(c);
	if (open) {
		const sock = open(u.hostname, port, 'tcp');
		await sock.waitEstablished(10_000);
		const ok = sock.established && !sock.closed;
		sock.close();
		return ok ? c.ret(1) : c.fail(ERROR_INTERNET_CANNOT_CONNECT);
	}
	if (u.protocol !== 'http:' && u.protocol !== 'https:') return c.fail(ERROR_INTERNET_CANNOT_CONNECT);
	try {
		await engineOf(c).getTransport().fetch(u.href, { method: 'HEAD' });
		c.ret(1);
	} catch {
		c.fail(ERROR_INTERNET_CANNOT_CONNECT);
	}
});

// InternetErrorDlg(hWnd, hRequest, dwError, dwFlags, lppvData): with
// FLAGS_ERROR_UI_FILTER_FOR_ERRORS (1) a request that did not end in 401 or 407 needs nothing.
// The certificate and password dialogs live in wininet.dll's resources, which this HLE does not
// load, so a case that needs one ends as if the user cancelled it
def(WI, 'InternetErrorDlg', 5, (c) => {
	const [hwnd, h, err, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const NO_UI = 0x8;
	if (hwnd === 0 && (flags & NO_UI) === 0) return c.ret(ERROR_INVALID_HANDLE);
	const req = requestOf(c, h);
	if (err === 0 || err === 12014) {
		// ERROR_INTERNET_INCORRECT_PASSWORD
		if (err === 0 && (flags & 1) === 0) return c.ret(0);
		const status = req?.responseStatus ?? 0;
		if (status !== 401 && status !== 407) return c.ret(0);
		return c.ret(ERROR_CANCELLED);
	}
	if (err >= 12037 && err <= 12045) return c.ret(ERROR_CANCELLED); // certificate errors
	c.ret(ERROR_CANCELLED);
});

// ---------------------------------------------------------------------------
// FTP on INTERNET_SERVICE_FTP connect handles, over a relay TCP stream. The session logs in on
// the first FTP call; every server reply becomes the thread's last response text, and a 4xx or
// 5xx reply fails the call with ERROR_INTERNET_EXTENDED_ERROR

const FTP_TIMEOUT = 30_000;

class FtpLink {
	private pending = '';
	readonly stream: WinNetStream;
	constructor(stream: WinNetStream) {
		this.stream = stream;
	}
	send(line: string): void {
		this.stream.send(latin1Bytes(`${line}\r\n`));
	}
	private async line(): Promise<string | null> {
		const deadline = Date.now() + FTP_TIMEOUT;
		for (;;) {
			const i = this.pending.indexOf('\n');
			if (i >= 0) {
				const l = this.pending.slice(0, i).replace(/\r$/, '');
				this.pending = this.pending.slice(i + 1);
				return l;
			}
			const chunk = this.stream.read(65536);
			if (chunk) {
				this.pending += latin1(chunk);
				continue;
			}
			const left = deadline - Date.now();
			if (this.stream.closed || left <= 0) return null;
			await this.stream.waitReadable(left);
		}
	}
	// a reply, multi-line ("123-" ... "123 ") included; code 0 when the connection dropped
	async reply(): Promise<{ code: number; text: string }> {
		const lines: string[] = [];
		let code = 0;
		for (;;) {
			const l = await this.line();
			if (l === null) return { code: 0, text: lines.join('\r\n') };
			lines.push(l);
			const m = /^(\d{3})([ -]?)/.exec(l);
			if (code === 0) {
				if (!m) continue;
				code = Number(m[1]);
				if (m[2] !== '-') break;
			} else if (m && Number(m[1]) === code && m[2] !== '-') break;
		}
		return { code, text: `${lines.join('\r\n')}\r\n` };
	}
}

interface FtpSession {
	link: FtpLink | null;
	host: string;
	port: number;
	busy: boolean;
	// replies (226 after a STOR closed by InternetCloseHandle) to read before the next command
	unreadReplies: number;
}

interface FtpListEntry {
	name: string;
	dir: boolean;
	size: number;
	mtime: number;
}

async function setResponse(c: CoverageCall, text: string): Promise<void> {
	st(c).lastResponse.set(await currentTid(c), { error: 0, text });
}

async function readData(stream: WinNetStream): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	const deadline = Date.now() + FTP_TIMEOUT * 4;
	for (;;) {
		const b = stream.read(1 << 20);
		if (b) {
			parts.push(b.slice());
			continue;
		}
		if (stream.closed || Date.now() > deadline) break;
		await stream.waitReadable(FTP_TIMEOUT);
	}
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

// the FTP session of a connect handle, logged in; null with the error already set
async function ftpSession(c: CoverageCall, hConnect: number): Promise<FtpSession | null> {
	const h = engineOf(c).winInetHandle(hConnect);
	if (!h) {
		c.mem.setLastError(ERROR_INVALID_HANDLE);
		return null;
	}
	if (h.kind !== 'connect' || h.service !== INTERNET_SERVICE_FTP) {
		c.mem.setLastError(ERROR_INTERNET_INCORRECT_HANDLE_TYPE);
		return null;
	}
	const s = st(c);
	let f = s.ftp.get(hConnect);
	if (!f) {
		f = { link: null, host: h.host, port: h.port || 21, busy: false, unreadReplies: 0 };
		s.ftp.set(hConnect, f);
	}
	if (f.busy) {
		c.mem.setLastError(ERROR_FTP_TRANSFER_IN_PROGRESS);
		return null;
	}
	if (f.link && !f.link.stream.closed) {
		for (; f.unreadReplies > 0; f.unreadReplies--) await setResponse(c, (await f.link.reply()).text);
		return f;
	}
	const open = streamOpener(c);
	if (!open) {
		c.mem.setLastError(ERROR_INTERNET_CANNOT_CONNECT);
		return null;
	}
	const sock = open(f.host, f.port, 'tcp');
	await sock.waitEstablished(FTP_TIMEOUT);
	if (sock.closed) {
		c.mem.setLastError(ERROR_INTERNET_CANNOT_CONNECT);
		return null;
	}
	const link = new FtpLink(sock);
	const hello = await link.reply();
	await setResponse(c, hello.text);
	if (hello.code !== 220) {
		sock.close();
		c.mem.setLastError(hello.code === 0 ? ERROR_INTERNET_CANNOT_CONNECT : ERROR_INTERNET_EXTENDED_ERROR);
		return null;
	}
	link.send(`USER ${h.username || 'anonymous'}`);
	let r = await link.reply();
	if (r.code === 331) {
		link.send(`PASS ${h.password || (h.username ? '' : 'IEUser@')}`);
		r = await link.reply();
	}
	await setResponse(c, r.text);
	if (r.code !== 230 && r.code !== 202) {
		sock.close();
		c.mem.setLastError(ERROR_INTERNET_LOGIN_FAILURE);
		return null;
	}
	f.link = link;
	f.unreadReplies = 0;
	return f;
}

// one command and its reply; false with ERROR_INTERNET_EXTENDED_ERROR on a 4xx or 5xx
async function ftpCmd(c: CoverageCall, f: FtpSession, line: string, okCodes: number[]): Promise<{ code: number; text: string } | null> {
	f.link!.send(line);
	const r = await f.link!.reply();
	await setResponse(c, r.text);
	if (r.code === 0) {
		c.mem.setLastError(ERROR_INTERNET_CANNOT_CONNECT);
		return null;
	}
	if (!okCodes.includes(r.code) && (r.code >= 400 || okCodes.length > 0)) {
		c.mem.setLastError(ERROR_INTERNET_EXTENDED_ERROR);
		return null;
	}
	return r;
}

// PASV, connected to the control host (servers behind NAT report an address nobody can reach)
async function ftpData(c: CoverageCall, f: FtpSession, binary: boolean): Promise<WinNetStream | null> {
	if (!(await ftpCmd(c, f, binary ? 'TYPE I' : 'TYPE A', [200]))) return null;
	const r = await ftpCmd(c, f, 'PASV', [227]);
	if (!r) return null;
	const m = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(r.text);
	if (!m) {
		c.mem.setLastError(ERROR_INTERNET_EXTENDED_ERROR);
		return null;
	}
	const data = streamOpener(c)!(f.host, Number(m[5]) * 256 + Number(m[6]), 'tcp');
	await data.waitEstablished(FTP_TIMEOUT);
	if (data.closed && data.available === 0 && !data.established) {
		c.mem.setLastError(ERROR_INTERNET_CANNOT_CONNECT);
		return null;
	}
	return data;
}

// a whole transfer: PASV, the command, its data, and the closing reply
async function ftpTransfer(c: CoverageCall, f: FtpSession, line: string, binary: boolean): Promise<Uint8Array | null> {
	const data = await ftpData(c, f, binary);
	if (!data) return null;
	const start = await ftpCmd(c, f, line, [125, 150]);
	if (!start) {
		data.close();
		return null;
	}
	const bytes = await readData(data);
	const end = await f.link!.reply();
	await setResponse(c, end.text);
	if (end.code >= 400 || end.code === 0) {
		c.mem.setLastError(ERROR_INTERNET_EXTENDED_ERROR);
		return null;
	}
	return bytes;
}

async function ftpStore(c: CoverageCall, f: FtpSession, remote: string, bytes: Uint8Array, binary: boolean): Promise<boolean> {
	const data = await ftpData(c, f, binary);
	if (!data) return false;
	if (!(await ftpCmd(c, f, `STOR ${remote}`, [125, 150]))) {
		data.close();
		return false;
	}
	for (let o = 0; o < bytes.length; o += 1 << 16) {
		data.send(bytes.subarray(o, o + (1 << 16)));
		if (data.bufferedAmount > 1 << 20) await data.waitWritable(FTP_TIMEOUT);
	}
	data.close();
	const end = await f.link!.reply();
	await setResponse(c, end.text);
	if (end.code >= 400 || end.code === 0) {
		c.mem.setLastError(ERROR_INTERNET_EXTENDED_ERROR);
		return false;
	}
	return true;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// LIST output in the Unix ("drwxr-xr-x 2 u g 4096 Jan 01 12:00 name") or DOS
// ("01-01-20 12:00PM <DIR> name") form
export function parseFtpList(text: string, now = Date.now()): FtpListEntry[] {
	const out: FtpListEntry[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trimEnd();
		let m = /^([dl-])[rwxsStT-]{9}\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}:\d{2}|\d{4})\s+(.+)$/.exec(line);
		if (m) {
			const mon = MONTHS.indexOf(m[3].toLowerCase());
			let year = new Date(now).getUTCFullYear();
			let hh = 0;
			let mm = 0;
			if (m[5].includes(':')) [hh, mm] = m[5].split(':').map(Number);
			else year = Number(m[5]);
			let t = Date.UTC(year, Math.max(0, mon), Number(m[4]), hh, mm);
			if (m[5].includes(':') && t > now + 86_400_000) t = Date.UTC(year - 1, Math.max(0, mon), Number(m[4]), hh, mm);
			let name = m[6];
			if (m[1] === 'l') name = name.replace(/ -> .*$/, '');
			if (name !== '.' && name !== '..') out.push({ name, dir: m[1] === 'd', size: Number(m[2]), mtime: t });
			continue;
		}
		m = /^(\d{2})-(\d{2})-(\d{2,4})\s+(\d{1,2}):(\d{2})(AM|PM)?\s+(<DIR>|\d+)\s+(.+)$/i.exec(line);
		if (m) {
			let year = Number(m[3]);
			if (year < 100) year += year < 70 ? 2000 : 1900;
			let hh = Number(m[4]) % 12;
			if ((m[6] ?? '').toUpperCase() === 'PM') hh += 12;
			if (!m[6]) hh = Number(m[4]);
			const dir = m[7].toUpperCase() === '<DIR>';
			out.push({ name: m[8], dir, size: dir ? 0 : Number(m[7]), mtime: Date.UTC(year, Number(m[1]) - 1, Number(m[2]), hh, Number(m[5])) });
		}
	}
	return out;
}

// WIN32_FIND_DATA A (320 bytes) or W (592 bytes)
function writeFindData(c: CoverageCall, p: number, e: FtpListEntry, wide: boolean): void {
	if (p === 0) return;
	c.mem.zero(p, wide ? 592 : 320);
	c.mem.writeU32(p, e.dir ? 0x10 : 0x80); // FILE_ATTRIBUTE_DIRECTORY or NORMAL
	c.writeFileTime(p + 4, e.mtime);
	c.writeFileTime(p + 12, e.mtime);
	c.writeFileTime(p + 20, e.mtime);
	c.mem.writeU32(p + 28, Math.floor(e.size / 0x1_0000_0000));
	c.mem.writeU32(p + 32, e.size >>> 0);
	c.putStr(p + 44, e.name, 260, wide);
}

// a WinInet handle under the connect handle, so InternetReadFile, InternetCloseHandle and the
// handle validation of winNet.ts all work on FTP files and searches
async function childHandle(c: CoverageCall, hConnect: number, name: string, body: Uint8Array | null): Promise<number> {
	const p = c.allocStr(name || '/', false);
	const h = await c.callHle(WI, 'HttpOpenRequestA', [hConnect, 0, p, 0, 0, 0, 0, 0]);
	free(c, p);
	const r = requestOf(c, h);
	if (r && body) {
		r.sent = true;
		r.received = true;
		r.responseStatus = 200;
		r.responseStatusText = 'OK';
		r.responseBody = body;
		r.readOffset = 0;
	}
	return h;
}

const binaryFlag = (flags: number): boolean => (flags & 3) !== 1; // FTP_TRANSFER_TYPE_ASCII 1

def(WI, ['FtpSetCurrentDirectoryA', 'FtpSetCurrentDirectoryW'], 2, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	c.ret((await ftpCmd(c, f, `CWD ${c.argStr(1)}`, [200, 250])) ? 1 : 0);
});
def(WI, ['FtpCreateDirectoryA', 'FtpCreateDirectoryW'], 2, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	c.ret((await ftpCmd(c, f, `MKD ${c.argStr(1)}`, [250, 257])) ? 1 : 0);
});
def(WI, ['FtpRemoveDirectoryA', 'FtpRemoveDirectoryW'], 2, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	c.ret((await ftpCmd(c, f, `RMD ${c.argStr(1)}`, [250])) ? 1 : 0);
});
def(WI, ['FtpDeleteFileA', 'FtpDeleteFileW'], 2, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	c.ret((await ftpCmd(c, f, `DELE ${c.argStr(1)}`, [200, 250])) ? 1 : 0);
});
def(WI, ['FtpRenameFileA', 'FtpRenameFileW'], 3, async (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	if (!(await ftpCmd(c, f, `RNFR ${c.argStr(1)}`, [350]))) return c.ret(0);
	c.ret((await ftpCmd(c, f, `RNTO ${c.argStr(2)}`, [250])) ? 1 : 0);
});
// FtpGetCurrentDirectory(hConnect, lpszCurrentDirectory, lpdwCurrentDirectory): the size counts
// characters with the NUL
def(WI, ['FtpGetCurrentDirectoryA', 'FtpGetCurrentDirectoryW'], 3, async (c) => {
	const [buf, lenP] = [c.arg(1), c.arg(2)];
	if (buf === 0 || lenP === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	const r = await ftpCmd(c, f, 'PWD', [257]);
	if (!r) return c.ret(0);
	const m = /"((?:[^"]|"")*)"/.exec(r.text);
	const dir = m ? m[1].replace(/""/g, '"') : '/';
	const have = c.mem.readU32(lenP);
	if (have <= dir.length) {
		c.mem.writeU32(lenP, dir.length + 1);
		return c.fail(ERROR_INSUFFICIENT_BUFFER);
	}
	c.putStr(buf, dir, have);
	c.mem.writeU32(lenP, dir.length);
	c.ret(1);
});
// FtpPutFile(hConnect, lpszLocalFile, lpszNewRemoteFile, dwFlags, dwContext)
def(WI, ['FtpPutFileA', 'FtpPutFileW'], 5, async (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	let bytes: Uint8Array;
	try {
		bytes = await c.host.kernel.fs.readFileBytes(c.winToPosix(c.fullPath(c.argStr(1))));
	} catch {
		return c.fail(ERROR_FILE_NOT_FOUND);
	}
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	c.ret((await ftpStore(c, f, c.argStr(2), bytes, binaryFlag(c.arg(3)))) ? 1 : 0);
});
// FtpGetFile(hConnect, lpszRemoteFile, lpszNewFile, fFailIfExists, dwFlagsAndAttributes, dwFlags, dwContext)
def(WI, ['FtpGetFileA', 'FtpGetFileW'], 7, async (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const local = c.fullPath(c.argStr(2));
	if (c.arg(3) !== 0 && (await c.exists(local))) return c.fail(ERROR_FILE_EXISTS);
	const f = await ftpSession(c, c.arg(0));
	if (!f) return c.ret(0);
	const bytes = await ftpTransfer(c, f, `RETR ${c.argStr(1)}`, binaryFlag(c.arg(5)));
	if (!bytes) return c.ret(0);
	await writeVfs(c, local, bytes);
	c.ret(1);
});
// FtpOpenFile(hConnect, lpszFileName, dwAccess, dwFlags, dwContext): GENERIC_READ downloads the
// file for InternetReadFile; GENERIC_WRITE opens a STOR that InternetWriteFile feeds and
// InternetCloseHandle ends
def(WI, ['FtpOpenFileA', 'FtpOpenFileW'], 5, async (c) => {
	const [hc, nameP, access, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const read = (access & 0x8000_0000) !== 0;
	const write = (access & 0x4000_0000) !== 0;
	if (nameP === 0 || read === write) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, hc);
	if (!f) return c.ret(0);
	const name = c.argStr(1);
	if (read) {
		const bytes = await ftpTransfer(c, f, `RETR ${name}`, binaryFlag(flags));
		if (!bytes) return c.ret(0);
		return c.ret(await childHandle(c, hc, name, bytes));
	}
	const data = await ftpData(c, f, binaryFlag(flags));
	if (!data) return c.ret(0);
	if (!(await ftpCmd(c, f, `STOR ${name}`, [125, 150]))) {
		data.close();
		return c.ret(0);
	}
	const h = await childHandle(c, hc, name, null);
	f.busy = true;
	st(c).ftpWrites.set(h, { session: f, data });
	c.ret(h);
});
// FtpGetFileSize(hFile, lpdwFileSizeHigh) on a file FtpOpenFile opened for reading
def(WI, 'FtpGetFileSize', 2, (c) => {
	const r = requestOf(c, c.arg(0));
	if (!r) return c.fail(ERROR_INVALID_HANDLE, 0xffff_ffff);
	if (!r.received) return c.fail(ERROR_INTERNET_INCORRECT_HANDLE_TYPE, 0xffff_ffff);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	c.ret(r.responseBody.length);
});
// FtpFindFirstFile(hConnect, lpszSearchFile, lpFindFileData, dwFlags, dwContext)
def(WI, ['FtpFindFirstFileA', 'FtpFindFirstFileW'], 5, async (c) => {
	const [hc, patP, data] = [c.arg(0), c.arg(1), c.arg(2)];
	const f = await ftpSession(c, hc);
	if (!f) return c.ret(0);
	const pat = patP !== 0 ? c.argStr(1) : '';
	const listing = await ftpTransfer(c, f, pat ? `LIST ${pat}` : 'LIST', false);
	if (!listing) return c.ret(0);
	const entries = parseFtpList(latin1(listing));
	if (entries.length === 0) return c.fail(ERROR_NO_MORE_FILES);
	writeFindData(c, data, entries[0], c.wide);
	const h = await childHandle(c, hc, pat, null);
	st(c).ftpFinds.set(h, { entries, index: 1 });
	c.ret(h);
});
def(WI, ['InternetFindNextFileA', 'InternetFindNextFileW'], 2, (c) => {
	const fnd = st(c).ftpFinds.get(c.arg(0));
	if (!fnd) return c.fail(engineOf(c).winInetHandle(c.arg(0)) ? ERROR_INTERNET_INCORRECT_HANDLE_TYPE : ERROR_INVALID_HANDLE);
	if (fnd.index >= fnd.entries.length) return c.fail(ERROR_NO_MORE_FILES);
	writeFindData(c, c.arg(1), fnd.entries[fnd.index++], c.wide);
	c.ret(1);
});
// FtpCommand(hConnect, fExpectResponse, dwFlags, lpszCommand, dwContext, phFtpCommand): with
// fExpectResponse the command runs over a data connection and its output is read through the
// returned handle
def(WI, ['FtpCommandA', 'FtpCommandW'], 6, async (c) => {
	const [hc, expect, flags, cmdP, , phOut] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	if (cmdP === 0 || (expect !== 0 && phOut === 0)) return c.fail(ERROR_INVALID_PARAMETER);
	const f = await ftpSession(c, hc);
	if (!f) return c.ret(0);
	const cmd = c.argStr(3);
	if (expect === 0) {
		if (phOut !== 0) c.mem.writeU32(phOut, 0);
		return c.ret((await ftpCmd(c, f, cmd, [])) ? 1 : 0);
	}
	const bytes = await ftpTransfer(c, f, cmd, binaryFlag(flags));
	if (!bytes) return c.ret(0);
	c.mem.writeU32(phOut, await childHandle(c, hc, cmd, bytes));
	c.ret(1);
});

// ---------------------------------------------------------------------------
// urlmon: URI parsing shared by IUri, the URL moniker and the security URL

const URL_SCHEMES: Record<string, number> = {
	ftp: 1, http: 2, gopher: 3, mailto: 4, news: 5, nntp: 6, telnet: 7, wais: 8, file: 9, mk: 10, https: 11, shell: 12,
	snews: 13, local: 14, javascript: 15, vbscript: 16, about: 17, res: 18, 'ms-shell-rooted': 19, 'ms-shell-idlist': 20,
	'ms-its': 21, 'ms-shell-device': 22, '*': 23, 'search-ms': 24, search: 25, knownfolder: 26,
};
const DEFAULT_PORTS: Record<string, number> = { http: 80, https: 443, ftp: 21, gopher: 70, telnet: 23, nntp: 119, news: 119, snews: 563 };

export interface ParsedUri {
	raw: string;
	scheme: string;
	authority: boolean;
	user: string;
	password: string;
	hasUser: boolean;
	hasPassword: boolean;
	host: string;
	port: number | null;
	path: string;
	query: string;
	fragment: string;
}

const Uri_CREATE_ALLOW_RELATIVE = 0x1;
const Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME = 0x4;

function removeDots(path: string): string {
	const out: string[] = [];
	const segs = path.split('/');
	segs.forEach((seg, i) => {
		if (seg === '.' || seg === '..') {
			if (seg === '..' && out.length > 1) out.pop();
			if (i === segs.length - 1) out.push('');
			return;
		}
		out.push(seg);
	});
	return out.join('/');
}

const encodeForbidden = (s: string): string =>
	s.replace(/[\x00-\x20\x7f-￿"<>\\^`{|}]/g, (ch) => {
		const b = new TextEncoder().encode(ch);
		return [...b].map((x) => `%${x.toString(16).toUpperCase().padStart(2, '0')}`).join('');
	});

export function parseUri(input: string, flags = 0): ParsedUri | null {
	const raw = input;
	let s = input.trim();
	if (s === '') return null;
	if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\')) {
		if ((flags & Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME) === 0) return null;
		s = s.startsWith('\\\\') ? `file:${s.replace(/\\/g, '/')}` : `file:///${s.replace(/\\/g, '/')}`;
	}
	const u: ParsedUri = { raw, scheme: '', authority: false, user: '', password: '', hasUser: false, hasPassword: false, host: '', port: null, path: '', query: '', fragment: '' };
	const sm = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
	if (sm) {
		u.scheme = sm[1].toLowerCase();
		s = s.slice(sm[0].length);
	} else if ((flags & Uri_CREATE_ALLOW_RELATIVE) === 0) return null;
	if (u.scheme === 'http' || u.scheme === 'https' || u.scheme === 'ftp' || u.scheme === 'file') s = s.replace(/\\/g, '/');
	const hash = s.indexOf('#');
	if (hash >= 0) {
		u.fragment = s.slice(hash);
		s = s.slice(0, hash);
	}
	const q = s.indexOf('?');
	if (q >= 0 && u.scheme !== 'javascript' && u.scheme !== 'vbscript') {
		u.query = s.slice(q);
		s = s.slice(0, q);
	}
	if (s.startsWith('//')) {
		u.authority = true;
		s = s.slice(2);
		const slash = s.indexOf('/');
		let auth = slash >= 0 ? s.slice(0, slash) : s;
		s = slash >= 0 ? s.slice(slash) : '';
		const at = auth.lastIndexOf('@');
		if (at >= 0) {
			const ui = auth.slice(0, at);
			auth = auth.slice(at + 1);
			const colon = ui.indexOf(':');
			u.hasUser = true;
			u.user = colon >= 0 ? ui.slice(0, colon) : ui;
			if (colon >= 0) {
				u.hasPassword = true;
				u.password = ui.slice(colon + 1);
			}
		}
		const pm = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(auth);
		if (!pm) return null;
		u.host = pm[1];
		if (pm[2]) {
			const port = Number(pm[2]);
			if (port > 65535) return null;
			u.port = port;
		}
		if (u.scheme !== '' && u.scheme !== 'file' && u.host === '' && DEFAULT_PORTS[u.scheme] !== undefined) return null;
		if (!u.host.startsWith('[')) u.host = u.host.toLowerCase();
		if (s === '' && (DEFAULT_PORTS[u.scheme] !== undefined || u.scheme === 'file')) s = '/';
	}
	u.path = u.scheme === 'javascript' || u.scheme === 'vbscript' || u.scheme === 'mailto' ? s : encodeForbidden(u.authority || s.startsWith('/') ? removeDots(s) : s);
	u.query = encodeForbidden(u.query);
	u.fragment = u.fragment ? `#${encodeForbidden(u.fragment.slice(1))}` : '';
	if (u.port !== null && DEFAULT_PORTS[u.scheme] === u.port) u.port = null;
	return u;
}

function uriAuthority(u: ParsedUri, withUser: boolean): string {
	if (!u.authority) return '';
	const ui = withUser && u.hasUser ? `${u.user}${u.hasPassword ? `:${u.password}` : ''}@` : '';
	return `${ui}${u.host}${u.port !== null ? `:${u.port}` : ''}`;
}

export function uriToString(u: ParsedUri, withUser = true): string {
	return `${u.scheme ? `${u.scheme}:` : ''}${u.authority ? `//${uriAuthority(u, withUser)}` : ''}${u.path}${u.query}${u.fragment}`;
}

// RFC 3986 section 5.2 reference resolution
export function resolveUri(base: ParsedUri, rel: ParsedUri): ParsedUri {
	if (rel.scheme) return rel;
	const t: ParsedUri = { ...base, raw: rel.raw, fragment: rel.fragment };
	if (rel.authority) return { ...rel, scheme: base.scheme, raw: rel.raw };
	if (rel.path === '') {
		t.query = rel.query || base.query;
		return t;
	}
	if (rel.path.startsWith('/')) t.path = removeDots(rel.path);
	else {
		const dir = base.authority && base.path === '' ? '/' : base.path.slice(0, base.path.lastIndexOf('/') + 1);
		t.path = removeDots(dir + rel.path);
	}
	t.query = rel.query;
	return t;
}

function hostType(u: ParsedUri): number {
	if (!u.authority || u.host === '') return 0; // Uri_HOST_UNKNOWN
	if (u.host.startsWith('[')) return 3; // Uri_HOST_IPV6
	if (/^\d+\.\d+\.\d+\.\d+$/.test(u.host)) return 2; // Uri_HOST_IPV4
	if (/[^\x00-\x7f]/.test(u.host)) return 4; // Uri_HOST_IDN
	return 1; // Uri_HOST_DNS
}

function uriDomain(u: ParsedUri): string {
	if (hostType(u) !== 1) return '';
	const labels = u.host.split('.');
	if (labels.length < 2) return '';
	const n = labels.length >= 3 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3 ? 3 : 2;
	return labels.slice(-n).join('.');
}

const uriZone = (u: ParsedUri): number => (u.scheme === 'file' ? 0 : 3); // URLZONE_LOCAL_MACHINE : URLZONE_INTERNET

// Uri_PROPERTY 0-14 as strings, null when the URI does not have it
function uriProperty(u: ParsedUri, prop: number): string | null {
	const lastSeg = u.path.slice(u.path.lastIndexOf('/') + 1);
	const dot = lastSeg.lastIndexOf('.');
	switch (prop) {
		case 0: return u.scheme ? uriToString(u) : null; // ABSOLUTE_URI
		case 1: return u.authority ? uriAuthority(u, true) : null; // AUTHORITY
		case 2: return uriToString(u, false); // DISPLAY_URI
		case 3: return uriDomain(u) || null; // DOMAIN
		case 4: return dot >= 0 ? lastSeg.slice(dot) : null; // EXTENSION
		case 5: return u.fragment || null; // FRAGMENT
		case 6: return u.authority ? u.host.replace(/^\[|\]$/g, '') : null; // HOST
		case 7: return u.hasPassword ? u.password : null; // PASSWORD
		case 8: return u.path || null; // PATH
		case 9: return u.path + u.query || null; // PATH_AND_QUERY
		case 10: return u.query || null; // QUERY
		case 11: return u.raw; // RAW_URI
		case 12: return u.scheme || null; // SCHEME_NAME
		case 13: return u.hasUser ? `${u.user}${u.hasPassword ? `:${u.password}` : ''}` : null; // USER_INFO
		case 14: return u.hasUser ? u.user : null; // USER_NAME
		default: return null;
	}
}

function uriDword(u: ParsedUri, prop: number): number | null {
	switch (prop) {
		case 15: return hostType(u);
		case 16: return u.port ?? DEFAULT_PORTS[u.scheme] ?? null;
		case 17: return u.scheme ? (URL_SCHEMES[u.scheme] ?? 0) : 0xffff_ffff;
		case 18: return uriZone(u);
		default: return null;
	}
}

const allocBstr = async (c: CoverageCall, text: string): Promise<number> => {
	const p = c.allocStr(text, true);
	const b = await c.callHle('oleaut32.dll', 'SysAllocString', [p]);
	free(c, p);
	return b;
};

const IID_IUri = '{A39EE748-6A27-4817-A6F2-13914BEF5890}';

const getBstr = async (c: CoverageCall, u: ParsedUri, prop: number, out: number): Promise<void> => {
	if (out === 0) return c.ret(E_POINTER);
	if (prop > 14) {
		c.mem.writeU32(out, 0);
		return c.ret(E_INVALIDARG);
	}
	const v = uriProperty(u, prop);
	c.mem.writeU32(out, await allocBstr(c, v ?? ''));
	c.ret(v === null ? S_FALSE : S_OK);
};
const getDword = (c: CoverageCall, u: ParsedUri, prop: number, out: number): void => {
	if (out === 0) return c.ret(E_POINTER);
	if (prop < 15 || prop > 18) return c.ret(E_INVALIDARG);
	const v = uriDword(u, prop);
	c.mem.writeU32(out, v ?? 0);
	c.ret(v === null ? S_FALSE : S_OK);
};

const uriMethods = [
	{ name: 'GetPropertyBSTR', argc: 3, fn: (c: CoverageCall, _o: number, u: ParsedUri) => getBstr(c, u, c.arg(1), c.arg(2)) },
	{
		name: 'GetPropertyLength',
		argc: 3,
		fn: (c: CoverageCall, _o: number, u: ParsedUri) => {
			if (c.arg(2) === 0) return c.ret(E_POINTER);
			if (c.arg(1) > 14) return c.ret(E_INVALIDARG);
			const v = uriProperty(u, c.arg(1));
			c.mem.writeU32(c.arg(2), v?.length ?? 0);
			c.ret(v === null ? S_FALSE : S_OK);
		},
	},
	{ name: 'GetPropertyDWORD', argc: 3, fn: (c: CoverageCall, _o: number, u: ParsedUri) => getDword(c, u, c.arg(1), c.arg(2)) },
	{
		name: 'HasProperty',
		argc: 2,
		fn: (c: CoverageCall, _o: number, u: ParsedUri) => {
			if (c.arg(2) === 0) return c.ret(E_POINTER);
			const p = c.arg(1);
			const has = p <= 14 ? uriProperty(u, p) !== null : p <= 18 ? uriDword(u, p) !== null : false;
			c.mem.writeU32(c.arg(2), has ? 1 : 0);
			c.ret(S_OK);
		},
	},
	...['GetAbsoluteUri', 'GetAuthority', 'GetDisplayUri', 'GetDomain', 'GetExtension', 'GetFragment', 'GetHost', 'GetPassword', 'GetPath',
		'GetPathAndQuery', 'GetQuery', 'GetRawUri', 'GetSchemeName', 'GetUserInfo', 'GetUserName'].map((name, prop) => ({
		name,
		argc: 1,
		fn: (c: CoverageCall, _o: number, u: ParsedUri) => getBstr(c, u, prop, c.arg(1)),
	})),
	...['GetHostType', 'GetPort', 'GetScheme', 'GetZone'].map((name, i) => ({
		name,
		argc: 1,
		fn: (c: CoverageCall, _o: number, u: ParsedUri) => getDword(c, u, 15 + i, c.arg(1)),
	})),
	{
		name: 'GetProperties',
		argc: 1,
		fn: (c: CoverageCall, _o: number, u: ParsedUri) => {
			if (c.arg(1) === 0) return c.ret(E_POINTER);
			let m = 0;
			for (let p = 0; p <= 14; p++) if (uriProperty(u, p) !== null) m |= 1 << p;
			for (let p = 15; p <= 18; p++) if (uriDword(u, p) !== null) m |= 1 << p;
			c.mem.writeU32(c.arg(1), m >>> 0);
			c.ret(S_OK);
		},
	},
	{
		name: 'IsEqual',
		argc: 2,
		fn: async (c: CoverageCall, _o: number, u: ParsedUri) => {
			if (c.arg(2) === 0) return c.ret(E_POINTER);
			const other = c.arg(1) !== 0 ? await uriOf(c, c.arg(1)) : null;
			c.mem.writeU32(c.arg(2), other !== null && uriToString(other, false) === uriToString(u, false) ? 1 : 0);
			c.ret(S_OK);
		},
	},
];
const uriClass = new ComClass<ParsedUri>('Uri', [IID_IUri], uriMethods);

// the URI behind an IUri: one of ours, or a foreign one read through GetRawUri
async function uriOf(c: CoverageCall, obj: number): Promise<ParsedUri | null> {
	const mine = uriClass.stateOf(obj);
	if (mine) return mine;
	const out = c.scratch(4);
	const hr = await callComMethod(c, obj, 18, [out]);
	const b = c.mem.readU32(out);
	free(c, out);
	if (hr !== S_OK || b === 0) return null;
	const text = c.mem.readWString(b, 8192);
	await c.callHle('oleaut32.dll', 'SysFreeString', [b]);
	return parseUri(text, Uri_CREATE_ALLOW_RELATIVE | Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
}

function createUri(c: CoverageCall, text: string, flags: number, out: number): void {
	const u = parseUri(text, flags);
	if (!u) {
		c.mem.writeU32(out, 0);
		return c.ret(E_INVALIDARG);
	}
	c.mem.writeU32(out, uriClass.create(c, u));
	c.ret(S_OK);
}

// CreateUri(pwzURI, dwFlags, dwReserved, ppURI)
def(UM, 'CreateUri', 4, (c) => {
	if (c.arg(3) === 0) return c.ret(E_INVALIDARG);
	if (c.arg(0) === 0) {
		c.mem.writeU32(c.arg(3), 0);
		return c.ret(E_INVALIDARG);
	}
	createUri(c, c.argStr(0, true), c.arg(1), c.arg(3));
});
// CreateUriFromMultiByteString(pszANSIInputUri, dwEncodingFlags, dwCodePage, dwCreateFlags, dwReserved, ppUri)
def(UM, 'CreateUriFromMultiByteString', 6, async (c) => {
	const out = c.arg(5);
	if (out === 0) return c.ret(E_INVALIDARG);
	if (c.arg(0) === 0) {
		c.mem.writeU32(out, 0);
		return c.ret(E_INVALIDARG);
	}
	const src = c.arg(0);
	const n = await c.callHle(K32, 'MultiByteToWideChar', [c.arg(2), 0, src, 0xffff_ffff, 0, 0]);
	if (n === 0) {
		c.mem.writeU32(out, 0);
		return c.ret(E_INVALIDARG);
	}
	const w = c.scratch(n * 2);
	await c.callHle(K32, 'MultiByteToWideChar', [c.arg(2), 0, src, 0xffff_ffff, w, n]);
	const text = c.mem.readWString(w, n);
	free(c, w);
	createUri(c, text, c.arg(3), out);
});
// CoInternetCombineIUri(pBaseUri, pRelativeUri, dwCombineFlags, ppCombinedUri, dwReserved)
def(UM, 'CoInternetCombineIUri', 5, async (c) => {
	const out = c.arg(3);
	if (out === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(E_INVALIDARG);
	const base = await uriOf(c, c.arg(0));
	const rel = await uriOf(c, c.arg(1));
	if (!base || !rel || !base.scheme) return c.ret(E_INVALIDARG);
	const r = resolveUri(base, rel);
	r.raw = uriToString(r);
	c.mem.writeU32(out, uriClass.create(c, r));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// downloads through the engine's transport into an HGLOBAL stream, with IBindStatusCallback
// notifications (OnStartBinding, OnProgress, OnDataAvailable, OnStopBinding) when one is given

const IID_IStream = '{0000000C-0000-0000-C000-000000000046}';
const IID_IUnknown = '{00000000-0000-0000-C000-000000000046}';
const BINDSTATUS_BEGINDOWNLOADDATA = 4;
const BINDSTATUS_ENDDOWNLOADDATA = 6;
const BINDSTATUS_SENDINGREQUEST = 11;
const MK_S_ASYNCHRONOUS = 0x0004_01e8;

const bindingClass = new ComClass<{ aborted: boolean; result: number }>('UrlBinding', ['{79EAC9C0-BAF9-11CE-8C82-00AA004BA90B}'], [
	{ name: 'Abort', argc: 0, fn: (c, _o, s) => { s.aborted = true; c.ret(S_OK); } },
	{ name: 'Suspend', argc: 0, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'Resume', argc: 0, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'SetPriority', argc: 1, fn: (c) => c.ret(S_OK) },
	{ name: 'GetPriority', argc: 1, fn: (c) => { if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0); c.ret(S_OK); } },
	{
		name: 'GetBindResult',
		argc: 4,
		fn: (c, _o, s) => {
			if (c.arg(1) !== 0) c.mem.zero(c.arg(1), 16);
			if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), s.result);
			if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
			c.ret(S_OK);
		},
	},
]);

async function streamFromBytes(c: CoverageCall, bytes: Uint8Array, out: number): Promise<number> {
	const h = await c.callHle(K32, 'GlobalAlloc', [2, Math.max(1, bytes.length)]); // GMEM_MOVEABLE
	if (h === 0) return E_OUTOFMEMORY;
	const p = await c.callHle(K32, 'GlobalLock', [h]);
	if (p !== 0 && bytes.length > 0) c.mem.writeBytes(p, bytes);
	await c.callHle(K32, 'GlobalUnlock', [h]);
	const hr = await c.callHle(OLE, 'CreateStreamOnHGlobal', [h, 1, out]);
	// GlobalAlloc rounds the block up and the stream takes the block size, so it is cut to the body
	if (hr === S_OK) await callComMethod(c, c.mem.readU32(out), 6, [bytes.length, 0]);
	return hr;
}

async function fetchUrl(c: CoverageCall, url: string): Promise<{ hr: number; body: Uint8Array }> {
	const u = parseUri(url, Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
	if (!u || !u.scheme) return { hr: 0x800c_0002, body: new Uint8Array(0) }; // INET_E_INVALID_URL
	if (u.scheme === 'file') {
		const path = decodeURIComponent(u.authority && u.host ? `\\\\${u.host}${u.path}` : u.path.replace(/^\//, '')).replace(/\//g, '\\');
		try {
			return { hr: S_OK, body: await c.host.kernel.fs.readFileBytes(c.winToPosix(path)) };
		} catch {
			return { hr: INET_E_RESOURCE_NOT_FOUND, body: new Uint8Array(0) };
		}
	}
	if (u.scheme !== 'http' && u.scheme !== 'https') return { hr: 0x800c_000d, body: new Uint8Array(0) }; // INET_E_UNKNOWN_PROTOCOL
	try {
		const res = await engineOf(c).getTransport().fetch(uriToString(u), { method: 'GET' });
		if (res.status >= 200 && res.status < 300) return { hr: S_OK, body: res.body };
		return { hr: res.status === 404 || res.status === 410 ? INET_E_RESOURCE_NOT_FOUND : INET_E_DOWNLOAD_FAILURE, body: new Uint8Array(0) };
	} catch {
		return { hr: INET_E_DOWNLOAD_FAILURE, body: new Uint8Array(0) };
	}
}

// a download with a status callback; returns the HRESULT and, unless the caller asked for an
// asynchronous bind (data then only goes to OnDataAvailable), the stream
async function bindDownload(c: CoverageCall, url: string, bsc: number, wantStream: boolean): Promise<{ hr: number; stream: number; async: boolean }> {
	let async = false;
	const binding = bindingClass.create(c, { aborted: false, result: 0 });
	const wurl = c.allocStr(url, true);
	try {
		if (bsc !== 0) {
			// GetBindInfo(&grfBINDF, &bindinfo): BINDF_ASYNCHRONOUS 0x1
			const bi = c.scratch(4 + 84);
			c.mem.writeU32(bi + 4, 84);
			await callComMethod(c, bsc, 8, [bi, bi + 4]);
			async = (c.mem.readU32(bi) & 1) !== 0;
			free(c, bi);
			const start = await callComMethod(c, bsc, 3, [0, binding]);
			if (start !== S_OK && start !== S_FALSE) return { hr: start === 0x8000_4004 ? 0x8000_4004 : start, stream: 0, async };
			await callComMethod(c, bsc, 6, [0, 0, BINDSTATUS_SENDINGREQUEST, wurl]);
		}
		const { hr, body } = await fetchUrl(c, url);
		const state = bindingClass.stateOf(binding);
		if (state?.aborted) return { hr: 0x8000_4004, stream: 0, async }; // E_ABORT
		let stream = 0;
		if (hr === S_OK) {
			const pp = c.scratch(4);
			const shr = await streamFromBytes(c, body, pp);
			stream = shr === S_OK ? c.mem.readU32(pp) : 0;
			free(c, pp);
			if (bsc !== 0) {
				await callComMethod(c, bsc, 6, [body.length, body.length, BINDSTATUS_BEGINDOWNLOADDATA, wurl]);
				await callComMethod(c, bsc, 6, [body.length, body.length, BINDSTATUS_ENDDOWNLOADDATA, wurl]);
				// OnDataAvailable(BSCF_FIRSTDATANOTIFICATION | BSCF_LASTDATANOTIFICATION, size, FORMATETC, STGMEDIUM)
				const fe = c.scratch(20);
				c.mem.writeU32(fe + 8, 1); // DVASPECT_CONTENT
				c.mem.writeU32(fe + 12, 0xffff_ffff);
				c.mem.writeU32(fe + 16, 4); // TYMED_ISTREAM
				const sm = c.scratch(12);
				c.mem.writeU32(sm, 4);
				c.mem.writeU32(sm + 4, stream);
				await callComMethod(c, bsc, 9, [1 | 4, body.length, fe, sm]);
				free(c, fe, sm);
			}
		}
		if (state) state.result = hr;
		if (bsc !== 0) {
			const msg = hr === S_OK ? 0 : wurl;
			await callComMethod(c, bsc, 7, [hr, msg]);
		}
		if (!wantStream && stream !== 0) {
			await callComMethod(c, stream, 2, []);
			stream = 0;
		}
		return { hr, stream, async };
	} finally {
		free(c, wurl);
		await callComMethod(c, binding, 2, []);
	}
}

// URLOpenBlockingStream(pCaller, szURL, ppStream, dwReserved, lpfnCB)
def(UM, ['URLOpenBlockingStreamA', 'URLOpenBlockingStreamW'], 5, async (c) => {
	const [urlP, pp, bsc] = [c.arg(1), c.arg(2), c.arg(4)];
	if (urlP === 0 || pp === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pp, 0);
	const r = await bindDownload(c, c.argStr(1), bsc, true);
	if (r.hr === S_OK) c.mem.writeU32(pp, r.stream);
	c.ret(r.hr);
});

// ---------------------------------------------------------------------------
// bind contexts: the status callback is kept under "_BSCB_Holder_"

const BSCB_HOLDER = '_BSCB_Holder_';

async function objectParam(c: CoverageCall, pbc: number, key: string): Promise<number> {
	const k = c.allocStr(key, true);
	const out = c.scratch(4);
	const hr = await callComMethod(c, pbc, 10, [k, out]); // IBindCtx::GetObjectParam
	const obj = hr === S_OK ? c.mem.readU32(out) : 0;
	free(c, k, out);
	return obj;
}

async function setObjectParam(c: CoverageCall, pbc: number, key: string, obj: number): Promise<number> {
	const k = c.allocStr(key, true);
	await callComMethod(c, pbc, 12, [k]); // RevokeObjectParam
	const hr = obj !== 0 ? await callComMethod(c, pbc, 9, [k, obj]) : S_OK; // RegisterObjectParam
	free(c, k);
	return hr;
}

// RegisterBindStatusCallback(pBC, pBSCb, ppBSCBPrev, dwReserved)
def(UM, 'RegisterBindStatusCallback', 4, async (c) => {
	const [pbc, bsc, prevP] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pbc === 0 || bsc === 0) return c.ret(E_INVALIDARG);
	const prev = await objectParam(c, pbc, BSCB_HOLDER);
	if (prevP !== 0) c.mem.writeU32(prevP, prev);
	else if (prev !== 0) await callComMethod(c, prev, 2, []);
	c.ret(await setObjectParam(c, pbc, BSCB_HOLDER, bsc));
});
// RevokeBindStatusCallback(pBC, pBSCb): only the registered callback is removed
def(UM, 'RevokeBindStatusCallback', 2, async (c) => {
	const [pbc, bsc] = [c.arg(0), c.arg(1)];
	if (pbc === 0 || bsc === 0) return c.ret(E_INVALIDARG);
	const cur = await objectParam(c, pbc, BSCB_HOLDER);
	if (cur !== 0) {
		if (cur === bsc) await setObjectParam(c, pbc, BSCB_HOLDER, 0);
		await callComMethod(c, cur, 2, []);
	}
	c.ret(S_OK);
});
// CreateAsyncBindCtx(reserved, pBSCb, pEFetc, ppBC)
def(UM, 'CreateAsyncBindCtx', 4, async (c) => {
	const [bsc, efe, pp] = [c.arg(1), c.arg(2), c.arg(3)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	const hr = await c.callHle(OLE, 'CreateBindCtx', [0, pp]);
	if (hr !== S_OK) return c.ret(hr);
	const pbc = c.mem.readU32(pp);
	// BIND_OPTS { cbStruct, grfFlags BIND_MAYBOTHERUSER, grfMode STGM_READWRITE | STGM_SHARE_EXCLUSIVE, deadline }
	const bo = c.scratch(16);
	c.mem.writeU32(bo, 16);
	c.mem.writeU32(bo + 4, 1);
	c.mem.writeU32(bo + 8, 0x12);
	await callComMethod(c, pbc, 6, [bo]);
	free(c, bo);
	if (bsc !== 0) await setObjectParam(c, pbc, BSCB_HOLDER, bsc);
	if (efe !== 0) await setObjectParam(c, pbc, '_EnumFORMATETC_', efe);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// the URL moniker (CLSID_StdURLMoniker)

const CLSID_StdURLMoniker = '{79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}';
const MKSYS_URLMONIKER = 6;

const monikerClass: ComClass<{ url: string }> = new ComClass<{ url: string }>(
	'UrlMoniker',
	['{0000000F-0000-0000-C000-000000000046}', '{0000010C-0000-0000-C000-000000000046}', '{00000109-0000-0000-C000-000000000046}'],
	[
		{ name: 'GetClassID', argc: 1, fn: (c) => { if (c.arg(1) === 0) return c.ret(E_POINTER); writeGuid(c.mem, c.arg(1), CLSID_StdURLMoniker); c.ret(S_OK); } },
		{ name: 'IsDirty', argc: 0, fn: (c) => c.ret(S_FALSE) },
		{
			// IPersistStream: DWORD byte count with the NUL, then the URL in UTF-16
			name: 'Load',
			argc: 1,
			fn: async (c, _o, s) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				const b = c.scratch(4);
				let hr = await callComMethod(c, c.arg(1), 3, [b, 4, 0]);
				const n = c.mem.readU32(b);
				free(c, b);
				if (hr !== S_OK || n > 0x10_0000) return c.ret(hr !== S_OK ? hr : E_FAIL);
				const d = c.scratch(n + 2);
				hr = await callComMethod(c, c.arg(1), 3, [d, n, 0]);
				if (hr === S_OK) s.url = c.mem.readWString(d, n / 2);
				free(c, d);
				c.ret(hr);
			},
		},
		{
			name: 'Save',
			argc: 2,
			fn: async (c, _o, s) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				const n = (s.url.length + 1) * 2;
				const d = c.scratch(4 + n);
				c.mem.writeU32(d, n);
				c.mem.writeWString(d + 4, s.url, s.url.length + 1);
				const hr = await callComMethod(c, c.arg(1), 4, [d, 4 + n, 0]);
				free(c, d);
				c.ret(hr);
			},
		},
		{ name: 'GetSizeMax', argc: 1, fn: (c, _o, s) => { if (c.arg(1) === 0) return c.ret(E_POINTER); c.mem.writeU64(c.arg(1), BigInt(4 + (s.url.length + 1) * 2)); c.ret(S_OK); } },
		// no document object server runs in this HLE, so nothing can be instantiated from the data
		{ name: 'BindToObject', argc: 4, fn: (c) => { if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0); c.ret(INET_E_CANNOT_INSTANTIATE_OBJECT); } },
		{
			name: 'BindToStorage',
			argc: 4,
			fn: async (c, _o, s) => {
				const [pbc, riid, pp] = [c.arg(1), c.arg(3), c.arg(4)];
				if (pp === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(pp, 0);
				const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
				if (iid !== IID_IStream && iid !== IID_IUnknown) return c.ret(E_NOINTERFACE);
				const bsc = pbc !== 0 ? await objectParam(c, pbc, BSCB_HOLDER) : 0;
				const r = await bindDownload(c, s.url, bsc, true);
				if (bsc !== 0) await callComMethod(c, bsc, 2, []);
				if (r.hr !== S_OK) return c.ret(r.hr);
				if (r.async) {
					await callComMethod(c, r.stream, 2, []);
					return c.ret(MK_S_ASYNCHRONOUS);
				}
				c.mem.writeU32(pp, r.stream);
				c.ret(S_OK);
			},
		},
		{
			name: 'Reduce',
			argc: 4,
			fn: async (c, self) => {
				if (c.arg(4) === 0) return c.ret(E_POINTER);
				await callComMethod(c, self, 1, []);
				c.mem.writeU32(c.arg(4), self);
				c.ret(0x0004_01e2); // MK_S_REDUCED_TO_SELF
			},
		},
		{
			name: 'ComposeWith',
			argc: 3,
			fn: async (c, self, s) => {
				const [right, onlyNotGeneric, pp] = [c.arg(1), c.arg(2), c.arg(3)];
				if (pp === 0) return c.ret(E_POINTER);
				const other = monikerClass.stateOf(right);
				if (other) {
					const base = parseUri(s.url, Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
					const rel = parseUri(other.url, Uri_CREATE_ALLOW_RELATIVE);
					const url = base && rel ? uriToString(resolveUri(base, rel)) : other.url;
					c.mem.writeU32(pp, monikerClass.create(c, { url }));
					return c.ret(S_OK);
				}
				if (onlyNotGeneric !== 0) {
					c.mem.writeU32(pp, 0);
					return c.ret(0x8004_01e2); // MK_E_NEEDGENERIC
				}
				c.ret(await c.callHle(OLE, 'CreateGenericComposite', [self, right, pp]));
			},
		},
		{ name: 'Enum', argc: 2, fn: (c) => { if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0); c.ret(S_OK); } },
		{ name: 'IsEqual', argc: 1, fn: (c, _o, s) => c.ret(monikerClass.stateOf(c.arg(1))?.url === s.url ? S_OK : S_FALSE) },
		{
			name: 'Hash',
			argc: 1,
			fn: (c, _o, s) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				let h = 0;
				for (let i = 0; i < s.url.length; i++) h = (Math.imul(h, 31) + s.url.charCodeAt(i)) >>> 0;
				c.mem.writeU32(c.arg(1), h);
				c.ret(S_OK);
			},
		},
		{ name: 'IsRunning', argc: 3, fn: (c) => c.ret(S_FALSE) },
		{ name: 'GetTimeOfLastChange', argc: 3, fn: (c) => c.ret(0x8004_01e3) }, // MK_E_UNAVAILABLE
		{ name: 'Inverse', argc: 1, fn: (c) => { if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0); c.ret(0x8004_01ec); } }, // MK_E_NOINVERSE
		{ name: 'CommonPrefixWith', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
		{ name: 'RelativePathTo', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
		{
			name: 'GetDisplayName',
			argc: 3,
			fn: async (c, _o, s) => {
				if (c.arg(3) === 0) return c.ret(E_POINTER);
				const p = await c.callHle(OLE, 'CoTaskMemAlloc', [(s.url.length + 1) * 2]);
				if (p === 0) return c.ret(E_OUTOFMEMORY);
				c.mem.writeWString(p, s.url, s.url.length + 1);
				c.mem.writeU32(c.arg(3), p);
				c.ret(S_OK);
			},
		},
		{
			// a name relative to this URL becomes a new URL moniker
			name: 'ParseDisplayName',
			argc: 5,
			fn: (c, _o, s) => {
				const [nameP, eatenP, pp] = [c.arg(3), c.arg(4), c.arg(5)];
				if (nameP === 0 || pp === 0) return c.ret(E_INVALIDARG);
				const name = c.str(nameP, true);
				const base = parseUri(s.url, Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
				const rel = parseUri(name, Uri_CREATE_ALLOW_RELATIVE);
				if (!base || !rel) return c.ret(0x8004_01e4); // MK_E_SYNTAX
				c.mem.writeU32(pp, monikerClass.create(c, { url: uriToString(resolveUri(base, rel)) }));
				if (eatenP !== 0) c.mem.writeU32(eatenP, name.length);
				c.ret(S_OK);
			},
		},
		{ name: 'IsSystemMoniker', argc: 1, fn: (c) => { if (c.arg(1) === 0) return c.ret(E_POINTER); c.mem.writeU32(c.arg(1), MKSYS_URLMONIKER); c.ret(S_OK); } },
	]
);

// CreateURLMoniker(pmkContext, szURL, ppmk): a relative URL resolves against a URL context moniker
def(UM, 'CreateURLMoniker', 3, async (c) => {
	const [ctx, urlP, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (urlP === 0 || pp === 0) return c.ret(E_INVALIDARG);
	let url = c.argStr(1, true);
	if (ctx !== 0) {
		let baseText = monikerClass.stateOf(ctx)?.url ?? '';
		if (!baseText) {
			const sys = c.scratch(4);
			if ((await callComMethod(c, ctx, 22, [sys])) === S_OK && c.mem.readU32(sys) === MKSYS_URLMONIKER) {
				const dn = c.scratch(4);
				if ((await callComMethod(c, ctx, 20, [0, 0, dn])) === S_OK && c.mem.readU32(dn) !== 0) {
					baseText = c.mem.readWString(c.mem.readU32(dn), 8192);
					await c.callHle(OLE, 'CoTaskMemFree', [c.mem.readU32(dn)]);
				}
				free(c, dn);
			}
			free(c, sys);
		}
		const base = baseText ? parseUri(baseText, Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME) : null;
		const rel = parseUri(url, Uri_CREATE_ALLOW_RELATIVE | Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
		if (base && rel) url = uriToString(resolveUri(base, rel));
	}
	c.mem.writeU32(pp, monikerClass.create(c, { url }));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// CreateFormatEnumerator(cfmtetc, rgfmtetc, ppenumfmtetc): IEnumFORMATETC over a copy of the
// 20-byte FORMATETC array

interface FmtEnum {
	items: Uint8Array[];
	index: number;
}
const fmtEnumClass: ComClass<FmtEnum> = new ComClass<FmtEnum>('FormatEnum', ['{00000103-0000-0000-C000-000000000046}'], [
	{
		name: 'Next',
		argc: 3,
		fn: (c, _o, s) => {
			const [n, out, fetchedP] = [c.arg(1), c.arg(2), c.arg(3)];
			if (out === 0 || (n > 1 && fetchedP === 0)) return c.ret(E_INVALIDARG);
			let i = 0;
			for (; i < n && s.index < s.items.length; i++) c.mem.writeBytes(out + i * 20, s.items[s.index++]);
			if (fetchedP !== 0) c.mem.writeU32(fetchedP, i);
			c.ret(i === n ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Skip',
		argc: 1,
		fn: (c, _o, s) => {
			const left = s.items.length - s.index;
			s.index += Math.min(left, c.arg(1));
			c.ret(c.arg(1) <= left ? S_OK : S_FALSE);
		},
	},
	{ name: 'Reset', argc: 0, fn: (c, _o, s) => { s.index = 0; c.ret(S_OK); } },
	{
		name: 'Clone',
		argc: 1,
		fn: (c, _o, s) => {
			if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
			c.mem.writeU32(c.arg(1), fmtEnumClass.create(c, { items: s.items, index: s.index }));
			c.ret(S_OK);
		},
	},
]);
def(UM, 'CreateFormatEnumerator', 3, (c) => {
	const [n, arr, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (n === 0 || arr === 0 || pp === 0) return c.ret(E_INVALIDARG);
	const items: Uint8Array[] = [];
	for (let i = 0; i < n; i++) items.push(c.mem.readBytes(arr + i * 20, 20).slice());
	c.mem.writeU32(pp, fmtEnumClass.create(c, { items, index: 0 }));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// IInternetZoneManager over HKCU\...\Internet Settings\Zones\<n>, with the stock zone settings
// a fresh installation writes there when a value is missing

const ZONES_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\\Zones';
const ZONE_ATTRS: ReadonlyArray<readonly [string, string, string, number, number, number, number]> = [
	['My Computer', 'Your computer', 'explorer.exe#0100', 0, 0, 0, 0x21],
	['Local intranet', "This zone contains all Web sites that are on your organization's intranet.", 'shell32.dll#0018', 0x10000, 0x10500, 0x10500, 0xdb],
	['Trusted sites', 'This zone contains Web sites that you trust not to damage your computer or data.', 'inetcpl.cpl#00004480', 0x10000, 0x10000, 0x10000, 0x47],
	['Internet', "This zone contains all Web sites you haven't placed in other zones", 'inetcpl.cpl#001313', 0x11000, 0x11000, 0x11000, 0x1],
	['Restricted sites', 'This zone contains Web sites that could potentially damage your computer or data.', 'inetcpl.cpl#00004481', 0x12000, 0x12000, 0x12000, 0x3],
];
const ZONE_ACTIONS = [
	'1001:0 1004:0 1200:0 1201:1 1400:0 1402:0 1405:0 1406:0 1407:0 1601:0 1604:0 1605:0 1606:0 1607:0 1608:0 1609:1 1800:0 1802:0 1803:0 1804:0 1805:0 1A00:0 1A02:0 1A03:0 1A04:0 1A05:0 1A06:0 1A10:0 1C00:20000 1E05:30000',
	'1001:1 1004:3 1200:0 1201:3 1400:0 1402:0 1405:0 1406:1 1407:0 1601:0 1604:0 1605:0 1606:0 1607:0 1608:0 1609:1 1800:1 1802:0 1803:0 1804:1 1805:0 1A00:20000 1A02:0 1A03:0 1A04:0 1A05:0 1A06:0 1A10:0 1C00:20000 1E05:20000',
	'1001:0 1004:1 1200:0 1201:1 1400:0 1402:0 1405:0 1406:0 1407:0 1601:0 1604:0 1605:0 1606:0 1607:0 1608:0 1609:1 1800:0 1802:0 1803:0 1804:0 1805:0 1A00:0 1A02:0 1A03:0 1A04:0 1A05:0 1A06:0 1A10:0 1C00:30000 1E05:30000',
	'1001:1 1004:3 1200:0 1201:3 1400:0 1402:0 1405:0 1406:3 1407:0 1601:1 1604:0 1605:0 1606:0 1607:0 1608:0 1609:1 1800:1 1802:0 1803:0 1804:1 1805:1 1A00:20000 1A02:0 1A03:0 1A04:3 1A05:1 1A06:0 1A10:1 1C00:10000 1E05:20000',
	'1001:3 1004:3 1200:3 1201:3 1400:3 1402:3 1405:3 1406:3 1407:3 1601:1 1604:1 1605:0 1606:3 1607:3 1608:3 1609:1 1800:3 1802:1 1803:3 1804:3 1805:1 1A00:10000 1A02:3 1A03:3 1A04:3 1A05:3 1A06:3 1A10:3 1C00:0 1E05:10000',
].map((s) => new Map(s.split(' ').map((kv) => [parseInt(kv.split(':')[0], 16), parseInt(kv.split(':')[1], 16)])));

// a value under HKCU then HKLM Zones\<zone>; strings come back as strings, DWORDs as numbers
async function zoneValue(c: CoverageCall, zone: number, name: string): Promise<string | number | null> {
	const key = c.allocStr(`${ZONES_KEY}\\${zone}`, true);
	const val = c.allocStr(name, true);
	const hk = c.scratch(4);
	const buf = c.scratch(1040);
	const meta = c.scratch(8);
	let out: string | number | null = null;
	for (const root of [0x8000_0001, 0x8000_0002]) {
		if ((await c.callHle('advapi32.dll', 'RegOpenKeyExW', [root, key, 0, 0x2_0019, hk])) !== 0) continue;
		const h = c.mem.readU32(hk);
		c.mem.writeU32(meta + 4, 1040);
		const r = await c.callHle('advapi32.dll', 'RegQueryValueExW', [h, val, 0, meta, buf, meta + 4]);
		await c.callHle('advapi32.dll', 'RegCloseKey', [h]);
		if (r !== 0) continue;
		const type = c.mem.readU32(meta);
		out = type === 4 ? c.mem.readU32(buf) : c.mem.readWString(buf, 520);
		break;
	}
	free(c, key, val, hk, buf, meta);
	return out;
}

const zoneEnums = new Set<number>();
let nextZoneEnum = 1;

const zoneManagerClass = new ComClass<Record<string, never>>(
	'InternetZoneManager',
	['{79EAC9EF-BAF9-11CE-8C82-00AA004BA90B}'],
	[
		{
			// GetZoneAttributes(dwZone, ZONEATTRIBUTES*): cbSize, szDisplayName[260], szDescription[200],
			// szIconPath[260], dwTemplateMinLevel, dwTemplateRecommended, dwTemplateCurrentLevel, dwFlags
			name: 'GetZoneAttributes',
			argc: 2,
			fn: async (c) => {
				const [zone, za] = [c.arg(1), c.arg(2)];
				if (za === 0) return c.ret(E_INVALIDARG);
				const d = ZONE_ATTRS[zone];
				if (!d) return c.ret(E_INVALIDARG);
				const str = async (name: string, def: string): Promise<string> => {
					const v = await zoneValue(c, zone, name);
					return typeof v === 'string' ? v : def;
				};
				const num = async (name: string, def: number): Promise<number> => {
					const v = await zoneValue(c, zone, name);
					return typeof v === 'number' ? v : def;
				};
				c.mem.zero(za + 4, 1456);
				c.mem.writeU32(za, 1460);
				c.putStr(za + 4, await str('DisplayName', d[0]), 260, true);
				c.putStr(za + 524, await str('Description', d[1]), 200, true);
				c.putStr(za + 924, await str('Icon', d[2]), 260, true);
				c.mem.writeU32(za + 1444, await num('MinLevel', d[3]));
				c.mem.writeU32(za + 1448, await num('RecommendedLevel', d[4]));
				c.mem.writeU32(za + 1452, await num('CurrentLevel', d[5]));
				c.mem.writeU32(za + 1456, await num('Flags', d[6]));
				c.ret(S_OK);
			},
		},
		{ name: 'SetZoneAttributes', argc: 2, fn: (c) => c.ret(c.arg(1) <= 4 ? S_OK : E_INVALIDARG) },
		{ name: 'GetZoneCustomPolicy', argc: 5, fn: (c) => c.ret(0x8007_0002) },
		{ name: 'SetZoneCustomPolicy', argc: 5, fn: (c) => c.ret(S_OK) },
		{
			// GetZoneActionPolicy(dwZone, dwAction, pPolicy, cbPolicy, urlZoneReg)
			name: 'GetZoneActionPolicy',
			argc: 5,
			fn: async (c) => {
				const [zone, action, pol, cb] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
				if (pol === 0 || cb < 4 || zone > 4) return c.ret(E_INVALIDARG);
				const v = await zoneValue(c, zone, action.toString(16).toUpperCase());
				const p = typeof v === 'number' ? v : ZONE_ACTIONS[zone].get(action);
				if (p === undefined) return c.ret(0x8007_0002); // HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)
				c.mem.writeU32(pol, p);
				c.ret(S_OK);
			},
		},
		{ name: 'SetZoneActionPolicy', argc: 5, fn: (c) => c.ret(c.arg(1) <= 4 ? S_OK : E_INVALIDARG) },
		{ name: 'PromptAction', argc: 5, fn: (c) => c.ret(S_FALSE) },
		{ name: 'LogAction', argc: 4, fn: (c) => c.ret(S_OK) },
		{
			// CreateZoneEnumerator(pdwEnum, pdwCount, dwFlags): the five standard zones
			name: 'CreateZoneEnumerator',
			argc: 3,
			fn: (c) => {
				if (c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG);
				const id = nextZoneEnum++;
				zoneEnums.add(id);
				c.mem.writeU32(c.arg(1), id);
				c.mem.writeU32(c.arg(2), 5);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetZoneAt',
			argc: 3,
			fn: (c) => {
				if (!zoneEnums.has(c.arg(1)) || c.arg(2) > 4 || c.arg(3) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(3), c.arg(2));
				c.ret(S_OK);
			},
		},
		{ name: 'DestroyZoneEnumerator', argc: 1, fn: (c) => c.ret(zoneEnums.delete(c.arg(1)) ? S_OK : E_INVALIDARG) },
		{ name: 'CopyTemplatePoliciesToZone', argc: 3, fn: (c) => c.ret(c.arg(2) <= 4 ? S_OK : E_INVALIDARG) },
	]
);

// CoInternetCreateZoneManager(pSP, ppZM, dwReserved)
def(UM, 'CoInternetCreateZoneManager', 3, (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(c.arg(1), zoneManagerClass.create(c, {}));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// feature controls: process settings from CoInternetSetFeatureEnabled, then
// HKLM/HKCU ...\Internet Explorer\Main\FeatureControl\<name> for the exe or "*", then the default

const FEATURES: ReadonlyArray<readonly [string, boolean]> = [
	['FEATURE_OBJECT_CACHING', true], ['FEATURE_ZONE_ELEVATION', false], ['FEATURE_MIME_HANDLING', false],
	['FEATURE_MIME_SNIFFING', false], ['FEATURE_WINDOW_RESTRICTIONS', false], ['FEATURE_WEBOC_POPUPMANAGEMENT', false],
	['FEATURE_BEHAVIORS', true], ['FEATURE_DISABLE_MK_PROTOCOL', true], ['FEATURE_LOCALMACHINE_LOCKDOWN', false],
	['FEATURE_SECURITYBAND', false], ['FEATURE_RESTRICT_ACTIVEXINSTALL', false], ['FEATURE_VALIDATE_NAVIGATE_URL', false],
	['FEATURE_RESTRICT_FILEDOWNLOAD', false], ['FEATURE_ADDON_MANAGEMENT', false], ['FEATURE_PROTOCOL_LOCKDOWN', false],
	['FEATURE_HTTP_USERNAME_PASSWORD_DISABLE', false], ['FEATURE_SAFE_BINDTOOBJECT', false], ['FEATURE_UNC_SAVEDFILECHECK', false],
	['FEATURE_GET_URL_DOM_FILEPATH_UNENCODED', true], ['FEATURE_TABBED_BROWSING', false], ['FEATURE_SSLUX', false],
	['FEATURE_DISABLE_NAVIGATION_SOUNDS', false], ['FEATURE_DISABLE_LEGACY_COMPRESSION', true], ['FEATURE_FORCE_ADDR_AND_STATUS', false],
	['FEATURE_XMLHTTP', true], ['FEATURE_DISABLE_TELNET_PROTOCOL', false], ['FEATURE_FEEDS', false], ['FEATURE_BLOCK_INPUT_PROMPTS', false],
];
const featureOverrides = new WeakMap<object, Map<number, boolean>>();

async function featureFromRegistry(c: CoverageCall, name: string): Promise<boolean | null> {
	const mod = c.scratch(520);
	await c.callHle(K32, 'GetModuleFileNameW', [0, mod, 260]);
	const path = c.mem.readWString(mod, 260);
	free(c, mod);
	const exe = path.slice(path.lastIndexOf('\\') + 1);
	const key = c.allocStr(`Software\\Microsoft\\Internet Explorer\\Main\\FeatureControl\\${name}`, true);
	const hk = c.scratch(4);
	const buf = c.scratch(16);
	let out: boolean | null = null;
	for (const root of [0x8000_0002, 0x8000_0001]) {
		if (out !== null) break;
		if ((await c.callHle('advapi32.dll', 'RegOpenKeyExW', [root, key, 0, 0x2_0019, hk])) !== 0) continue;
		const h = c.mem.readU32(hk);
		for (const v of [exe, '*']) {
			const vp = c.allocStr(v, true);
			c.mem.writeU32(buf + 12, 4);
			const r = await c.callHle('advapi32.dll', 'RegQueryValueExW', [h, vp, 0, buf + 8, buf, buf + 12]);
			free(c, vp);
			if (r === 0 && c.mem.readU32(buf + 8) === 4) {
				out = c.mem.readU32(buf) !== 0;
				break;
			}
		}
		await c.callHle('advapi32.dll', 'RegCloseKey', [h]);
	}
	free(c, key, hk, buf);
	return out;
}

// CoInternetIsFeatureEnabled(FeatureEntry, dwFlags): S_OK when on, S_FALSE when off
def(UM, 'CoInternetIsFeatureEnabled', 2, async (c) => {
	const f = c.arg(0);
	if (f >= FEATURES.length) return c.ret(E_FAIL);
	const set = featureOverrides.get(c.mem)?.get(f);
	const on = set ?? (await featureFromRegistry(c, FEATURES[f][0])) ?? FEATURES[f][1];
	c.ret(on ? S_OK : S_FALSE);
});
// CoInternetSetFeatureEnabled(FeatureEntry, dwFlags, fEnable): thread settings
// (SET_FEATURE_ON_THREAD 1) apply process-wide here
def(UM, 'CoInternetSetFeatureEnabled', 3, (c) => {
	const f = c.arg(0);
	if (f >= FEATURES.length) return c.ret(E_FAIL);
	let m = featureOverrides.get(c.mem);
	if (!m) featureOverrides.set(c.mem, (m = new Map()));
	m.set(f, c.arg(2) !== 0);
	c.ret(S_OK);
});

// CoGetClassObjectFromURL(rclsid, szCode, dwFileVersionMS, dwFileVersionLS, szTYPE, pBindCtx,
// dwClsContext, pvReserved, riid, ppv): a registered class, or the class registered for the
// MIME type; code download from szCode is not available, so an unregistered class stays
// REGDB_E_CLASSNOTREG
def(UM, 'CoGetClassObjectFromURL', 10, async (c) => {
	const [clsidP, , , , typeP, , ctx, , riid, ppv] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => c.arg(i));
	if (ppv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, 0);
	let clsid = clsidP !== 0 ? readGuid(c.mem, clsidP) : '{00000000-0000-0000-0000-000000000000}';
	if (clsid === '{00000000-0000-0000-0000-000000000000}' && typeP !== 0) {
		const key = c.allocStr(`MIME\\Database\\Content Type\\${c.argStr(4, true)}`, true);
		const val = c.allocStr('CLSID', true);
		const buf = c.scratch(160);
		const len = c.scratch(4);
		c.mem.writeU32(len, 160);
		const r = await c.callHle('advapi32.dll', 'RegGetValueW', [0x8000_0000, key, val, 2, 0, buf, len]);
		if (r === 0) clsid = c.mem.readWString(buf, 80);
		free(c, key, val, buf, len);
	}
	if (clsid === '{00000000-0000-0000-0000-000000000000}') return c.ret(0x8004_0154); // REGDB_E_CLASSNOTREG
	const g = c.scratch(16);
	if (!writeGuid(c.mem, g, clsid)) {
		free(c, g);
		return c.ret(0x8004_0154);
	}
	const hr = await c.callHle(OLE, 'CoGetClassObject', [g, ctx || 0x17, 0, riid, ppv]);
	free(c, g);
	c.ret(hr === 0x8004_0111 ? 0x8004_0154 : hr); // CLASS_E_CLASSNOTAVAILABLE reads as not registered
});

// CoInternetGetSecurityUrl(pwzUrl, ppwzSecUrl, psuAction, dwReserved): scheme://host[:port] for a
// hierarchical URL (PSU_DEFAULT), the URL itself for PSU_SECURITY_URL_ONLY and opaque schemes
def(UM, 'CoInternetGetSecurityUrl', 4, async (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(E_INVALIDARG);
	let url = c.argStr(0, true);
	if (/^view-source:/i.test(url)) url = url.slice(12);
	const u = parseUri(url, Uri_CREATE_ALLOW_IMPLICIT_FILE_SCHEME);
	let out = url;
	if (u && c.arg(2) === 0 && u.authority && u.scheme !== 'file') out = `${u.scheme}://${u.host}${u.port !== null ? `:${u.port}` : ''}`;
	const p = await c.callHle(OLE, 'CoTaskMemAlloc', [(out.length + 1) * 2]);
	if (p === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeWString(p, out, out.length + 1);
	c.mem.writeU32(c.arg(1), p);
	c.ret(S_OK);
});

// GetMarkOfTheWeb(pszURL, pszFile, dwFlags, ppszMark): "<!-- saved from url=(NNNN)URL -->\r\n" in
// LocalAlloc memory
def(UM, 'GetMarkOfTheWeb', 4, async (c) => {
	if (c.arg(0) === 0 || c.arg(3) === 0) return c.ret(E_INVALIDARG);
	const url = c.argStr(0, false);
	const mark = `<!-- saved from url=(${String(url.length).padStart(4, '0')})${url} -->\r\n`;
	const p = await c.callHle(K32, 'LocalAlloc', [0, mark.length + 1]);
	c.mem.writeU32(c.arg(3), p);
	if (p === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeCString(p, mark, mark.length + 1);
	c.ret(S_OK);
});

// HlinkSimpleNavigateToString(szTarget, szLocation, szTargetFrameName, pUnk, pbc, pbsc, grfHLNF,
// dwReserved): with no hyperlink frame around, the target opens in the default browser
def(UM, 'HlinkSimpleNavigateToString', 8, async (c) => {
	if (c.arg(0) === 0 && c.arg(1) === 0) return c.ret(E_INVALIDARG);
	const target = (c.arg(0) !== 0 ? c.argStr(0, true) : '') + (c.arg(1) !== 0 ? `#${c.argStr(1, true).replace(/^#/, '')}` : '');
	const verb = c.allocStr('open', true);
	const file = c.allocStr(target, true);
	const r = await c.callHle('shell32.dll', 'ShellExecuteW', [0, verb, file, 0, 0, 1]);
	free(c, verb, file);
	c.ret(r > 32 ? S_OK : E_FAIL);
});

// ResetUrlmonLanguageData(): urlmon here builds Accept-Language per request and caches nothing
def(UM, 'ResetUrlmonLanguageData', 0, (c) => c.ret(S_OK));
