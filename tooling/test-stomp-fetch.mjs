// stompFetch () semantics (src/dom/stompFetch.ts) against a fake Stomp transport: what the
// review of 06b8756 found (an abort before the transport answers was ignored, an abort ended a
// body as if complete, the abort listener stayed, a 1xx answer threw a RangeError) and what
// the emulator's streamed disks need (206, headers, a streamed body).
//   node tooling/test-stomp-fetch.mjs
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';

const { transportFetch } = await import('../src/dom/stompFetch.ts');
// a case that waits forever (an abort nobody hears) fails instead of hanging the run
const test = (name, fn) => nodeTest(name, { timeout: 2000 }, fn);
const tick = () => new Promise((resolve) => setImmediate(resolve));

// a body that hands out CHUNKS one pull at a time and records its cancel
const source = (chunks, hold = false) => {
	const state = { cancelled: null, pulls: 0 };
	let release;
	const held = new Promise((resolve) => (release = resolve));
	const stream = new ReadableStream({
		async pull(controller) {
			state.pulls++;
			if (hold && state.pulls > 1) await held;
			const chunk = chunks.shift();
			if (chunk) controller.enqueue(new Uint8Array(chunk));
			else controller.close();
		},
		cancel(reason) {
			state.cancelled = reason ?? 'cancelled';
			release();
		},
	});
	return { stream, state, release: () => release() };
};
const answer = (status, body, headers = [['content-type', 'application/octet-stream']]) => ({ status, statusText: String(status), headers, body });
const transport = (reply) => {
	const calls = [];
	return { calls, link: async () => ({ request: async (...args) => { calls.push(args); return reply(); } }) };
};
// listeners on a signal: the leak the review found
const counted = () => {
	const controller = new AbortController();
	const signal = controller.signal;
	let live = 0;
	const add = signal.addEventListener.bind(signal);
	const remove = signal.removeEventListener.bind(signal);
	signal.addEventListener = (type, listener, options) => { if (type === 'abort') live++; add(type, listener, options); };
	signal.removeEventListener = (type, listener, options) => { if (type === 'abort') live--; remove(type, listener, options); };
	return { controller, signal, live: () => live };
};

test('a Range request comes back as the origin sent it', async () => {
	const body = source([[1, 2], [3]]);
	const fake = transport(() => answer(206, body.stream, [['content-range', 'bytes 0-2/10']]));
	const response = await transportFetch(fake.link, 'https://i.copy.sh/windows98/.img', { headers: { Range: 'bytes=0-2' } });
	assert.equal(response.status, 206);
	assert.equal(response.headers.get('content-range'), 'bytes 0-2/10');
	assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
	const [url, method, requestBody, headers, signal] = fake.calls[0];
	assert.equal(String(url), 'https://i.copy.sh/windows98/.img');
	assert.equal(method, 'GET');
	assert.equal(requestBody, null);
	assert.deepEqual(headers, [['Range', 'bytes=0-2']]);
	assert.equal(signal, undefined);
});

test('a signal aborted before the call rejects without asking the transport', async () => {
	const fake = transport(() => answer(200, null));
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(transportFetch(fake.link, 'https://example.com/', { signal: controller.signal }), { name: 'AbortError' });
	assert.equal(fake.calls.length, 0);
});

test('an abort while the transport is still starting rejects at once', async () => {
	let start;
	const link = () => new Promise((resolve) => (start = resolve));
	const { controller, signal, live } = counted();
	const pending = transportFetch(link, 'https://example.com/', { signal });
	controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	const body = source([[1]]);
	let asked = false;
	start({ request: async () => { asked = true; return answer(200, body.stream); } });
	await tick();
	assert.equal(asked, false, 'no request after the abort');
	assert.equal(live(), 0, 'no abort listener left');
});

test('an answer that arrives after the abort is cancelled', async () => {
	let reply;
	const link = async () => ({ request: () => new Promise((resolve) => (reply = resolve)) });
	const { controller, signal, live } = counted();
	const pending = transportFetch(link, 'https://example.com/', { signal });
	await tick();
	controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	const body = source([[1]]);
	reply(answer(200, body.stream));
	await tick();
	assert.ok(body.state.cancelled, 'the late body is cancelled');
	assert.equal(live(), 0, 'no abort listener left');
});

