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

export type RetroImageTranscoder = (
	body: Uint8Array,
	contentType: string
) => Promise<{ body: Uint8Array; contentType: string } | null>;

export interface RetroFetchOptions {
	imageTranscoder?: RetroImageTranscoder;
}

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

// Detects any version of Internet Explorer (IE 2 through IE 11). None of them decode WebP or AVIF.
export function isIeUserAgent(ua: string | undefined): boolean {
	if (!ua) return false;
	return /MSIE \d+\.|Trident\//i.test(ua);
}

// IE 8 and earlier (plus all retro browsers) cannot render SVG images.
export function supportsSvgUserAgent(ua: string | undefined): boolean {
	if (isRetroUserAgent(ua)) return false;
	if (!ua) return false;
	const m = /MSIE (\d+)\./.exec(ua);
	if (m) return Number(m[1]) >= 9;
	return true;
}

export function upgradeToHttps(url: string): string {
	return /^http:\/\//i.test(url) ? 'https://' + url.slice(7) : url;
}

export function rewriteHttpsUrl(url: string): string {
	if (/^https:\/\//i.test(url)) return 'http://' + url.slice(8);
	if (url.startsWith('//')) return 'http:' + url;
	return url;
}

// Rewrites absolute https URLs and protocol-relative // URLs in HTML, CSS or script text,
// including the JSON-escaped form.
export function rewriteHttpsLinks(text: string): string {
	return text
		.replace(/https:\/\//gi, 'http://')
		.replace(/https:\\\/\\\//gi, 'http:\\/\\/')
		.replace(
			/\b(src|href|action|background|poster|data-src|data-iurl|data-original|data-lazy-src)\s*=\s*(["'])\/\//gi,
			'$1=$2http://'
		)
		.replace(
			/\b(src|href|action|background|poster|data-src|data-iurl|data-original|data-lazy-src)\s*=\s*\/\//gi,
			'$1=http://'
		)
		.replace(/url\(\s*(["']?)\/\//gi, 'url($1http://');
}

// Google returns 404 for /images/logo.gif and other static assets on the bare apex domain
// (google.com) while serving them on www.google.com.
export function canonicalizeGoogleAssetUrl(url: string): string {
	try {
		const u = new URL(url);
		const host = u.hostname.toLowerCase();
		if (
			isGoogleHost(host) &&
			!host.startsWith('www.') &&
			(u.pathname.startsWith('/images/') || u.pathname.startsWith('/logos/') || u.pathname === '/favicon.ico')
		) {
			u.hostname = 'www.' + host;
			return u.href;
		}
		return url;
	} catch {
		return url;
	}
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
export function renderGoogleHomeHtml(host?: string): string {
	const logo = GOOGLE_LOGO_PATH;
	const alt = 'Google';
	const normalizedHost = host?.toLowerCase();
	const baseTag =
		normalizedHost && isGoogleHost(normalizedHost) && !normalizedHost.startsWith('www.')
			? `<base href="http://www.${escapeHtml(normalizedHost)}/">`
			: '';
	return [
		'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
		`<html><head>${baseTag}<title>Google</title></head>`,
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

function readAttrValue(attrs: string, name: string): string | null {
	const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
	const m = re.exec(attrs);
	if (!m) return null;
	return m[1] ?? m[2] ?? m[3] ?? '';
}

function isPlaceholderImageSrc(src: string | null): boolean {
	if (!src) return true;
	const trimmed = src.trim().toLowerCase();
	if (!trimmed || trimmed === 'about:blank' || trimmed === '#') return true;
	if (trimmed.startsWith('data:image/')) return true;
	return false;
}

function pickSrcsetFallback(srcset: string): string | null {
	const candidates: string[] = [];
	for (const part of srcset.split(',')) {
		const url = part.trim().split(/\s+/)[0];
		if (url) candidates.push(url);
	}
	if (candidates.length === 0) return null;
	const legacy = candidates.find((u) => !/\.(?:webp|avif|svg)(?:[?#]|$)/i.test(u));
	return legacy ?? candidates[0];
}

function upgradeImgTagAttrs(attrs: string): string {
	const src = readAttrValue(attrs, 'src');
	if (!isPlaceholderImageSrc(src)) return attrs;
	const lazyUrl =
		readAttrValue(attrs, 'data-src') ??
		readAttrValue(attrs, 'data-iurl') ??
		readAttrValue(attrs, 'data-original') ??
		readAttrValue(attrs, 'data-lazy-src') ??
		(readAttrValue(attrs, 'srcset') ? pickSrcsetFallback(readAttrValue(attrs, 'srcset')!) : null);
	if (!lazyUrl || isPlaceholderImageSrc(lazyUrl)) return attrs;
	const rewritten = escapeHtml(rewriteHttpsUrl(lazyUrl.trim()));
	if (/(?:^|\s)src\s*=/i.test(attrs)) {
		return attrs.replace(/(^|\s)src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `$1src="${rewritten}"`);
	}
	return ` src="${rewritten}"${attrs}`;
}

// Removes markup old browsers render as garbage or that pops script error dialogs, makes
// noscript fallbacks visible since scripts no longer run, and promotes lazy image attributes.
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
		let cleaned = attrs
			.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
			.replace(
				/\s+(?:integrity|nonce|crossorigin|loading|decoding|fetchpriority|referrerpolicy)(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi,
				''
			)
			.replace(/\s+href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, ' href="#"');
		if (name.toLowerCase() === 'img') {
			cleaned = upgradeImgTagAttrs(cleaned);
		}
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
		if (key === 'location' || key === 'content-location') {
			headers[key] = rewriteHttpsUrl(v);
		} else if (key === 'refresh') {
			headers[key] = rewriteHttpsLinks(v).replace(/(url\s*=\s*["']?)\/\//gi, '$1http://');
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

const RETRO_DEFAULT_ACCEPT = 'image/gif, image/jpeg, image/png, text/html, */*;q=0.8';

// Strips modern image formats (WebP, AVIF, and SVG for IE <= 8 / retro) from Accept so CDNs
// serve GIF/JPEG/PNG instead.
export function sanitizeRetroAcceptHeader(accept: string | undefined, allowSvg = false): string {
	if (!accept) return RETRO_DEFAULT_ACCEPT;
	const kept: string[] = [];
	let hasLegacyImage = false;
	for (const rawPart of accept.split(',')) {
		const part = rawPart.trim();
		if (!part) continue;
		const mime = part.split(';')[0].trim().toLowerCase();
		if (mime === 'image/webp' || mime === 'image/avif') continue;
		if (!allowSvg && mime === 'image/svg+xml') continue;
		if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/bmp') {
			hasLegacyImage = true;
		}
		kept.push(part);
	}
	if (kept.length === 0) return RETRO_DEFAULT_ACCEPT;
	if (!hasLegacyImage && kept.every((p) => p.split(';')[0].trim() === '*/*')) {
		return RETRO_DEFAULT_ACCEPT;
	}
	return kept.join(', ');
}

export function needsImageTranscode(contentType: string | undefined, allowSvg = false): boolean {
	if (!contentType) return false;
	const mime = contentType.split(';')[0].trim().toLowerCase();
	if (mime === 'image/webp' || mime === 'image/avif') return true;
	if (!allowSvg && mime === 'image/svg+xml') return true;
	return false;
}

async function defaultImageTranscoder(
	body: Uint8Array,
	contentType: string
): Promise<{ body: Uint8Array; contentType: string } | null> {
	const g = globalThis as unknown as {
		createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close?: () => void }>;
		OffscreenCanvas?: new (
			w: number,
			h: number
		) => {
			getContext(id: '2d'): { drawImage(img: unknown, x: number, y: number): void } | null;
			convertToBlob(opts: { type: string }): Promise<Blob>;
		};
	};
	if (typeof g.createImageBitmap !== 'function' || typeof g.OffscreenCanvas !== 'function') return null;
	try {
		const mime = contentType.split(';')[0].trim().toLowerCase() || 'image/webp';
		const blob = new Blob([body.slice()], { type: mime });
		const bmp = await g.createImageBitmap(blob);
		try {
			const w = Math.max(1, bmp.width);
			const h = Math.max(1, bmp.height);
			const canvas = new g.OffscreenCanvas(w, h);
			const ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.drawImage(bmp, 0, 0);
			const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
			return { body: new Uint8Array(await pngBlob.arrayBuffer()), contentType: 'image/png' };
		} finally {
			bmp.close?.();
		}
	} catch {
		return null;
	}
}

async function decompressBodyIfNeeded(
	body: Uint8Array,
	contentEncoding: string | undefined
): Promise<{ body: Uint8Array; decompressed: boolean }> {
	if (!contentEncoding || body.length < 2) return { body, decompressed: false };
	const enc = contentEncoding.trim().toLowerCase();
	let format: 'gzip' | 'deflate' | null = null;
	if (enc.includes('gzip') && body[0] === 0x1f && body[1] === 0x8b) {
		format = 'gzip';
	} else if (enc.includes('deflate') && (body[0] & 0x0f) === 8) {
		format = 'deflate';
	}
	if (!format || typeof DecompressionStream !== 'function') return { body, decompressed: false };
	try {
		const ds = new DecompressionStream(format);
		const stream = new Blob([body.slice()]).stream().pipeThrough(ds);
		const out = new Uint8Array(await new Response(stream).arrayBuffer());
		return { body: out, decompressed: true };
	} catch {
		return { body, decompressed: false };
	}
}

function filterUpstreamHeaders(
	headers: Record<string, string>,
	ua: string | null,
	sanitizeAccept: boolean,
	allowSvg: boolean
): Record<string, string> {
	const out: Record<string, string> = {};
	let existingAccept: string | undefined;
	for (const [k, v] of Object.entries(headers)) {
		const key = k.toLowerCase();
		if (
			key === 'proxy-connection' ||
			key === 'keep-alive' ||
			key === 'upgrade-insecure-requests' ||
			key === 'accept-encoding'
		) {
			continue;
		}
		if (ua && key === 'user-agent') continue;
		if (sanitizeAccept && key === 'accept') {
			existingAccept = v;
			continue;
		}
		out[k] = v;
	}
	if (ua) out['user-agent'] = ua;
	if (sanitizeAccept) out['accept'] = sanitizeRetroAcceptHeader(existingAccept, allowSvg);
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
export async function fetchForGuest(
	req: RetroFetchRequest,
	fetcher: RetroFetcher,
	opts?: RetroFetchOptions
): Promise<RetroFetchResponse> {
	const clientUa = req.headers['user-agent'] ?? req.headers['User-Agent'];
	const retro = isRetroUserAgent(clientUa);
	const ie = isIeUserAgent(clientUa);
	const sanitizeAccept = retro || ie;
	const allowSvg = supportsSvgUserAgent(clientUa);

	const query = retro && req.method === 'GET' ? googleSearchQuery(req.url) : null;
	if (query !== null) {
		const params = new URL(req.url).searchParams;
		const start = Math.max(0, Number.parseInt(params.get('start') ?? '0', 10) || 0);
		return fetchSearchFallback(query, start, fetcher, retro, params.has('btnI'));
	}

	if (retro && req.method === 'GET' && isGoogleHomePath(req.url)) {
		// nothing from the live homepage survives the downgrade, so skip the 250 KB fetch
		return htmlResponse(200, 'OK', renderGoogleHomeHtml(hostOf(req.url)), retro);
	}

	const canonicalUrl = canonicalizeGoogleAssetUrl(req.url);
	const host = hostOf(canonicalUrl);
	const upstreamUa = retro && isGoogleHost(host) ? MODERN_USER_AGENT : null;
	const headers = filterUpstreamHeaders(req.headers, upstreamUa, sanitizeAccept, allowSvg);
	const base = { method: req.method, headers, body: req.body };
	let resp: RetroFetchResponse;
	let fetchedUrl = canonicalUrl;
	if (/^http:\/\//i.test(canonicalUrl)) {
		try {
			fetchedUrl = upgradeToHttps(canonicalUrl);
			resp = await fetcher({ ...base, url: fetchedUrl });
		} catch {
			fetchedUrl = canonicalUrl;
			resp = await fetcher({ ...base, url: canonicalUrl });
		}
	} else {
		resp = await fetcher({ ...base, url: canonicalUrl });
	}

	const contentEncoding = resp.headers['content-encoding'] ?? resp.headers['Content-Encoding'];
	if (contentEncoding) {
		const dec = await decompressBodyIfNeeded(resp.body, contentEncoding);
		if (dec.decompressed) {
			const nextHeaders: Record<string, string> = {};
			for (const [k, v] of Object.entries(resp.headers)) {
				if (k.toLowerCase() !== 'content-encoding') nextHeaders[k] = v;
			}
			resp = { ...resp, headers: nextHeaders, body: dec.body };
		}
	}

	const respContentType = resp.headers['content-type'] ?? resp.headers['Content-Type'];
	if (sanitizeAccept && resp.body.length > 0 && needsImageTranscode(respContentType, allowSvg)) {
		const transcoder = opts?.imageTranscoder ?? defaultImageTranscoder;
		const converted = await transcoder(resp.body, respContentType!);
		if (converted) {
			const nextHeaders: Record<string, string> = {};
			for (const [k, v] of Object.entries(resp.headers)) {
				if (k.toLowerCase() !== 'content-type') nextHeaders[k] = v;
			}
			nextHeaders['content-type'] = converted.contentType;
			resp = { ...resp, headers: nextHeaders, body: converted.body };
		}
	}

	const finalUrl = resp.url ?? fetchedUrl;
	return transformResponse(resp, {
		requestUrl: req.url,
		finalUrl: rewriteHttpsUrl(finalUrl) === req.url ? req.url : finalUrl,
		retro,
		preCss: retro && isPreCssUserAgent(clientUa),
	});
}
