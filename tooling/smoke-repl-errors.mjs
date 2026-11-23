// Browser PTY regression for Node module access, clean errors, and REPL history.
// Uses a disposable Chromium CDP tab and never writes to the guest filesystem.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
let page;
let socket;
let nextId = 0;
const pending = new Map();
const browserErrors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, 35000);
		pending.set(id, {
			resolve: (result) => {
				clearTimeout(timeout);
				resolve(result);
			},
			reject: (error) => {
				clearTimeout(timeout);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitFor = async (expression, test, label) => {
	for (let attempt = 0; attempt < 120; attempt++) {
		const value = await evaluate(expression);
		if (test(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw Error('Timed out waiting for ' + label);
};
try {
	const created = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Could not create disposable CDP browser tab');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			browserErrors.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		if (!message.id) return;
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', { url: origin });
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'vibeOS boot');
	await evaluate(`(async()=>{
		const k=await(await import('/src/dom/kernel.ts')).getKernel();
		const process=await k.spawn('/bin/vibe-repl',[]);
		const decoder=new TextDecoder();
		const state={pid:process.pid,stdout:'',stderr:'',exited:false,exitCode:null,process};
		window.__replSmoke=state;
		const consume=async(stream,key)=>{
			const reader=stream.getReader();
			try{for(;;){const {done,value}=await reader.read();if(done)break;if(value)state[key]+=decoder.decode(value);}}
			finally{reader.releaseLock();}
		};
		void consume(process.stdout,'stdout');
		void consume(process.stderr,'stderr');
		void process.exit.then(code=>{state.exited=true;state.exitCode=code;});
		return {pid:process.pid};
	})()`);
	const snapshot = () =>
		evaluate(
			'({output:window.__replSmoke?.stdout,errors:window.__replSmoke?.stderr,exited:window.__replSmoke?.exited,exitCode:window.__replSmoke?.exitCode})'
		);
	const write = async (input) =>
		evaluate(`(async()=>{
		const state=window.__replSmoke;
		const bytes=new TextEncoder().encode(${JSON.stringify(input)}+'\\n');
		if(state.process.master)state.process.master.masterWrite(bytes);
		else await state.process.stdin.write(bytes);
		return true;
	})()`);
	const writeRaw = async (input) =>
		evaluate(`(async()=>{
			const state=window.__replSmoke;
			const bytes=new TextEncoder().encode(${JSON.stringify(input)});
			if(state.process.master)state.process.master.masterWrite(bytes);
			else await state.process.stdin.write(bytes);
			return true;
		})()`);
	await waitFor('window.__replSmoke?.stdout?.includes("> ")', Boolean, 'REPL prompt');
	const inputs = [
		{ name: 'fs identifier', command: 'fs', expect: /readFile|writeFile|object/i },
		{ name: 'util format', command: 'util.format("%s %d","ok",42)', expect: /ok 42/ },
		{ name: 'require fs', command: 'require("node:fs")', expect: /readFile|writeFile|object/i },
		{
			name: 'import promises',
			command: 'import("node:fs/promises").then(m => typeof m.readFile)',
			expect: /function/,
		},
		{ name: 'literal import text', command: '"import("', expect: /'import\('/ },
		{ name: 'object property text', command: '({text:"import("}).text', expect: /'import\('/ },
		{ name: 'template literal text', command: '`import(`', expect: /'import\('/ },
		{ name: 'template interpolation text', command: '`value: ${"import("}`', expect: /value: import\(/ },
		{ name: 'regular expression literal', command: '/import\\(/.test("import(")', expect: /true/ },
		{ name: 'object import method', command: '({import:()=>"safe"}).import()', expect: /'safe'/ },
		{ name: 'fs promises', command: 'typeof fs.promises.readFile', expect: /function/ },
		{ name: 'undefined reference', command: 'missingVibeOSVariable', expect: /ReferenceError|not defined/i },
		{ name: 'syntax error', command: 'const = ;', expect: /SyntaxError|Unexpected|unexpected/i },
		{ name: 'after errors', command: '2+2', expect: /4/ },
		{ name: 'help', command: '.help', expect: /\.exit|\.help/i },
	];
	const failures = [];
	let current = await snapshot();
	for (const item of inputs) {
		const offset = current.output.length;
		const stderrOffset = current.errors.length;
		await write(item.command);
		try {
			current = await waitFor(
				'({output:window.__replSmoke?.stdout,errors:window.__replSmoke?.stderr,exited:window.__replSmoke?.exited})',
				(value) => value?.output?.slice(offset).includes('> ') || value?.exited,
				'REPL response to ' + item.name
			);
		} catch (error) {
			console.log('REPL_TIMEOUT', JSON.stringify(await snapshot()));
			throw error;
		}
		const response = current.output.slice(offset);
		const error = current.errors.slice(stderrOffset);
		const clean = (response + '\n' + error).replace(/\x1b\[[\d;]*m/g, '');
		console.log(
			'REPL_CASE',
			JSON.stringify({ name: item.name, input: item.command, output: clean.slice(0, 1200), length: clean.length })
		);
		try {
			assert.equal(current.exited, false, 'REPL exited on ' + item.name);
			assert.doesNotMatch(
				clean,
				/native-loader|\/dusk\/assets\/|\beval at\b|@https?:\/\/|eval line \d+/i,
				'Internal worker loader stack disclosed by ' + item.name
			);
			assert.match(clean, item.expect, 'Unexpected REPL output for ' + item.name);
		} catch (failure) {
			failures.push({ case: item.name, reason: failure.message });
			console.error('REPL_FAILURE', JSON.stringify(failures.at(-1)));
		}
		if (current.exited) break;
	}
	await write('.exit');
	let exit;
	try {
		exit = await waitFor(
			'({exited:window.__replSmoke?.exited,exitCode:window.__replSmoke?.exitCode})',
			(v) => v?.exited,
			'REPL exit'
		);
		assert.equal(exit.exitCode, 0, 'Unexpected REPL exit code');
	} catch (failure) {
		failures.push({ case: 'exit', reason: failure.message });
		console.error('REPL_FAILURE', JSON.stringify(failures.at(-1)));
		console.error('REPL_EXIT_DIAGNOSTIC', JSON.stringify(await snapshot()).slice(-3600));
	}
	// Use a fresh PTY for history, so an unsupported escape cannot hide exit results.
	await evaluate(`(async()=>{
			const k=await(await import('/src/dom/kernel.ts')).getKernel();
			const process=await k.spawn('/bin/vibe-repl',[]);
			const decoder=new TextDecoder();
			const state={pid:process.pid,stdout:'',stderr:'',exited:false,exitCode:null,process};
			window.__replSmoke=state;
			const consume=async(stream,key)=>{
				const reader=stream.getReader();
				try{for(;;){const {done,value}=await reader.read();if(done)break;if(value)state[key]+=decoder.decode(value);}}
				finally{reader.releaseLock();}
			};
			void consume(process.stdout,'stdout');
			void consume(process.stderr,'stderr');
			void process.exit.then(code=>{state.exited=true;state.exitCode=code;});
			return {pid:process.pid};
		})()`);
	await waitFor('window.__replSmoke?.stdout?.includes("> ")', Boolean, 'history REPL prompt');
	await write('21+21');
	await waitFor('window.__replSmoke?.stdout?.includes("42")', Boolean, 'history seed');
	current = await snapshot();
	// The up arrow must recall the last command, and Enter must execute it again.
	const historyOffset = current.output.length;
	await writeRaw('\u001b[A\r');
	try {
		current = await waitFor(
			'({output:window.__replSmoke?.stdout,exited:window.__replSmoke?.exited})',
			(value) => value?.output?.slice(historyOffset).includes('> ') || value?.exited,
			'history replay'
		);
	} catch (failure) {
		failures.push({ case: 'history replay', reason: failure.message });
		console.error('REPL_FAILURE', JSON.stringify(failures.at(-1)));
		current = await snapshot();
	}
	const historyOutput = current.output.slice(historyOffset);
	console.log('REPL_HISTORY', JSON.stringify({ output: historyOutput.slice(0, 1200) }));
	try {
		assert.match(historyOutput, /42/, 'Up arrow did not replay the previous 21+21 command');
		assert.doesNotMatch(
			historyOutput,
			/native-loader|\/dusk\/assets\/|@https?:\/\//i,
			'Internal stack disclosed during history'
		);
		assert.equal(current.exited, false, 'REPL exited during history replay');
	} catch (failure) {
		failures.push({ case: 'history replay', reason: failure.message });
		console.error('REPL_FAILURE', JSON.stringify(failures.at(-1)));
	}
	if (browserErrors.length) failures.push({ case: 'browser exceptions', reason: JSON.stringify(browserErrors) });
	console.log(
		'REPL_SUMMARY',
		JSON.stringify({
			cases: inputs.length,
			exitCode: exit?.exitCode ?? null,
			browserErrors: browserErrors.length,
			failures,
		})
	);
	assert.deepEqual(failures, [], 'REPL regression failures');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			await evaluate('window.__replSmoke?.process?.kill();true');
		} catch {}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}