test('an abort while the body is read errors the read and cancels the source', async () => {
	const body = source([[1], [2]], true);
	const { controller, signal, live } = counted();
	const response = await transportFetch(transport(() => answer(200, body.stream)).link, 'https://example.com/', { signal });
	const reader = response.body.getReader();
	assert.deepEqual([...(await reader.read()).value], [1]);
	const next = reader.read();
	controller.abort();
	await assert.rejects(next, { name: 'AbortError' });
	await tick();
	assert.ok(body.state.cancelled, 'the source is cancelled');
	assert.equal(live(), 0, 'no abort listener left');
});

test('a body read to its end removes the abort listener', async () => {
	const body = source([[1], [2]]);
	const { signal, live } = counted();
	const response = await transportFetch(transport(() => answer(200, body.stream)).link, 'https://example.com/', { signal });
	assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2]);
	assert.equal(live(), 0);
});

test('a cancelled body cancels the source and removes the listener', async () => {
	const body = source([[1], [2]], true);
	const { signal, live } = counted();
	const response = await transportFetch(transport(() => answer(200, body.stream)).link, 'https://example.com/', { signal });
	await response.body.cancel('done');
	assert.equal(body.state.cancelled, 'done');
	assert.equal(live(), 0);
});

for (const status of [101, 103]) {
	test(`a ${status} answer is a TypeError, as fetch () gives no 1xx to script`, async () => {
		const body = source([[1]]);
		await assert.rejects(transportFetch(transport(() => answer(status, body.stream)).link, 'https://example.com/'), TypeError);
		assert.ok(body.state.cancelled, 'its body is cancelled');
	});
}

for (const status of [204, 205, 304]) {
	test(`a ${status} answer has a null body`, async () => {
		const body = source([[1]]);
		const response = await transportFetch(transport(() => answer(status, body.stream)).link, 'https://example.com/');
		assert.equal(response.status, status);
		assert.equal(response.body, null);
		assert.ok(body.state.cancelled, 'the dropped body is cancelled');
	});
}

test('an uninitialized page-hosted transport runs init() once before request()', async () => {
	let initCalls = 0;
	let requestCalls = 0;
	let finishInit;
	const linkObj = {
		ready: false,
		init() {
			initCalls++;
			return new Promise((resolve) => {
				finishInit = () => {
					linkObj.ready = true;
					resolve();
				};
			});
		},
		async request() {
			assert.equal(linkObj.ready, true, 'init() must finish before request()');
			requestCalls++;
			return answer(200, source([[42]]).stream);
		},
	};
	const first = transportFetch(async () => linkObj, 'https://i.copy.sh/win31.img');
	const second = transportFetch(async () => linkObj, 'https://i.copy.sh/win31.img');
	await tick();
	assert.equal(initCalls, 1, 'concurrent callers share one init()');
	assert.equal(requestCalls, 0, 'request() waits for init()');
	finishInit();
	const [r1, r2] = await Promise.all([first, second]);
	assert.equal(r1.status, 200);
	assert.equal(r2.status, 200);
	assert.equal(initCalls, 1);
	assert.equal(requestCalls, 2);
});

test('an abort while transport.init() is pending rejects without calling request()', async () => {
	let requested = false;
	let finishInit;
	const linkObj = {
		ready: false,
		init: () => new Promise((resolve) => {
			finishInit = () => {
				linkObj.ready = true;
				resolve();
			};
		}),
		request: async () => {
			requested = true;
			return answer(200, null);
		},
	};
	const { controller, signal, live } = counted();
	const pending = transportFetch(async () => linkObj, 'https://i.copy.sh/win31.img', { signal });
	await tick();
	controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	finishInit();
	await tick();
	assert.equal(requested, false);
	assert.equal(live(), 0, 'no abort listener left');
});
