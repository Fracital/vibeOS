// Retro browser HTTP proxy logic for the vibeDOS guest network (src/dos/wispNet.ts).
// Old browsers (IE 2 to 6, Netscape 1 to 4) cannot speak modern TLS, so the guest talks plain
// HTTP to the in-worker proxy, the host fetches over HTTPS, and this module turns the reply
// into something the old browser can render: https:// links and redirects become http:// so
// navigation stays inside the proxy, scripts that only raise error dialogs are stripped, and
// UTF-8 text is transcoded to windows-1252. The approach follows retro proxies such as WebOne.

export interface RetroFetchRequest {
	method: string;
	url: string;
	headers: Record<string, string>;
	body?: Uint8Array;
}

export interface RetroFetchResponse {
	status: number;
	statusText: string;
	headers: Record<string, string>;
	body: Uint8Array;
	// final URL after host-side redirects, when the fetcher reports it
	url?: string;
}

export type RetroFetcher = (req: RetroFetchRequest) => Promise<RetroFetchResponse>;

// Google, DuckDuckGo lite and many CDNs gate on the User-Agent; this one gets full markup.
export const MODERN_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SEARCH_FALLBACK_URL = 'https://html.duckduckgo.com/html/';

const latin1Decoder = new TextDecoder('latin1');

// Detects browsers that predate SNI, TLS 1.2 and modern JavaScript.
export function isRetroUserAgent(ua: string | undefined): boolean {
	if (!ua) return true;
	const m = /MSIE (\d+)\./.exec(ua);
	if (m) return Number(m[1]) <= 6;
	if (/Mosaic|NCSA|Cello|Lynx\/2\.[0-7]/i.test(ua)) return true;
	if (/Opera[ /][1-8]\./.test(ua)) return true;
	if (/^Mozilla\/[1-4]\./.test(ua) && !/Gecko|AppleWebKit|Trident\/[4-9]|Opera/.test(ua)) return true;
	return false;
}

// Browsers from before CSS (Internet Explorer 2, Netscape 1 to 3, Mosaic) print the text of a
// <style> block as page content.
export function isPreCssUserAgent(ua: string | undefined): boolean {
	if (!ua) return true;
	const m = /MSIE (\d+)\./.exec(ua);
	if (m) return Number(m[1]) < 3;
	if (/Mosaic|NCSA|Cello|Lynx/i.test(ua)) return true;
	return /^Mozilla\/[1-3]\./.test(ua) && !/compatible|Gecko|AppleWebKit|Opera/.test(ua);
}

export function upgradeToHttps(url: string): string {
	return /^http:\/\//i.test(url) ? 'https://' + url.slice(7) : url;
}

export function rewriteHttpsUrl(url: string): string {
	return /^https:\/\//i.test(url) ? 'http://' + url.slice(8) : url;
}

// Rewrites absolute https URLs in HTML, CSS or script text, including the JSON-escaped form.
export function rewriteHttpsLinks(text: string): string {
	return text.replace(/https:\/\//gi, 'http://').replace(/https:\\\/\\\//gi, 'http:\\/\\/');
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return '';
	}
}

export function isGoogleHost(host: string): boolean {
	return /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host);
}

// Google answers /search with a JavaScript challenge for every client without a script engine
// (checked 2026-12-11 with IE, Lynx, w3m and Chrome user agents), so retro searches go to the
// DuckDuckGo HTML endpoint, which still serves plain result markup.
export function googleSearchQuery(url: string): string | null {
	try {
		const u = new URL(url);
		if (!isGoogleHost(u.hostname.toLowerCase())) return null;
		if (u.pathname !== '/search' && u.pathname !== '/custom') return null;
		const q = u.searchParams.get('q');
		return q != null && q.trim() !== '' ? q : null;
	} catch {
		return null;
	}
}

export function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00a0',
	'#39': "'",
	'#x27': "'",
};

function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
		const lower = name.toLowerCase();
		if (NAMED_ENTITIES[lower] !== undefined) return NAMED_ENTITIES[lower];
		if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 63);
		if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10) || 63);
		return all;
	});
}

