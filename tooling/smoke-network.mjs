import assert from 'node:assert/strict';

// Read-only remote HTTP requests. Local mutations are confined to the test folder.
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const dir = '/home/user/workspace/vibeos-network-smoke';
const repo = 'https://github.com/octocat/Hello-World.git';
const page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'})).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.addEventListener('open', resolve, {once: true});
	ws.addEventListener('error', reject, {once: true});
});
const pending = new Map();
const exceptions = [];
let nextId = 0;
ws.addEventListener('message', ({data}) => {
	const message = JSON.parse(data);
	if(message.method === 'Runtime.exceptionThrown')
		exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
	if(!message.id)return;
	const request = pending.get(message.id);
	if(!request)return;
	pending.delete(message.id);
	if(message.error)request.reject(Error(JSON.stringify(message.error)));
	else request.resolve(message.result);
});
const send = (method, params = {}, timeout = 120000) => new Promise((resolve, reject) => {
	const id = ++nextId;
	const timer = setTimeout(() => {
		pending.delete(id);
		reject(Error(`CDP timeout in ${method} after ${timeout}ms`));
	}, timeout);
	pending.set(id, {
		resolve: value => {clearTimeout(timer);resolve(value);},
		reject: error => {clearTimeout(timer);reject(error);},
	});
	ws.send(JSON.stringify({id, method, params}));
});
const evaluate = async (expression, timeout = 120000) => {
	const reply = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, timeout);
	if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
	return reply.result.value;
};
const eventually = async (expression, expected, label) => {
	for(let attempt = 0; attempt < 150; attempt++){
		if(expected(await evaluate(expression)))return;
		await new Promise(resolve => setTimeout(resolve, 200));
	}
	throw Error(`Timed out waiting for ${label}`);
};
const explainFailure = result => {
	const detail = [result.stderr, result.stdout, result.error].filter(Boolean).join('\n');
	if(/wisp|websocket|relay|connection refused|network|resolve|dns|tls|ssl|fetch failed|failed to connect|ECONN|ETIMEDOUT/i.test(detail))
		return 'transport or relay failure';
	return 'command or protocol feature failure';
};

try {
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', {url: origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'vibeOS desktop');
	assert.equal(await evaluate('crossOriginIsolated'), true, 'Cross-origin isolation is required by Dusk');
	const result = await evaluate(`(async () => {
		const kernel = await (await import('/src/dom/kernel.ts')).getKernel();
		const fs = await import('/src/dom/fsPromises.ts');
		const dir = ${JSON.stringify(dir)};
		const output = {curl: null, clone: null, files: null, log: null, cleanup: null};
		// Never delete a pre-existing folder belonging to the user.
		const parent = '/home/user/workspace';
		try {
			const names = await fs.readdir(parent);
			if(names.includes('vibeos-network-smoke'))
				return {error: 'Test folder already exists, refusing to delete user data: ' + dir};
		}catch(error){return {error: 'Could not inspect test folder parent: ' + (error?.message ?? JSON.stringify(error))};}
		await fs.mkdir(dir, {recursive: true});
		try {
			try { output.curl = await kernel.execFile('/bin/curl', ['https://example.com/']); }
			catch(error){ output.curl = {error: String(error)}; }
			try { output.clone = await kernel.execFile('git', ['clone', ${JSON.stringify(repo)}, 'hello-world'], {cwd: dir}); }
			catch(error){ output.clone = {error: String(error)}; }
			if(output.clone?.exitCode === 0){
				try {
					output.files = await fs.readdir(dir + '/hello-world');
					output.log = await kernel.execFile('git', ['log', '--oneline'], {cwd: dir + '/hello-world'});
				}catch(error){ output.inspectError = String(error); }
			}
		}finally{
			try { await fs.rm(dir, {recursive: true});output.cleanup = 'removed'; }
			catch(error){output.cleanup = 'FAILED: ' + String(error);}
		}
		return output;
	})()`, 180000);
	if(result?.error)throw Error(result.error);
	console.log('Curl raw result:', JSON.stringify(result.curl));
	console.log('Git clone raw result:', JSON.stringify(result.clone));
	console.log('Cloned files:', JSON.stringify(result.files));
	console.log('Cloned Git log:', JSON.stringify(result.log));
	assert.equal(result.cleanup, 'removed', 'Test folder cleanup failed');
	let failures = 0;
	if(result.curl?.exitCode !== 0 || !/Example Domain/i.test(result.curl?.stdout ?? '')){
		failures++;
		console.error('FAIL curl HTTPS GET (' + explainFailure(result.curl ?? {}) + '): ' + JSON.stringify(result.curl));
	}else console.log('PASS curl HTTPS GET https://example.com');
	if(result.clone?.exitCode !== 0){
		failures++;
		console.error('FAIL Git HTTPS clone (' + explainFailure(result.clone ?? {}) + '): ' + JSON.stringify(result.clone));
	}else if(!Array.isArray(result.files) || !result.files.includes('.git') || result.log?.exitCode !== 0 || !result.log?.stdout?.trim()){
		failures++;
		console.error('FAIL cloned repository inspection (feature failure): ' + JSON.stringify({files: result.files,log: result.log,inspectError:result.inspectError}));
	}else console.log('PASS Git HTTPS clone, files and log');
	if(exceptions.length)console.warn('Browser runtime exceptions:', JSON.stringify(exceptions));
	assert.equal(failures, 0, `${failures} network smoke check(s) failed`);
}finally{
	ws.close();
	await fetch(`http://127.0.0.1:${port}/json/close/${page.id}`).catch(() => {});
}
