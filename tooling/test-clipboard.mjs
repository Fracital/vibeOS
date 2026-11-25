import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Node strips the TS types; resolve the extensionless desktop imports as Astro does.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (['./clipboardStore', './clipboardTransport'].includes(specifier)) return nextResolve(specifier + '.ts', context);
		return nextResolve(specifier, context);
	},
});
const { ClipboardStore, staticSelection, selectionText, readSelectionText } = await import('../src/dom/clipboardStore.ts');
const { ClipboardPage } = await import('../src/dom/clipboardPage.ts');
const offer = (store, selection, id, text) =>
	store.claim(selection, staticSelection(id, 1234, new Map([['text/plain', selectionText(text, 'text/plain')]])));

test('primary and clipboard are independent, including empty text', async () => {
	const store = new ClipboardStore();
	offer(store, 'PRIMARY', 'first', 'primary');
	offer(store, 'CLIPBOARD', 'second', '');
	assert.equal(await readSelectionText(store), '');
	assert.equal(await readSelectionText(store, 'PRIMARY'), 'primary');
	assert.equal(store.release('CLIPBOARD', 'first'), false);
	store.releaseOwner('second');
	assert.equal(await readSelectionText(store), null);
	assert.equal(await readSelectionText(store, 'PRIMARY'), 'primary');
});

test('selection targets and timestamp use portable atoms and 32-bit values', async () => {
	const store = new ClipboardStore();
	offer(store, 'CLIPBOARD', 'first', 'unicode: \u00e9');
	const targets = await store.convert('CLIPBOARD', 'TARGETS');
	assert.equal(targets.type, 'ATOM');
	assert.equal(targets.format, 32);
	assert.deepEqual(targets.atoms, ['TARGETS', 'TIMESTAMP', 'text/plain', 'UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8']);
	const stamp = await store.convert('CLIPBOARD', 'TIMESTAMP');
	assert.equal(new DataView(stamp.bytes.buffer).getUint32(0, true), 1234);
	assert.equal(await readSelectionText(store), 'unicode: \u00e9');
});

test('old owners receive clear and in-flight replies cannot replace a new owner', async () => {
	const store = new ClipboardStore();
	let resolve;
	const cleared = [];
	const old = store.claim('CLIPBOARD', {
		id: 'gtk:1', timestamp: 1, targets: ['UTF8_STRING'],
		convert: () => new Promise((done) => { resolve = done; }),
		clear: (selection) => cleared.push(selection),
	});
	const pending = store.convert('CLIPBOARD', 'UTF8_STRING');
	offer(store, 'CLIPBOARD', 'gtk:2', 'new');
	resolve(selectionText('old'));
	assert.equal(await pending, null);
	assert.deepEqual(cleared, ['CLIPBOARD']);
	assert.equal(store.release('CLIPBOARD', 'gtk:1', old.generation), false);
	assert.equal(await readSelectionText(store), 'new');
});

test('PNG is copied as bytes and URI lists become text paths', async () => {
	const store = new ClipboardStore();
	const bytes = new Uint8Array([137, 80, 78, 71]);
	store.claim('CLIPBOARD', staticSelection('gtk:thunar', 1, new Map([
		['image/png', { type: 'image/png', format: 8, bytes }],
		['text/uri-list', selectionText('file:///home/a%20b\r\n# comment\r\nfile:///tmp/c\r\n', 'text/uri-list')],
	])));
	bytes[0] = 0;
	const png = await store.convert('CLIPBOARD', 'image/png');
	assert.deepEqual([...png.bytes], [137, 80, 78, 71]);
	png.bytes[0] = 0;
	assert.equal((await store.convert('CLIPBOARD', 'image/png')).bytes[0], 137);
	assert.equal(await readSelectionText(store), '/home/a b\n/tmp/c');
});

test('DOM paste imports text and system read failures preserve the shared store', async () => {
	const store = new ClipboardStore();
	const page = new ClipboardPage(store, () => ({
		read: async () => { throw Error('denied'); },
		writeText: async () => { throw Error('denied'); },
	}));
	assert.equal(await page.copyText('internal'), false);
	assert.equal(await page.pasteText(), 'internal');
	assert.equal(await page.importPaste({ types: ['text/plain'], getData: () => 'external', files: [] }), true);
	assert.equal(await readSelectionText(store), 'external');
});

test('a delayed system read cannot overwrite a newer copy', async () => {
	const store = new ClipboardStore();
	let resolve;
	const page = new ClipboardPage(store, () => ({ readText: () => new Promise((done) => { resolve = done; }) }));
	const pending = page.importSystem();
	offer(store, 'CLIPBOARD', 'gtk:new', 'new');
	resolve('old');
	assert.equal(await pending, false);
	assert.equal(await readSelectionText(store), 'new');
});

test('browser write selects the MIME type after the GTK claim', async () => {
	const store = new ClipboardStore();
	const original = globalThis.ClipboardItem;
	globalThis.ClipboardItem = class {
		constructor(items) { this.items = items; }
	};
	try {
		let started = false;
		let output;
		const page = new ClipboardPage(store, () => ({
			async write(items) {
				started = true;
				output = await (await items[0].items['text/plain']).text();
			},
		}));
		const writing = page.armTextCopy();
		assert.equal(started, false);
		offer(store, 'PRIMARY', 'gtk:other', 'not copied');
		offer(store, 'CLIPBOARD', 'gtk:1', 'copied');
		assert.equal(await writing, true);
		assert.equal(started, true);
		assert.equal(output, 'copied');
	} finally {
		if (original === undefined) delete globalThis.ClipboardItem;
		else globalThis.ClipboardItem = original;
	}
});