function stripTags(s: string): string {
	return decodeEntities(s.replace(/<[^>]*>/g, ''))
		.replace(/\s+/g, ' ')
		.trim();
}

export interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

// Parses html.duckduckgo.com result markup; result links are //duckduckgo.com/l/?uddg=<target>.
export function parseDuckDuckGoResults(html: string): SearchResult[] {
	const results: SearchResult[] = [];
	const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
	for (const block of blocks) {
		const a =
			/<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block) ??
			/<a[^>]+href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
		if (!a) continue;
		let href = decodeEntities(a[1]);
		const uddg = /[?&]uddg=([^&]+)/.exec(href);
		if (uddg) {
			try {
				href = decodeURIComponent(uddg[1]);
			} catch {
				continue;
			}
		} else if (href.startsWith('//')) {
			href = 'https:' + href;
		}
		if (/duckduckgo\.com\/y\.js/.test(href)) continue; // sponsored result redirector
		const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block);
		results.push({ title: stripTags(a[2]), url: href, snippet: snip ? stripTags(snip[1]) : '' });
	}
	return results;
}

export function renderSearchResultsHtml(query: string, results: SearchResult[], start: number): string {
	const q = escapeHtml(query);
	const lines = [
		'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
		`<html><head><title>${q} - Search</title></head>`,
		'<body bgcolor="#ffffff" text="#000000" link="#0000cc" vlink="#551a8b">',
		'<form action="/search" method="GET">',
		'<table border="0" cellpadding="2"><tr>',
		'<td><font face="Arial" size="5" color="#4285f4"><b>Search</b></font></td>',
		`<td><input type="text" name="q" size="40" value="${q}"> <input type="submit" value="Search"></td>`,
		'</tr></table></form>',
		'<font face="Arial" size="2" color="#666666">Google Search requires JavaScript, so the vibeDOS proxy fetched these results from DuckDuckGo (html.duckduckgo.com).</font>',
		'<hr size="1" noshade>',
	];
	if (results.length === 0) {
		lines.push(`<p><font face="Arial">No results for <b>${q}</b>.</font></p>`);
	} else {
		lines.push(`<ol start="${start + 1}">`);
		for (const r of results) {
			const href = escapeHtml(rewriteHttpsUrl(r.url));
			const shown = escapeHtml(r.url.replace(/^https?:\/\//, '').slice(0, 90));
			lines.push(
				`<li><font face="Arial"><a href="${href}">${escapeHtml(r.title)}</a><br>` +
					`<font size="2">${escapeHtml(r.snippet)}<br><font color="#006621">${shown}</font></font></font><br><br></li>`
			);
		}
		lines.push('</ol>');
		lines.push(
			`<p><font face="Arial"><a href="/search?q=${encodeURIComponent(query)}&amp;start=${start + results.length}">Next page</a></font></p>`
		);
	}
	lines.push('</body></html>');
	return lines.join('\r\n');
}

// Google still serves its classic GIF logo here (8.5 KB, no alpha channel); IE 4 draws the
// current PNG logo on a grey box and IE 2 and 3 cannot decode PNG at all.
const GOOGLE_LOGO_PATH = '/images/logo.gif';

export function isGoogleHomePath(url: string): boolean {
	try {
		const u = new URL(url);
		return (
			isGoogleHost(u.hostname.toLowerCase()) &&
			(u.pathname === '/' || u.pathname === '/webhp') &&
			!u.searchParams.has('q')
		);
	} catch {
		return false;
	}
}

// The modern Google homepage is about 250 KB of script driven markup; old browsers get the
// classic logo (the day's doodle can be a 240 KB animated GIF) and a plain search
// form posting to /search.
export function renderGoogleHomeHtml(): string {
	const logo = GOOGLE_LOGO_PATH;
	const alt = 'Google';
	return [
		'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
		'<html><head><title>Google</title></head>',
		'<body bgcolor="#ffffff" text="#000000" link="#0000cc" vlink="#551a8b">',
		'<center><br><br>',
		`<img src="${escapeHtml(logo)}" width="276" height="110" alt="${escapeHtml(alt)}"><br><br>`,
		'<form action="/search" method="GET">',
		'<input type="text" name="q" size="50" maxlength="2048"><br><br>',
		'<input type="submit" value="Google Search"> <input type="submit" name="btnI" value="I\'m Feeling Lucky">',
		'</form>',
		'<font face="Arial" size="2"><a href="http://www.google.com/imghp?hl=en">Images</a> - ',
		'<a href="http://news.google.com/">News</a> - <a href="http://maps.google.com/">Maps</a> - ',
		'<a href="http://mail.google.com/mail/">Gmail</a></font>',
		'<p><font face="Arial" size="1" color="#666666">Simplified for old browsers by the vibeDOS proxy.</font></p>',
		'</center></body></html>',
	].join('\r\n');
}

export function parseCharset(contentType: string | undefined): string | null {
	if (!contentType) return null;
	const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType);
	return m ? m[1].toLowerCase() : null;
}

function sniffHtmlCharset(bytes: Uint8Array): string | null {
	const head = latin1Decoder.decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
	const m = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head);
	return m ? m[1].toLowerCase() : null;
}

