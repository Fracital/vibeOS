import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const gp = await import('./guestHttpProxy.ts');

const enc = (s) => new TextEncoder().encode(s);
const latin1 = (b) => new TextDecoder('latin1').decode(b);
const IE2 = 'Mozilla/1.22 (compatible; MSIE 2.0d; Windows NT)';

test('parseGuestHttpRequest: waits for the header end and the body', () => {
	assert.equal(gp.parseGuestHttpRequest(enc('GET / HTTP/1.0\r\nUser-Agent: x\r\n')), null);
	const req = gp.parseGuestHttpRequest(enc(`GET / HTTP/1.0\r\nUser-Agent: ${IE2}\r\n\r\n`));
	assert.equal(req.method, 'GET');
	assert.equal(req.version, '1.0');
	assert.equal(req.headers['user-agent'], IE2);
	assert.equal(gp.parseGuestHttpRequest(enc('POST /f HTTP/1.1\r\nContent-Length: 4\r\n\r\nab')), null);
	assert.equal(latin1(gp.parseGuestHttpRequest(enc('POST /f HTTP/1.1\r\nContent-Length: 4\r\n\r\nabcd')).body), 'abcd');
	assert.throws(() => gp.parseGuestHttpRequest(enc('garbage\r\n\r\n')));
});

test('guestRequestUrl: IE 2 sends no Host header, so the connected name fills in', () => {
	const req = gp.parseGuestHttpRequest(enc('GET /search?q=a HTTP/1.0\r\n\r\n'));
	assert.equal(gp.guestRequestUrl(req, 'www.google.com', 80), 'http://www.google.com/search?q=a');
	assert.equal(gp.guestRequestUrl(req, 'host', 8000), 'http://host:8000/search?q=a');
	const proxied = gp.parseGuestHttpRequest(enc('GET http://example.com/ HTTP/1.0\r\n\r\n'));
	assert.equal(gp.guestRequestUrl(proxied, '10.0.2.2', 8080), 'http://example.com/');
});

test('buildGuestHttpResponse: client version, Content-Length, http:// redirects, no encoding headers', () => {
	const out = latin1(
		gp.buildGuestHttpResponse(
			{
				status: 301,
				statusText: 'Moved',
				headers: { location: 'https://example.com/a', 'content-encoding': 'gzip', 'transfer-encoding': 'chunked' },
				body: enc('hi'),
			},
			'1.0',
		),
	);
	assert.ok(out.startsWith('HTTP/1.0 301 Moved\r\n'));
	assert.ok(out.includes('location: http://example.com/a\r\n'));
	assert.ok(out.includes('Content-Length: 2\r\n'));
	assert.ok(!/content-encoding|transfer-encoding/i.test(out));
	assert.ok(out.endsWith('\r\n\r\nhi'));
});

test('openGuestHttpStream: one request, one response, then close', async () => {
	const seen = [];
	const fetcher = async (req) => {
		seen.push(req.url);
		return { status: 200, statusText: 'OK', headers: { 'content-type': 'text/html' }, body: enc('<p>ok</p>') };
	};
	const s = gp.openGuestHttpStream('example.com', 80, fetcher);
	s.send(enc(`GET / HTTP/1.0\r\nUser-Agent: ${IE2}\r\n\r\n`));
	for (let i = 0; i < 50 && !s.closed; i++) await new Promise((r) => setTimeout(r, 2));
	const reply = latin1(s.read(65536));
	assert.deepEqual(seen, ['https://example.com/']);
	assert.ok(reply.startsWith('HTTP/1.0 200 OK\r\n'));
	assert.ok(reply.includes('<p>ok</p>'));
	assert.equal(s.closed, true);
});
