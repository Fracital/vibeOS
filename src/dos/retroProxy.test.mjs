import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { gzipSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const rp = await import('./retroProxy.ts');

const IE4 = 'Mozilla/4.0 (compatible; MSIE 4.01; Windows 95)';
const IE2_NT = 'Mozilla/1.22 (compatible; MSIE 2.0; Windows NT)';
const enc = (s) => new TextEncoder().encode(s);
const latin1 = (b) => new TextDecoder('latin1').decode(b);

test('isRetroUserAgent: old IE, Netscape and Mosaic are retro, modern browsers are not', () => {
	assert.equal(rp.isRetroUserAgent(IE4), true);
	assert.equal(rp.isRetroUserAgent(IE2_NT), true);
	assert.equal(rp.isRetroUserAgent('Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)'), true);
	assert.equal(rp.isRetroUserAgent('Mozilla/4.08 [en] (Win95; I)'), true);
	assert.equal(rp.isRetroUserAgent('NCSA_Mosaic/2.0 (Windows x86)'), true);
	assert.equal(rp.isRetroUserAgent(undefined), true, 'HTTP/1.0 clients without a User-Agent are treated as retro');
	assert.equal(rp.isRetroUserAgent('Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 6.1; Trident/4.0)'), false);
	assert.equal(rp.isRetroUserAgent(rp.MODERN_USER_AGENT), false);
	assert.equal(rp.isRetroUserAgent('Mozilla/5.0 (Windows NT 5.1; rv:52.0) Gecko/20100101 Firefox/52.0'), false);
});

test('rewriteHttpsLinks: absolute and JSON-escaped https URLs become http', () => {
	assert.equal(rp.rewriteHttpsLinks('<a href="https://a.test/x">'), '<a href="http://a.test/x">');
	assert.equal(rp.rewriteHttpsLinks('{"u":"https:\\/\\/b.test\\/"}'), '{"u":"http:\\/\\/b.test\\/"}');
	assert.equal(rp.rewriteHttpsLinks('HTTPS://C.TEST/'), 'http://C.TEST/');
	assert.equal(rp.rewriteHttpsUrl('https://d.test/?q=1'), 'http://d.test/?q=1');
	assert.equal(rp.upgradeToHttps('http://e.test/'), 'https://e.test/');
});

test('downgradeHtml: strips scripts, handlers, svg and javascript: links, unwraps noscript', () => {
	const html =
		'<html><head><script src="/a.js"></script><script>alert(1)</script>' +
		'<link rel="preload" href="/f.woff2"><link rel="stylesheet" href="/s.css" integrity="sha384-x" crossorigin>' +
		'</head><body onload="init()"><noscript><p>Enable JS</p></noscript>' +
		'<svg viewBox="0 0 1 1"><path d="M0"/></svg>' +
		'<a href="javascript:void(0)" onclick="go()">x</a><img src="/i.gif" onerror=\'f()\' alt="i"></body></html>';
	const out = rp.downgradeHtml(html);
	assert.equal(out.includes('<script'), false);
	assert.equal(out.includes('alert(1)'), false);
	assert.equal(out.includes('preload'), false);
	assert.equal(out.includes('integrity'), false);
	assert.equal(out.includes('crossorigin'), false);
	assert.equal(out.includes('onload'), false);
	assert.equal(out.includes('onclick'), false);
	assert.equal(out.includes('onerror'), false);
	assert.equal(out.includes('<svg'), false);
	assert.equal(out.includes('noscript'), false);
	assert.ok(out.includes('<p>Enable JS</p>'), 'noscript fallback content stays visible');
	assert.ok(out.includes('<link rel="stylesheet" href="/s.css">'));
	assert.ok(out.includes('<a href="#">x</a>'));
	assert.ok(out.includes('<img src="/i.gif" alt="i">'));
});

test('encodeWindows1252: Latin-1 passes through, cp1252 punctuation maps, the rest become references', () => {
	const bytes = rp.encodeWindows1252('A\u00e9\u20ac\u2019\u{1F600}', true);
	assert.deepEqual(Array.from(bytes.subarray(0, 4)), [0x41, 0xe9, 0x80, 0x92]);
	assert.equal(latin1(bytes.subarray(4)), '&#128512;');
	assert.equal(latin1(rp.encodeWindows1252('\u4e2d', false)), '?');
});

test('transformResponse: UTF-8 HTML for a retro client is transcoded, rewritten and downgraded', () => {
	const body = enc(
		'<html><head><meta charset="utf-8"><title>Caf\u00e9</title></head>' +
			'<body><script>x()</script><a href="https://example.test/next">next \u2192</a></body></html>'
	);
	const out = rp.transformResponse(
		{
			status: 200,
			statusText: 'OK',
			headers: {
				'content-type': 'text/html; charset=UTF-8',
				'set-cookie': 'sid=1; Path=/; Secure; HttpOnly; SameSite=None',
				'alt-svc': 'h3=":443"',
			},
			body,
		},
		{ requestUrl: 'http://example.test/', finalUrl: 'https://www.example.test/home', retro: true }
	);
	assert.equal(out.headers['content-type'], 'text/html; charset=windows-1252');
	assert.equal(out.headers['set-cookie'], 'sid=1; Path=/; HttpOnly');
	assert.equal(out.headers['alt-svc'], undefined);
	const text = latin1(out.body);
	assert.ok(text.includes('<meta charset="windows-1252">'));
	assert.ok(text.includes('<title>Caf\u00e9</title>'), 'e acute is one cp1252 byte');
	assert.ok(text.includes('href="http://example.test/next"'));
	assert.ok(text.includes('next &#8594;'));
	assert.equal(text.includes('<script'), false);
	assert.ok(
		text.includes('<base href="http://www.example.test/home">'),
		'redirected pages get a base for relative links'
	);
});

test('transformResponse: modern clients keep scripts and UTF-8; binary bodies are untouched', () => {
	const html = rp.transformResponse(
		{
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'text/html; charset=utf-8' },
			body: enc('<script>ok()</script><a href="https://x.test/">\u00e9</a>'),
		},
		{ requestUrl: 'http://x.test/', retro: false }
	);
	assert.equal(html.headers['content-type'], 'text/html; charset=utf-8');
	assert.equal(new TextDecoder().decode(html.body), '<script>ok()</script><a href="http://x.test/">\u00e9</a>');

	const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x68, 0x74, 0x74, 0x70, 0x73]);
	const img = rp.transformResponse(
		{
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'image/gif', location: 'https://x.test/a.gif' },
			body: gif,
		},
		{ requestUrl: 'http://x.test/a.gif', retro: true }
	);
	assert.equal(img.body, gif);
	assert.equal(img.headers.location, 'http://x.test/a.gif');
});

