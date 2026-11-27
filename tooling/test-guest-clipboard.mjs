import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Keep this focused on selection ownership and parsing, without booting Dusk.
registerHooks({resolve(specifier, context, next) {
	if (specifier === './fsPromises') return {url:'data:text/javascript,export const resolvePath=p=>p',shortCircuit:true};
	if (specifier === './kernel') return {url:'data:text/javascript,export const getKernel=async()=>({})',shortCircuit:true};
	if (['./clipboardStore','./clipboardPage','./clipboardTransport'].includes(specifier)) return next(specifier+'.ts',context);
	return next(specifier,context);
}});
const { clipboardStore, selectionText, staticSelection } = await import('../src/dom/clipboardStore.ts');
const { clipboardTransport } = await import('../src/dom/clipboardTransport.ts');
const { guestClipboardGet, guestClipboardGetRevisioned, guestClipboardSet, guestClipboardClearIfOwned } = await import('../src/dom/guestClipboard.ts');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const filePeer = (offers, declared = true) => {
	let peer;
	peer = clipboardTransport.connect((message) => {
		if (message.type !== 'selection-request') return;
		const target = message.target;
		const data = target === 'TARGETS'
			? {type:'ATOM',format:32,bytes:new Uint8Array(),atoms:Object.keys(offers)}
			: target in offers ? selectionText(offers[target],target) : null;
		peer.receive({type:'selection-reply',request:message.request,data});
	});
	peer.receive({type:'selection-claim',selection:'CLIPBOARD',owner:1,timestamp:1,
		...(declared ? {targets:Object.keys(offers)} : {})});
	return peer;
};

test('remote GTK claims feed HTML file operations with GNOME cut metadata', async () => {
	const peer = filePeer({
		'text/uri-list':'file:///home/user/a%20b\r\nfile:///home/user/c\r\n',
		'x-special/gnome-copied-files':'cut\nfile:///home/user/a%20b\nfile:///home/user/c',
	},false);
	await tick();
	assert.deepEqual(guestClipboardGet(),{path:'/home/user/a b',paths:['/home/user/a b','/home/user/c'],cut:true});
	const claim = clipboardStore.current('CLIPBOARD');
	assert.ok(claim.owner.id.startsWith('gtk:'));
	peer.close();
	assert.equal(guestClipboardGet(),null);
});

test('plain text or unrelated claims invalidate old files without adopting remote URLs', async () => {
	const peer = filePeer({'text/uri-list':'# comment\r\nfile:///home/user/file\r\n'});
	await tick();
	assert.equal(guestClipboardGet()?.path,'/home/user/file');
	clipboardStore.claim('CLIPBOARD',staticSelection('system-clipboard',2,new Map([['text/plain',selectionText('file:///home/user/file')]])));
	assert.equal(guestClipboardGet(),null);
	const invalid = filePeer({'text/uri-list':'file://remote.example/home/user/a\r\n'});
	await tick();
	assert.equal(guestClipboardGet(),null);
	peer.close();
	invalid.close();
});

test('late remote URI responses cannot resurrect a replaced clipboard', async () => {
	let pending;
	const peer = clipboardTransport.connect((message) => {
		if (message.type === 'selection-request') pending = message;
	});
	peer.receive({type:'selection-claim',selection:'CLIPBOARD',owner:1,timestamp:1,targets:['text/uri-list']});
	assert.ok(pending);
	clipboardStore.claim('CLIPBOARD',staticSelection('system-clipboard',2,new Map([['text/plain',selectionText('new')]])));
	peer.receive({type:'selection-reply',request:pending.request,data:selectionText('file:///home/user/old','text/uri-list')});
	await tick();
	assert.equal(guestClipboardGet(),null);
	peer.close();
});


test('worker clipboard generation compare-clear cannot erase a newer selection', async()=>{
	guestClipboardSet({path:'/home/user/one',paths:['/home/user/one'],cut:true},true);
	const first=guestClipboardGetRevisioned();assert.equal(first.cut,true);
	guestClipboardSet({path:'/home/user/two',paths:['/home/user/two'],cut:true},true);
	const second=guestClipboardGetRevisioned();assert.notEqual(first.revision,second.revision);
	guestClipboardClearIfOwned(first.revision);assert.deepEqual(guestClipboardGetRevisioned(),second);
	guestClipboardClearIfOwned(second.revision);assert.equal(guestClipboardGetRevisioned(),null);
});

test('worker compare-clear does not clear a remote GTK owner', async()=>{
	const peer=filePeer({'x-special/gnome-copied-files':'cut\nfile:///home/user/remote'});
	await tick();const entry=guestClipboardGetRevisioned();assert.equal(entry.cut,true);
	guestClipboardClearIfOwned(entry.revision);assert.deepEqual(guestClipboardGetRevisioned(),entry);
	peer.close();assert.equal(guestClipboardGetRevisioned(),null);
});
