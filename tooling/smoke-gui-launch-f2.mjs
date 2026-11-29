// Native GUI launch path regression, including Firefox DPR2 and the wasm opt-out.
// Run under the shared browser slot and private Xvfb. Does not mutate the guest FS.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9673);
const program = process.env.VIBEOS_GUI_PROGRAM ?? 'mousepad';
const flag = process.env.VIBEOS_GUI_FLAG ?? 'native-mousepad';
const scale = Number(process.env.VIBEOS_SCALE ?? 2);
const holdIdentity = process.env.VIBEOS_IDENTITY_HOLD === '1';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const profile = await mkdtemp(join(tmpdir(), 'vibeos-f2-gui-launch-'));
await writeFile(join(profile, 'user.js'), `user_pref("layout.css.devPixelsPerPx", "${scale}.0");\n`);
const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', [
	'--no-remote', '--profile', profile, '--width=1280', '--height=800',
	`--remote-debugging-port=${port}`, '--remote-allow-hosts=127.0.0.1', 'about:blank',
], { stdio: 'ignore' });
let socket;
const seen = [];
try {
	for (let index = 0; index < 180 && !socket; index++) {
		try {
			const candidate = new WebSocket(`ws://127.0.0.1:${port}/session`);
			await new Promise((resolve, reject) => {
				candidate.addEventListener('open', resolve, { once: true });
				candidate.addEventListener('error', reject, { once: true });
			});
			socket = candidate;
		} catch { await wait(150); }
	}
	assert.ok(socket, 'Firefox BiDi endpoint did not open');
	let serial = 0;
	const pending = new Map();
	socket.addEventListener('message', event => {
		const message = JSON.parse(event.data);
		if (message.method === 'log.entryAdded') {
			if (message.params?.level === 'error') seen.push(message.params.text);
			return;
		}
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		clearTimeout(request.timer);
		if (message.type === 'error') request.reject(Error(`${message.error}: ${message.message}`));
		else request.resolve(message.result);
	});
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const id = ++serial;
		const timer = setTimeout(() => { pending.delete(id); reject(Error(`BiDi ${method} timed out`)); }, 120000);
		pending.set(id, { resolve, reject, timer });
		socket.send(JSON.stringify({ id, method, params }));
	});
	await send('session.new', { capabilities: {} });
	await send('session.subscribe', { events: ['log.entryAdded'] });
	const context = (await send('browsingContext.getTree')).contexts[0].context;
	const evaluate = async expression => {
		const response = await send('script.evaluate', {
			expression: `Promise.resolve(${expression}).then(result=>JSON.stringify(result))`,
			target: { context }, awaitPromise: true,
		});
		if (response.type === 'exception') throw Error(response.exceptionDetails.text);
		return JSON.parse(response.result.value ?? 'null');
	};
	const poll = async (label, read, predicate = Boolean, duration = 90000) => {
		const until = Date.now() + duration;
		let value;
		while (Date.now() < until) {
			value = await read().catch(error => ({ error: String(error) }));
			if (predicate(value)) return value;
			await wait(200);
		}
		throw Error(`${label} timed out: ${JSON.stringify(value)}; browser errors ${JSON.stringify(seen.slice(-5))}`);
	};
	const frame = 'document.querySelector("iframe.vo-native-session-frame")';
	for (const enabled of [true, false]) {
		const url = new URL(base);
		url.searchParams.set(flag, enabled ? '1' : '0');
		await send('browsingContext.navigate', { context, url: url.href, wait: 'none' });
		await poll('session ready', () => evaluate(`Boolean(${frame}?.contentWindow?.vibeosSession?.ready)`));
		await poll('session promise', () => evaluate(`(async()=>{const s=${frame}?.contentWindow?.vibeosSession;try{await s.ready;return true;}catch(e){return {error:String(e)}}})()`), value => value === true || value?.error);
		if (enabled && holdIdentity) {
			const injected = await evaluate(`(()=>{
				const shell=window.vibeosNativeShell;
				if(!shell?.resolveWindowIdentity)return false;
				const original=shell.resolveWindowIdentity.bind(shell);
				window.__f2HoldIdentity={resolve:()=>{},count:0,finished:false};
				shell.resolveWindowIdentity=async request=>{
					window.__f2HoldIdentity.count++;
					await new Promise(resolve=>{window.__f2HoldIdentity.resolve=resolve;});
					const identity=await original(request);
					window.__f2HoldIdentity.finished=true;
					return {...identity,desktopId:'org.example.f2-identity-probe'};
				};
				return true;
			})()`);
			assert.equal(injected, true, 'window identity lookup hook unavailable');
		}
		const before = await evaluate(`(()=>({
			frame:!!${frame},
			state:document.getElementById('vibeos-root')?.dataset.nativeShell,
			messages:[...document.querySelectorAll('.vo-native-gtk-message')].map(e=>e.textContent),
			log:[...(${frame}?.contentWindow?.vibeosGtkLog??[])].map(String).slice(-10),
		}))()`);
		console.log('BEFORE LAUNCH ' + JSON.stringify({ enabled, before }));
		const result = await evaluate(`(async()=>{
			const f=${frame};if(!f)return {missing:true};const s=f.contentWindow.vibeosSession;
			const launch=async()=>{
				if(s.replacesNative(${JSON.stringify(program)}))return await s.launchNative([${JSON.stringify(program)}]);
				return s.spawn([${JSON.stringify(program)}],{nativeOnly:true}).pid;
			};
			try{
				const launched=${holdIdentity ? "await Promise.race([launch(),new Promise(resolve=>setTimeout(()=>resolve('identity-lookup-blocked-openView'),10000))])" : 'await launch()'};
				return {replacement:s.replacesNative(${JSON.stringify(program)}),launch:launched};
			}
			catch(error){return {replacement:s.replacesNative(${JSON.stringify(program)}),error:String(error?.stack||error)};}
		})()`);
		const held = holdIdentity && enabled ? await evaluate('({calls:window.__f2HoldIdentity?.count??0})') : null;
		const windows = enabled&&result.launch===true
			? await poll('native GUI window mapped',()=>evaluate(`[...document.querySelectorAll('.vo-window')].map(e=>({app:e.dataset.appId,title:e.querySelector('.vo-window-title')?.textContent}))`),list=>list?.some(window=>window.app==='native-'+flag.slice('native-'.length)),30000)
			: await evaluate(`[...document.querySelectorAll('.vo-window')].map(e=>({app:e.dataset.appId,title:e.querySelector('.vo-window-title')?.textContent}))`);
		const logs = await evaluate(`[...(${frame}?.contentWindow?.vibeosGtkLog??[])].map(String).filter(s=>/FAIL|Error|fail/i.test(s)).slice(-10)`);
		console.log(JSON.stringify({ browser: 'firefox', scale, flag, enabled, program, result, held, windows, logs, browserErrors: seen.slice(-10) }));
		if (enabled) {
			assert.equal(result.replacement, true, 'native port not enabled');
			assert.equal(result.error, undefined, 'GUI launchNative threw');
			assert.equal(result.launch, true, 'GUI launchNative did not succeed');
			if (holdIdentity) {
				assert.ok(held.calls >= 1, 'no window identity resolution intercepted');
				assert.ok(windows.some(window => window.app === 'native-' + flag.slice('native-'.length)), 'GUI window did not map while identity is still unresolved');
				assert.equal(await evaluate('window.__f2HoldIdentity.finished'),false,'identity was not pending when native window mapped');
				await evaluate('(()=>{window.__f2HoldIdentity.resolve();return true;})()');
				const corrected=await poll('late WM identity',async()=>evaluate(`({
					finished:window.__f2HoldIdentity.finished,
					identity:document.querySelector(${JSON.stringify('.vo-window[data-app-id="native-'+flag.slice('native-'.length)+'"]')})?.dataset.desktopId,
				})`),value=>value?.finished&&value.identity==='org.example.f2-identity-probe',15000);
				console.log('PASS late identity updated same live WM frame ' + JSON.stringify(corrected));
			}
		} else {
			assert.equal(result.replacement, false, 'opt-out still registered');
			assert.ok(Number.isInteger(result.launch) && result.launch > 0, 'opt-out guest process did not launch');
		}
	}
	console.log('PASS GUI launch and opt-out differential in Firefox DPR' + scale);
} finally {
	socket?.close();
	if (child.exitCode === null && child.signalCode === null) {
		const done = new Promise(resolve => child.once('exit', resolve));
		child.kill('SIGTERM');
		await Promise.race([done, wait(3000)]);
		if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
	}
	await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}