const DDG_FIXTURE = `
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FWindows_NT_4.0&amp;rut=abc">Windows NT 4.0 - <b>Wikipedia</b></a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">NT 4.0 was the last NT release to support &quot;Alpha&quot;.</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.test">Sponsored</a>
    </h2>
  </div>
</div>
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2Fwinworldpc.com%2Fproduct%2Fwindows-nt-40&amp;rut=def">WinWorld</a>
    </h2>
  </div>
</div>`;

test('parseDuckDuckGoResults: decodes uddg targets, titles and snippets, skips ads', () => {
	const results = rp.parseDuckDuckGoResults(DDG_FIXTURE);
	assert.equal(results.length, 2);
	assert.deepEqual(results[0], {
		title: 'Windows NT 4.0 - Wikipedia',
		url: 'https://en.wikipedia.org/wiki/Windows_NT_4.0',
		snippet: 'NT 4.0 was the last NT release to support "Alpha".',
	});
	assert.equal(results[1].url, 'http://winworldpc.com/product/windows-nt-40');
	const page = rp.renderSearchResultsHtml('nt <4>', results, 0);
	assert.ok(page.includes('value="nt &lt;4&gt;"'), 'query is escaped');
	assert.ok(
		page.includes('<a href="http://en.wikipedia.org/wiki/Windows_NT_4.0">'),
		'result links stay inside the proxy'
	);
	assert.ok(page.includes('DuckDuckGo'), 'the page names where results came from');
});

