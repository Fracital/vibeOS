import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker, xfceAboutInfo, aboutWindow, docsUrl, docsUrlSlug } from '../main.worker.ts';
import { xfceContributors } from '../contributors.ts';
import { aboutDialog } from '../xfce4-about-dialog.ts';

test('upstream component, contributor and license data', () => {
	assert.equal(xfceAboutInfo.length, 11);
	assert.equal(xfceContributors.length, 7);
	assert.equal(xfceContributors.filter(group => group.contributors === null).length, 1);
	assert.deepEqual(aboutWindow, {title: 'About the Xfce Desktop Environment', width: 550, height: 600});
	assert.deepEqual(Object.keys(aboutDialog.licenses).sort(), ['BSD', 'GPL', 'LGPL']);
	assert.match(aboutDialog.licenses.GPL, /GNU GENERAL PUBLIC LICENSE/);
});

test('worker resolves icons, handles upstream URI actions, and unsubscribes', async () => {
	const lookups = [], messages = [], opened = [];
	let unsubscribed = false;
	const worker = await createWorker({services: {icons: {
		async lookup(name, size) { lookups.push([name, size]); return {url: '/icons/' + name}; },
		subscribe() { return () => { unsubscribed = true; }; },
	}, launcher: {async openUri(uri) { opened.push(uri); }}}, send(type, payload) { messages.push({type, payload}); }});
	await worker.receive({type: 'ready'});
	assert.equal(lookups.length, 14);
	assert.equal(messages[0].type, 'icons');
	assert.equal(messages[0].payload['xfce4-logo'], '/icons/xfce4-logo');
	const uri = docsUrl + 'xfwm4' + docsUrlSlug;
	await worker.receive({type: 'open-uri', payload: uri});
	await worker.receive({type: 'open-uri', payload: 'javascript:alert(1)'});
	await worker.receive({type: 'help'});
	assert.deepEqual(opened, [uri, 'https://docs.xfce.org/']);
	worker.dispose();
	assert.equal(unsubscribed, true);
});