const { ClipboardTransport } = await import('../src/dom/clipboardTransport.ts');

test('transport routes conversion across clients and isolates request IDs', async () => {
	const store = new ClipboardStore();
	const transport = new ClipboardTransport(store);
	const sourceMessages = [];
	const destinationMessages = [];
	const source = transport.connect((message) => sourceMessages.push(message));
	const destination = transport.connect((message) => destinationMessages.push(message));
	source.receive({ type: 'selection-claim', selection: 'CLIPBOARD', owner: 7, timestamp: 1, targets: ['UTF8_STRING'] });
	destination.receive({ type: 'selection-convert', selection: 'CLIPBOARD', target: 'UTF8_STRING', request: 42 });
	const request = sourceMessages.shift();
	assert.equal(request.type, 'selection-request');
	assert.equal(request.owner, 7);
	destination.receive({ type: 'selection-reply', request: request.request, data: selectionText('spoofed') });
	source.receive({ type: 'selection-reply', request: request.request, data: selectionText('from GTK') });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(destinationMessages[0].type, 'selection-result');
	assert.equal(destinationMessages[0].request, 42);
	assert.equal(new TextDecoder().decode(destinationMessages[0].data.bytes), 'from GTK');
	source.close();
	destination.close();
	assert.equal(store.current('CLIPBOARD'), null);
});

test('transport cancels old conversions and notifies replaced owners', async () => {
	const store = new ClipboardStore();
	const transport = new ClipboardTransport(store);
	const messages = [];
	const source = transport.connect((message) => messages.push(message));
	const other = transport.connect(() => {});
	source.receive({ type: 'selection-claim', selection: 'PRIMARY', owner: 1, timestamp: 1, targets: ['UTF8_STRING'] });
	const pending = store.convert('PRIMARY', 'UTF8_STRING');
	other.receive({ type: 'selection-claim', selection: 'PRIMARY', owner: 1, timestamp: 2, targets: ['UTF8_STRING'] });
	assert.equal(await pending, null);
	assert.deepEqual(messages.map((message) => message.type), ['selection-request', 'selection-clear']);
	assert.equal(messages[1].owner, 1);
	source.receive({ type: 'selection-release', selection: 'PRIMARY', owner: 1 });
	assert.ok(store.current('PRIMARY'));
	other.close();
	assert.equal(store.current('PRIMARY'), null);
});

test('transport times out missing owner replies', async () => {
	const store = new ClipboardStore();
	const transport = new ClipboardTransport(store, 10);
	const source = transport.connect(() => {});
	source.receive({ type: 'selection-claim', selection: 'CLIPBOARD', owner: 1, timestamp: 1, targets: ['UTF8_STRING'] });
	assert.equal(await store.convert('CLIPBOARD', 'UTF8_STRING'), null);
	source.close();
});

test('guest file copy offers URI and cut metadata without losing ownership on system readback', async () => {
	const store = new ClipboardStore();
	let system = '';
	const page = new ClipboardPage(store, () => ({
		writeText: async (text) => { system = text; },
		readText: async () => system,
	}));
	page.rememberFiles(['/home/user/a b.txt', '/home/user/#c'], true, true);
	await Promise.resolve();
	assert.equal(system, '/home/user/a b.txt\n/home/user/#c');
	const claim = store.current('CLIPBOARD');
	assert.equal(await page.pasteText(), system);
	assert.equal(store.current('CLIPBOARD'), claim);
	const data = await store.convert('CLIPBOARD', 'x-special/gnome-copied-files');
	assert.equal(new TextDecoder().decode(data.bytes), 'cut\nfile:///home/user/a%20b.txt\nfile:///home/user/%23c');
	system = 'external';
	assert.equal(await page.pasteText(), 'external');
	assert.notEqual(store.current('CLIPBOARD'), claim);
});

test('remote owners without declared targets answer TARGETS through conversion', async () => {
	const store = new ClipboardStore();
	store.claim('CLIPBOARD', {
		id: 'gtk:1:1',
		timestamp: 20,
		async convert(target) {
			return target === 'TARGETS' ? { type: 'ATOM', format: 32, bytes: new Uint8Array(), atoms: ['UTF8_STRING'] } : null;
		},
	});
	assert.deepEqual((await store.convert('CLIPBOARD', 'TARGETS')).atoms, ['UTF8_STRING']);
});

test('image-only keyboard copy chooses PNG without an empty or rejected text format', async () => {
	const store = new ClipboardStore();
	const original = globalThis.ClipboardItem;
	globalThis.ClipboardItem = class { constructor(items) { this.items = items; } };
	try {
		const published = [];
		const page = new ClipboardPage(store, () => ({
			async write(items) {
				for (const [type, data] of Object.entries(items[0].items)) {
					published.push([type, Array.from(new Uint8Array(await (await data).arrayBuffer()))]);
				}
			},
		}));
		page.observeGtkClaims();
		page.noteGtkGesture();
		const pending = page.armTextCopy();
		store.claim('CLIPBOARD', {
			id: 'gtk:1:1', timestamp: 1,
			async convert(target) {
				if (target === 'TARGETS') return {type:'ATOM',format:32,bytes:new Uint8Array(),atoms:['image/png']};
				return target === 'image/png' ? {type:target,format:8,bytes:new Uint8Array([137,80,78,71])} : null;
			},
		});
		assert.equal(await pending, true);
		assert.deepEqual(published, [['image/png',[137,80,78,71]]]);
	} finally {
		if (original === undefined) delete globalThis.ClipboardItem;
		else globalThis.ClipboardItem = original;
	}
});