test('fetchForGuest: Google search from a retro browser is answered from the DuckDuckGo HTML endpoint', async () => {
	const seen = [];
	const fetcher = async (req) => {
		seen.push(req);
		return {
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'text/html; charset=utf-8' },
			body: enc(DDG_FIXTURE),
		};
	};
	assert.equal(rp.googleSearchQuery('http://www.google.com/search?q=windows+nt+4.0'), 'windows nt 4.0');
	assert.equal(rp.googleSearchQuery('http://www.google.co.uk/search?q=a'), 'a');
	assert.equal(rp.googleSearchQuery('http://www.google.com/maps'), null);
	assert.equal(rp.googleSearchQuery('http://evilgoogle.com/search?q=a'), null);

	const resp = await rp.fetchForGuest(
		{
			method: 'GET',
			url: 'http://www.google.com/search?q=windows+nt+4.0&start=30',
			headers: { 'user-agent': IE4 },
		},
		fetcher
	);
	assert.equal(seen.length, 1);
	assert.ok(seen[0].url.startsWith('https://html.duckduckgo.com/html/?q=windows%20nt%204.0'));
	assert.ok(seen[0].url.includes('&s=30'));
	assert.equal(resp.status, 200);
	assert.equal(resp.headers['content-type'], 'text/html; charset=windows-1252');
	assert.ok(latin1(resp.body).includes('<ol start="31">'));

	const lucky = await rp.fetchForGuest(
		{
			method: 'GET',
			url: 'http://www.google.com/search?q=nt&btnI=I%27m+Feeling+Lucky',
			headers: { 'user-agent': IE4 },
		},
		fetcher
	);
	assert.equal(lucky.status, 302);
	assert.equal(lucky.headers.location, 'http://en.wikipedia.org/wiki/Windows_NT_4.0');
});

test('fetchForGuest: Google homepage for a retro browser needs no upstream fetch', async () => {
	let calls = 0;
	const resp = await rp.fetchForGuest(
		{ method: 'GET', url: 'http://www.google.com/', headers: { 'user-agent': IE2_NT } },
		async () => {
			calls++;
			throw new Error('unexpected fetch');
		}
	);
	assert.equal(calls, 0);
	const html = latin1(resp.body);
	assert.ok(html.includes('<img src="/images/logo.gif"'));
	assert.ok(html.includes('<form action="/search" method="GET">'));
});

