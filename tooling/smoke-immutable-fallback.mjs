// Check that the native session still starts from the unversioned directory
// when /native/session.json is absent. Serve a protected full build with that
// file temporarily omitted using check-production.mjs --serve, on a dedicated
// local port. Run with explicit VIBEOS_TEST_URL and VIBEOS_CDP_PORT.
import assert from 'node:assert/strict';
import {launchBrowser, openPage} from './cdp-browser.mjs';

const origin = process.env.VIBEOS_TEST_URL;
const port = Number(process.env.VIBEOS_CDP_PORT);
assert.ok(origin && Number.isInteger(port) && port > 0 && port !== 9357, 'Set a test URL and dedicated CDP port');
const pointer = await fetch(new URL('native/session.json', origin));
assert.ok(!pointer.ok || !(pointer.headers.get('content-type') ?? '').includes('json'), 'The session pointer must be missing');
await assert.rejects(fetch('http://127.0.0.1:' + port + '/json/version'), 'CDP port must be free');
const browser = await launchBrowser(port, 'immutable-fallback');
try {
	const page = await openPage(browser.endpoint);
	try {
		await page.goto(origin);
		const frame = await page.waitFor(`(() => {
			const frame = document.querySelector('iframe.vo-native-session-frame');
			if(window.vibeosNativeShell?.state() !== 'native' || !frame?.contentWindow.vibeosSession)return null;
			return new URL(frame.src).pathname;
		})()`, 'native fallback takeover', 120000, value => typeof value === 'string' && value.startsWith('/native/'));
		assert.equal(frame, '/native/session/index.html');
		assert.deepEqual(page.errors, []);
		console.log('PASS missing session.json: native takeover from ' + frame);
	} finally {
		await page.close();
	}
} finally {
	await browser.close();
}