function isUtf8Label(cs: string | null): boolean {
	return cs === 'utf-8' || cs === 'utf8';
}

function isLatinLabel(cs: string | null): boolean {
	return (
		cs === 'iso-8859-1' ||
		cs === 'latin1' ||
		cs === 'windows-1252' ||
		cs === 'cp1252' ||
		cs === 'us-ascii' ||
		cs === 'ascii'
	);
}

const CP1252_HIGH: Record<number, number> = {
	0x20ac: 0x80,
	0x201a: 0x82,
	0x0192: 0x83,
	0x201e: 0x84,
	0x2026: 0x85,
	0x2020: 0x86,
	0x2021: 0x87,
	0x02c6: 0x88,
	0x2030: 0x89,
	0x0160: 0x8a,
	0x2039: 0x8b,
	0x0152: 0x8c,
	0x017d: 0x8e,
	0x2018: 0x91,
	0x2019: 0x92,
	0x201c: 0x93,
	0x201d: 0x94,
	0x2022: 0x95,
	0x2013: 0x96,
	0x2014: 0x97,
	0x02dc: 0x98,
	0x2122: 0x99,
	0x0161: 0x9a,
	0x203a: 0x9b,
	0x0153: 0x9c,
	0x017e: 0x9e,
	0x0178: 0x9f,
};

// Encodes text as windows-1252; characters outside it become numeric references in HTML
// (IE 3 and later render those) and '?' elsewhere.
export function encodeWindows1252(text: string, html: boolean): Uint8Array {
	const out: number[] = [];
	for (const ch of text) {
		const cp = ch.codePointAt(0) ?? 63;
		if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) {
			out.push(cp);
		} else if (CP1252_HIGH[cp] !== undefined) {
			out.push(CP1252_HIGH[cp]);
		} else if (html) {
			const ref = `&#${cp};`;
			for (let i = 0; i < ref.length; i++) out.push(ref.charCodeAt(i));
		} else {
			out.push(63);
		}
	}
	return Uint8Array.from(out);
}

function encodeLatin1(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
	return out;
}