test('fetchForGuest: http is upgraded to https, falls back to http, and Google gets a modern UA', async () => {
	const seen = [];
	const resp = await rp.fetchForGuest(
		{
			method: 'GET',
			url: 'http://plain.test/page',
			headers: { 'user-agent': IE4, 'proxy-connection': 'Keep-Alive' },
		},
		async (req) => {
			seen.push(req);
			if (req.url.startsWith('https://')) throw new Error('TLS handshake failed');
			return { status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' }, body: enc('hi') };
		}
	);
	assert.deepEqual(
		seen.map((r) => r.url),
		['https://plain.test/page', 'http://plain.test/page']
	);
	assert.equal(seen[0].headers['proxy-connection'], undefined);
	assert.equal(latin1(resp.body), 'hi');

	const google = [];
	await rp.fetchForGuest(
		{ method: 'GET', url: 'http://www.google.com/imghp?hl=en', headers: { 'user-agent': IE4 } },
		async (req) => {
			google.push(req);
			return { status: 200, statusText: 'OK', headers: { 'content-type': 'text/html' }, body: enc('<p>x</p>') };
		}
	);
	assert.equal(google[0].url, 'https://www.google.com/imghp?hl=en');
	assert.equal(
		google[0].headers['user-agent'],
		rp.MODERN_USER_AGENT,
		'Google answers old UAs with an upgrade notice'
	);
});

test('pre-CSS browsers: IE 2 gets <style> blocks removed, IE 4 keeps them', () => {
	assert.equal(rp.isPreCssUserAgent(IE2_NT), true);
	assert.equal(rp.isPreCssUserAgent('Mozilla/1.22 (compatible; MSIE 2.0d; Windows NT)'), true);
	assert.equal(rp.isPreCssUserAgent(IE4), false);
	assert.equal(rp.isPreCssUserAgent('Mozilla/3.01 (Win95; I)'), true);
	assert.equal(rp.isPreCssUserAgent('Mozilla/4.08 [en] (Win98; I)'), false);
	const html = '<html><head><style>body{font:16px system-ui}</style></head><body>Example</body></html>';
	const resp = { status: 200, statusText: 'OK', headers: { 'content-type': 'text/html; charset=utf-8' }, body: enc(html) };
	const ie2 = latin1(rp.transformResponse(resp, { requestUrl: 'http://example.com/', retro: true, preCss: true }).body);
	assert.ok(!ie2.includes('system-ui'));
	assert.ok(ie2.includes('Example'));
	const ie4 = latin1(rp.transformResponse(resp, { requestUrl: 'http://example.com/', retro: true }).body);
	assert.ok(ie4.includes('system-ui'));
});

test('google.com images for IE: apex canonicalization, protocol-relative URLs, lazy data-src, webp transcode, gzip, and 302', async () => {
	// 1. Bare google.com/ homepage injects <base href="http://www.google.com/"> so /images/logo.gif resolves to www.google.com
	const apexHome = await rp.fetchForGuest(
		{ method: 'GET', url: 'http://google.com/', headers: { 'user-agent': IE4 } },
		async () => {
			throw new Error('unexpected fetch');
		}
	);
	const apexHtml = latin1(apexHome.body);
	assert.ok(apexHtml.includes('<base href="http://www.google.com/">'));
	assert.ok(apexHtml.includes('<img src="/images/logo.gif"'));

	// 2. Direct bare google.com/images/logo.gif canonicalizes to www.google.com and strips webp/avif + accept-encoding
	const seenReqs = [];
	const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]);
	const logoResp = await rp.fetchForGuest(
		{
			method: 'GET',
			url: 'http://google.com/images/logo.gif',
			headers: {
				'user-agent': IE4,
				accept: 'image/avif, image/webp, image/apng, image/svg+xml, image/*, */*;q=0.8',
				'accept-encoding': 'gzip, deflate, br',
			},
		},
		async (req) => {
			seenReqs.push(req);
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'content-type': 'image/gif', 'content-encoding': 'gzip' },
				body: new Uint8Array(gzipSync(gifBytes)),
			};
		}
	);
	assert.equal(seenReqs[0].url, 'https://www.google.com/images/logo.gif');
	assert.equal(seenReqs[0].headers['accept-encoding'], undefined);
	assert.equal(seenReqs[0].headers['accept'].includes('image/webp'), false);
	assert.equal(seenReqs[0].headers['accept'].includes('image/avif'), false);
	assert.equal(seenReqs[0].headers['accept'].includes('image/svg+xml'), false);
	assert.equal(logoResp.headers['content-encoding'], undefined);
	assert.deepEqual(Array.from(logoResp.body), Array.from(gifBytes));

	// 3. HTML with protocol-relative //www.google.com and //encrypted-tbn0.gstatic.com + lazy data-src + srcset-only
	const googleHtml =
		'<html><body>' +
		'<img src="//www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png" loading="lazy">' +
		'<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://encrypted-tbn0.gstatic.com/images?q=tbn:abc">' +
		'<img srcset="//encrypted-tbn0.gstatic.com/thumb.webp 1x, //encrypted-tbn0.gstatic.com/thumb.jpg 2x">' +
		'<style>.bg{background:url(//www.google.com/images/bg.png)}</style>' +
		'</body></html>';
	const htmlOut = rp.transformResponse(
		{
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'text/html; charset=utf-8' },
			body: enc(googleHtml),
		},
		{ requestUrl: 'http://www.google.com/imghp', retro: true }
	);
	const outText = latin1(htmlOut.body);
	assert.ok(outText.includes('src="http://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png"'));
	assert.ok(outText.includes('src="http://encrypted-tbn0.gstatic.com/images?q=tbn:abc"'));
	assert.ok(outText.includes('src="http://encrypted-tbn0.gstatic.com/thumb.jpg"'));
	assert.ok(outText.includes('url(http://www.google.com/images/bg.png)'));
	assert.equal(outText.includes('loading='), false);

	// 4. Server returning image/webp from encrypted-tbn0.gstatic.com is transcoded to image/png for IE
	const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	let transcodedMime = null;
	const webpResp = await rp.fetchForGuest(
		{
			method: 'GET',
			url: 'http://encrypted-tbn0.gstatic.com/images?q=tbn:xyz',
			headers: { 'user-agent': 'Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 6.1; Trident/4.0)' },
		},
		async () => ({
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'image/webp' },
			body: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
		}),
		{
			imageTranscoder: async (_body, ct) => {
				transcodedMime = ct;
				return { body: fakePng, contentType: 'image/png' };
			},
		}
	);
	assert.equal(transcodedMime, 'image/webp');
	assert.equal(webpResp.headers['content-type'], 'image/png');
	assert.deepEqual(Array.from(webpResp.body), Array.from(fakePng));

	// 5. 302 redirect with protocol-relative or https Location rewrites cleanly to http://
	const redir = await rp.fetchForGuest(
		{ method: 'GET', url: 'http://www.google.com/imgres', headers: { 'user-agent': IE4 } },
		async () => ({
			status: 302,
			statusText: 'Found',
			headers: { location: '//encrypted-tbn0.gstatic.com/images?q=tbn:redir' },
			body: new Uint8Array(0),
		})
	);
	assert.equal(redir.status, 302);
	assert.equal(redir.headers.location, 'http://encrypted-tbn0.gstatic.com/images?q=tbn:redir');
});