// Removes markup old browsers render as garbage or that pops script error dialogs, and makes
// noscript fallbacks visible since scripts no longer run.
export function downgradeHtml(html: string, preCss = false): string {
	let s = html;
	if (preCss) s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
	s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
	s = s.replace(/<script\b[^>]*\/>/gi, '');
	s = s.replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, '');
	s = s.replace(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, '');
	s = s.replace(/<\/?noscript\b[^>]*>/gi, '');
	s = s.replace(
		/<link\b[^>]*\brel\s*=\s*["']?(?:preload|modulepreload|prefetch|dns-prefetch|preconnect|manifest)\b[^>]*>/gi,
		''
	);
	s = s.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy[^>]*>/gi, '');
	s = s.replace(/<(\w[\w-]*)(\s[^<>]*?)?>/g, (tag: string, name: string, attrs: string | undefined) => {
		if (!attrs) return tag;
		const cleaned = attrs
			.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
			.replace(/\s+(?:integrity|nonce|crossorigin)(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
			.replace(/\s+href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, ' href="#"');
		return cleaned === attrs ? tag : `<${name}${cleaned}>`;
	});
	return s;
}

function setHtmlMetaCharset(html: string, charset: string): string {
	return html
		.replace(/(<meta\b[^>]*\bcharset\s*=\s*["']?)[\w.:-]+/gi, `$1${charset}`)
		.replace(/(<meta\b[^>]*content\s*=\s*["'][^"']*charset\s*=\s*)[\w.:-]+/gi, `$1${charset}`);
}

function injectBaseHref(html: string, baseUrl: string): string {
	if (/<base\b/i.test(html)) return html;
	const tag = `<base href="${escapeHtml(baseUrl)}">`;
	if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (m) => m + tag);
	return tag + html;
}

function contentKind(contentType: string | undefined): 'html' | 'css' | 'script' | 'other' {
	const ct = (contentType ?? '').toLowerCase();
	if (ct.includes('text/html') || ct.includes('application/xhtml')) return 'html';
	if (ct.includes('text/css')) return 'css';
	if (ct.includes('javascript') || ct.includes('ecmascript') || ct.includes('application/json')) return 'script';
	return 'other';
}

export interface RetroTransformOptions {
	requestUrl: string;
	finalUrl?: string;
	retro: boolean;
	// the client predates CSS: <style> blocks are removed
	preCss?: boolean;
}

// Rewrites response headers and body for the guest browser.
export function transformResponse(resp: RetroFetchResponse, opts: RetroTransformOptions): RetroFetchResponse {
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(resp.headers)) {
		const key = k.toLowerCase();
		if (key === 'location' || key === 'content-location' || key === 'refresh') {
			headers[key] = rewriteHttpsLinks(v);
		} else if (key === 'set-cookie') {
			// http pages cannot read cookies marked Secure, and IE 4 honours that flag
			headers[key] = v.replace(/;\s*secure\b/gi, '').replace(/;\s*samesite=none/gi, '');
		} else if (key === 'alt-svc' || key === 'report-to' || key === 'nel' || key === 'origin-trial') {
			continue;
		} else {
			headers[key] = v;
		}
	}

	const kind = contentKind(headers['content-type']);
	if (kind === 'other' || resp.body.length === 0) {
		return { ...resp, headers };
	}

	let charset = parseCharset(headers['content-type']);
	if (!charset && kind === 'html') charset = sniffHtmlCharset(resp.body);
	let utf8 = isUtf8Label(charset);
	if (!charset) {
		try {
			new TextDecoder('utf-8', { fatal: true }).decode(resp.body);
			utf8 = true;
		} catch {
			utf8 = false;
		}
	}
	const transcode = opts.retro && utf8;
	let text = transcode ? new TextDecoder('utf-8').decode(resp.body) : latin1Decoder.decode(resp.body);
	if (transcode && text.charCodeAt(0) === 0xfeff) text = text.slice(1);

	text = rewriteHttpsLinks(text);
	if (kind === 'html' && opts.retro) {
		text = downgradeHtml(text, opts.preCss === true);
		const base = opts.finalUrl && opts.finalUrl !== opts.requestUrl ? rewriteHttpsUrl(opts.finalUrl) : null;
		if (base) text = injectBaseHref(text, base);
	}

	let body: Uint8Array;
	if (transcode) {
		if (kind === 'html') text = setHtmlMetaCharset(text, 'windows-1252');
		body = encodeWindows1252(text, kind === 'html');
		const baseType = (headers['content-type'] ?? 'text/html').split(';')[0].trim().toLowerCase();
		const type = kind === 'html' ? 'text/html' : baseType;
		headers['content-type'] = `${type}; charset=windows-1252`;
	} else {
		body = encodeLatin1(text);
		if (kind === 'html' && opts.retro && /application\/xhtml/i.test(headers['content-type'] ?? '')) {
			headers['content-type'] = headers['content-type'].replace(/application\/xhtml\+xml/i, 'text/html');
		}
	}
	return { ...resp, headers, body };
}

function filterUpstreamHeaders(headers: Record<string, string>, ua: string | null): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(headers)) {
		const key = k.toLowerCase();
		if (key === 'proxy-connection' || key === 'keep-alive' || key === 'upgrade-insecure-requests') continue;
		if (ua && key === 'user-agent') continue;
		out[k] = v;
	}
	if (ua) out['user-agent'] = ua;
	return out;
}

function htmlResponse(status: number, statusText: string, html: string, retro: boolean): RetroFetchResponse {
	return {
		status,
		statusText,
		headers: { 'content-type': retro ? 'text/html; charset=windows-1252' : 'text/html; charset=utf-8' },
		body: retro ? encodeWindows1252(html, true) : new TextEncoder().encode(html),
	};
}

async function fetchSearchFallback(
	query: string,
	start: number,
	fetcher: RetroFetcher,
	retro: boolean,
	lucky = false
): Promise<RetroFetchResponse> {
	let url = `${SEARCH_FALLBACK_URL}?q=${encodeURIComponent(query)}`;
	if (start > 0) url += `&s=${start}&dc=${start + 1}`;
	// the HTML endpoint answers old browser UAs with results and modern ones with a bot check
	const resp = await fetcher({
		method: 'GET',
		url,
		headers: { 'user-agent': 'Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)', accept: 'text/html' },
	});
	const html = new TextDecoder('utf-8').decode(resp.body);
	const results = parseDuckDuckGoResults(html);
	if (lucky && results.length > 0) {
		const target = rewriteHttpsUrl(results[0].url);
		const page = htmlResponse(302, 'Found', `<a href="${escapeHtml(target)}">${escapeHtml(target)}</a>`, retro);
		page.headers['location'] = target;
		return page;
	}
	return htmlResponse(200, 'OK', renderSearchResultsHtml(query, results, start), retro);
}

// Fetches a guest request on the host. Plain http:// is upgraded to https:// first (most sites
// redirect or refuse http now) and falls back to http:// when the TLS fetch fails.
export async function fetchForGuest(req: RetroFetchRequest, fetcher: RetroFetcher): Promise<RetroFetchResponse> {
	const clientUa = req.headers['user-agent'] ?? req.headers['User-Agent'];
	const retro = isRetroUserAgent(clientUa);

	const query = retro && req.method === 'GET' ? googleSearchQuery(req.url) : null;
	if (query !== null) {
		const params = new URL(req.url).searchParams;
		const start = Math.max(0, Number.parseInt(params.get('start') ?? '0', 10) || 0);
		return fetchSearchFallback(query, start, fetcher, retro, params.has('btnI'));
	}

	if (retro && req.method === 'GET' && isGoogleHomePath(req.url)) {
		// nothing from the live homepage survives the downgrade, so skip the 250 KB fetch
		return htmlResponse(200, 'OK', renderGoogleHomeHtml(), retro);
	}

	const host = hostOf(req.url);
	const upstreamUa = retro && isGoogleHost(host) ? MODERN_USER_AGENT : null;
	const headers = filterUpstreamHeaders(req.headers, upstreamUa);
	const base = { method: req.method, headers, body: req.body };
	let resp: RetroFetchResponse;
	let fetchedUrl = req.url;
	if (/^http:\/\//i.test(req.url)) {
		try {
			fetchedUrl = upgradeToHttps(req.url);
			resp = await fetcher({ ...base, url: fetchedUrl });
		} catch {
			fetchedUrl = req.url;
			resp = await fetcher({ ...base, url: req.url });
		}
	} else {
		resp = await fetcher({ ...base, url: req.url });
	}
	const finalUrl = resp.url ?? fetchedUrl;
	return transformResponse(resp, {
		requestUrl: req.url,
		finalUrl: rewriteHttpsUrl(finalUrl) === req.url ? req.url : finalUrl,
		retro,
		preCss: retro && isPreCssUserAgent(clientUa),
	});
}
