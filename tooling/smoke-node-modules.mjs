// Verify Dusk Node builtin modules inside Chromium guest workers, not host Node.
// Guest OPFS-backed probe files and the temporary ESM script are removed in finally.
import assert from 'node:assert/strict';
import path from 'node:path';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const cdp = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const pending = new Map();
let nextId = 0;
let page;
let socket;

const probes = [
	{name: 'node:fs', check: 'typeof mod.readFileSync === "function" && typeof mod.promises?.readFile === "function"', detail: 'typeof mod.readFileSync'},
	{name: 'node:fs/promises', check: 'typeof mod.readFile === "function" && typeof mod.stat === "function"', detail: 'typeof mod.readFile'},
	{name: 'node:path', check: 'mod.join("/home", "user", "..", "tmp") === "/home/tmp" && typeof mod.resolve === "function"', detail: 'JSON.stringify({join:mod.join("/home","user","..","tmp"),normalize:mod.normalize("/home/user/../tmp"),resolve:mod.resolve("/home/user","../tmp")})'},
	{name: 'node:os', check: 'typeof mod.platform === "function" && typeof mod.homedir === "function"', detail: 'mod.platform()'},
	{name: 'node:util', check: 'mod.format("%s:%d", "ok", 42) === "ok:42" && typeof mod.inspect === "function"', detail: 'mod.format("%s:%d","ok",42)'},
	{name: 'node:events', check: 'typeof mod.EventEmitter === "function" && typeof mod.once === "function"', detail: 'typeof mod.EventEmitter'},
	{name: 'node:stream', check: 'typeof mod.Readable === "function" && typeof mod.Writable === "function"', detail: 'typeof mod.Readable'},
	{name: 'node:child_process', check: 'typeof mod.spawn === "function" && typeof mod.execFile === "function"', detail: 'typeof mod.spawn'},
	{name: 'node:not_a_real_builtin', check: 'false', detail: '""'},
];
const pathCases = [
	['/home', 'user', '..', 'tmp'],
	['/a', 'b', '.', 'c'],
	['/a/', '//b//', 'c/'],
	['', ''],
	['', 'a'],
	['a', '..'],
	['a', '..', '..'],
	['/a', '..', '..', 'b'],
	['foo', 'bar', '../../baz'],
	['/a', '/b', 'c'],
	['a', '', 'b'],
	['a', 'b', ''],
	['./a', '../b'],
	[],
	['/root', '.', '../etc/'],
	['///', 'a', '..'],
];
const pathInvalidCases = [[null],[123],['ok',false],['ok',{}]];
const encode = value => JSON.stringify(value);
const guestSource = mode => [
	'const probes = ' + encode(probes) + ';',
	'const result = [];',
	'for(const probe of probes){',
	' try {',
	mode === 'require' ? '  const mod = require(probe.name);' : '  const mod = await import(probe.name);',
	'  let passed = false;',
	'  let detail = "";',
	'  try { passed = Boolean((new Function("mod", "return (" + probe.check + ")"))(mod)); }',
	'  catch(error) { detail = String(error.name || "Error") + ": " + String(error.message || error); }',
	'  if(!detail){ try { detail = String((new Function("mod", "return (" + probe.detail + ")"))(mod)); }',
	'  catch(error) { detail = String(error.name || "Error") + ": " + String(error.message || error); } }',
	'  result.push({name:probe.name,loaded:true,passed,detail});',
	' } catch(error) { result.push({name:probe.name,loaded:false,passed:false,error:String(error.name || "Error") + ": " + String(error.message || error)}); }',
	'}',
	'console.log("VIBEOS_NODE_PROBE:" + JSON.stringify(result));',
	'const pathMod = ' + (mode === 'require' ? 'require("node:path")' : 'await import("node:path")') + ';',
	'const pathCases = ' + encode(pathCases) + ';',
	'const pathInvalidCases = ' + encode(pathInvalidCases) + ';',
	'const pathResult = pathCases.map(args => {try{return {args,value:pathMod.join(...args)}}catch(error){return {args,error:String(error.name||"Error")+": "+String(error.message||error)}}});',
	'console.log("VIBEOS_NODE_PATH:" + JSON.stringify(pathResult));',
	'const pathInvalid = pathInvalidCases.map(args=>{try{return {args,value:pathMod.join(...args)}}catch(error){return {args,errorName:String(error.name),errorCode:String(error.code),message:String(error.message)}}});',
	'console.log("VIBEOS_NODE_PATH_INVALID:" + JSON.stringify(pathInvalid));',
	'console.log("VIBEOS_NODE_PATH_APIS:" + JSON.stringify({join:typeof pathMod.join,normalize:typeof pathMod.normalize,resolve:typeof pathMod.resolve,relative:typeof pathMod.relative,posixJoin:typeof pathMod.posix?.join,win32Join:typeof pathMod.win32?.join,toNamespacedPath:typeof pathMod.toNamespacedPath}));',
	...(mode === 'import' ? [
		'const behavior=[];',
		'const record=async(name,fn)=>{try{behavior.push({name,ok:true,value:String(await fn())})}catch(error){behavior.push({name,ok:false,error:String(error.name||"Error")+": "+String(error.message||error)})}};',
		'await record("fs.readFileSync(/etc/hostname)",async()=>{const fs=await import("node:fs");return fs.readFileSync("/etc/hostname","utf8").trim()});',
		'await record("fs/promises.readFile(/etc/hostname)",async()=>{const fs=await import("node:fs/promises");return (await fs.readFile("/etc/hostname","utf8")).trim()});',
		'await record("path.posix.normalize",async()=>{const path=await import("node:path");return path.posix.normalize("/a/b/../c")});',
		'await record("os.homedir",async()=>{const os=await import("node:os");return os.homedir()});',
		'await record("util.promisify",async()=>{const util=await import("node:util");return await util.promisify((value,cb)=>cb(null,value+1))(41)});',
		'await record("events.EventEmitter",async()=>{const events=await import("node:events");const emitter=new events.EventEmitter();let result=0;emitter.on("test",value=>result=value);emitter.emit("test",42);return result});',
		'await record("stream.Readable.from",async()=>{const stream=await import("node:stream");let value="";for await(const chunk of stream.Readable.from(["a","b"]))value+=chunk;return value});',
		'await record("child_process.execFile(/bin/true)",async()=>{const cp=await import("node:child_process");return await new Promise((resolve,reject)=>{let done=false;const timer=setTimeout(()=>{if(!done){done=true;reject(Error("Child process callback timeout"))}},5000);try{cp.execFile("/bin/true",[],(error,stdout,stderr)=>{if(done)return;done=true;clearTimeout(timer);if(error)reject(error);else resolve(JSON.stringify({stdout,stderr}))})}catch(error){done=true;clearTimeout(timer);reject(error)}})});',
		'console.log("VIBEOS_NODE_BEHAVIOR:"+JSON.stringify(behavior));',
	] : []),
].join('\n');
const decodeGuest = (run, mode) => {
	const line = run.stdout.split(/\r?\n/).find(item => item.startsWith('VIBEOS_NODE_PROBE:'));
	assert.ok(line, mode + ' did not emit probe JSON: ' + JSON.stringify(run).slice(0,1800));
	const results = JSON.parse(line.slice('VIBEOS_NODE_PROBE:'.length));
	assert.equal(results.length, probes.length);
	for(let i = 0; i < probes.length; i++)assert.equal(results[i].name, probes[i].name);
	return results;
};
const decodeBehavior = run => {
	const line = run.stdout.split(/\r?\n/).find(item => item.startsWith('VIBEOS_NODE_BEHAVIOR:'));
	assert.ok(line, 'ESM behavior results missing: ' + JSON.stringify(run).slice(0,2000));
	return JSON.parse(line.slice('VIBEOS_NODE_BEHAVIOR:'.length));
};
const decodePath = run => {
	const line = run.stdout.split(/\r?\n/).find(item => item.startsWith('VIBEOS_NODE_PATH:'));
	assert.ok(line,'Node path vector result missing');
	return JSON.parse(line.slice('VIBEOS_NODE_PATH:'.length));
};
const decodeInvalid = run => {
	const line = run.stdout.split(/\r?\n/).find(item => item.startsWith('VIBEOS_NODE_PATH_INVALID:'));
	assert.ok(line, 'Invalid-argument path results missing');
	return JSON.parse(line.slice('VIBEOS_NODE_PATH_INVALID:'.length));
};
const decodePathApis = run => {
	const line = run.stdout.split(/\r?\n/).find(item => item.startsWith('VIBEOS_NODE_PATH_APIS:'));
	assert.ok(line,'Node path API inventory missing');
	return JSON.parse(line.slice('VIBEOS_NODE_PATH_APIS:'.length));
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++nextId;
	const timeout = setTimeout(() => {
		pending.delete(id);
		reject(Error('Timed out waiting for CDP ' + method));
	}, 60000);
	pending.set(id, {
		resolve: result => {clearTimeout(timeout);resolve(result);},
		reject: error => {clearTimeout(timeout);reject(error);},
	});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
	const response = await send('Runtime.evaluate', {expression,awaitPromise:true,returnByValue:true});
	if(response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitForBoot = async () => {
	for(let i = 0; i < 150; i++){
		if(await evaluate('document.querySelector("#vibeos-root")?.dataset.booted') === 'true')return;
		await pause(120);
	}
	throw Error('vibeOS desktop did not boot in the disposable CDP tab');
};

try {
	const opened = await fetch(cdp + '/json/new?about:blank', {method:'PUT'});
	assert.equal(opened.status, 200, 'Cannot allocate disposable Chromium CDP tab');
	page = await opened.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once:true});
		socket.addEventListener('error', reject, {once:true});
	});
	socket.addEventListener('message', ({data}) => {
		const message = JSON.parse(data);
		if(!message.id)return;
		const job = pending.get(message.id);
		if(!job)return;
		pending.delete(message.id);
		if(message.error)job.reject(Error(JSON.stringify(message.error)));
		else job.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
		await send('Network.enable');
		await send('Network.setCacheDisabled', {cacheDisabled: true});
	await send('Page.navigate', {url:origin});
	await waitForBoot();

	const expression = [
		'(async () => {',
		' const kernel = await (await import("/src/dom/kernel.ts")).getKernel();',
		' const requireSource = ' + encode(guestSource('require')) + ';',
		' const esmSource = ' + encode(guestSource('import')) + ';',
		' const suffix = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);',
		' const file = "/home/user/workspace/vibeos-node-module-audit-" + suffix + ".mjs";',
		' const probeFile = "/home/user/workspace/vibeos-node-opfs-audit-" + suffix + ".txt";',
		' const raw = {require:null,import:null,opfs:null};',
		' try {',
		'  raw.require = await kernel.execFile("/bin/node",["-e",requireSource]);',
		'  await kernel.fs.writeFile(file,esmSource);',
		'  raw.import = await kernel.execFile("/bin/node",[file]);',
		'  const opfsScript = "const fs=require(\\\"node:fs/promises\\\");(async()=>{await fs.writeFile("+JSON.stringify(probeFile)+",\\\"guest-opfs-roundtrip\\\");console.log(\\\"NODE_OPFS_RESULT:\\\"+await fs.readFile("+JSON.stringify(probeFile)+",\\\"utf8\\\"))})().catch(e=>{console.error(String(e));process.exitCode=1})";',
		'  const opfsRun = await kernel.execFile("/bin/node",["-e",opfsScript]);',
		'  const hostRead = await kernel.fs.readFile(probeFile).catch(error=>"ERROR: "+String(error));',
		'  const opfsBrowser = Boolean(navigator.storage && navigator.storage.getDirectory);',
		'  raw.opfs = {run:opfsRun,hostRead,opfsBrowser};',
		' } finally {',
		'  if(await kernel.fs.exists(file))await kernel.fs.rm(file);',
		'  if(await kernel.fs.exists(probeFile))await kernel.fs.rm(probeFile);',
		' }',
		' return raw;',
		'})()',
	].join('\n');
	const result = await evaluate(expression);
	const behavior = decodeBehavior(result.import);
	const pathComparison = {};
	for(const mode of ['require','import']){
		const run = result[mode];
		assert.ok(run && typeof run.exitCode === 'number', 'Missing ' + mode + ' guest process result');
		console.log('GUEST ' + mode + ' exit=' + run.exitCode + ' stderr=' + JSON.stringify(run.stderr.slice(0,1500)));
		if(run.exitCode !== 0)throw Error(mode + ' guest process failed: ' + JSON.stringify(run));
		const items = decodeGuest(run, mode);
		const pathResult = decodePath(run);
		const pathInvalid = decodeInvalid(run);
		console.log('PATH_APIS ' + mode + ' ' + JSON.stringify(decodePathApis(run)));
		pathComparison[mode] = pathResult.map((item,i) => {
			const expected = path.posix.join(...pathCases[i]);
			return {...item,expected,match:item.value === expected};
		});
		for(const item of pathComparison[mode])
			console.log('PATH ' + mode + ' ' + (item.match ? 'MATCH' : 'MISMATCH') +
				' args=' + JSON.stringify(item.args) +
				' expected=' + JSON.stringify(item.expected) + ' actual=' + JSON.stringify(item.value ?? item.error));
		for(const item of pathComparison[mode])
			assert.equal(item.value,item.expected,'Dusk path.join mismatch for ' + mode + ' ' + JSON.stringify(item.args));
		for(const item of pathInvalid){
			console.log('PATH_INVALID ' + mode + ' ' + JSON.stringify(item));
			assert.equal(item.errorName,'TypeError','Invalid path.join argument accepted: ' + JSON.stringify(item.args));
			assert.equal(item.errorCode,'ERR_INVALID_ARG_TYPE','Missing error code for invalid path.join argument');
		}
		for(const item of items){
			const status = !item.loaded ? 'MISSING' : item.passed ? 'SUPPORTED' : 'PARTIAL';
			console.log(mode.padEnd(7) + ' ' + status.padEnd(9) + ' ' + item.name.padEnd(26) +
				' ' + (item.error ?? item.detail));
		}
		result[mode] = items;
	}
	for(const item of behavior)console.log('BEHAVIOR ' + (item.ok ? 'PASS ' : 'FAIL ') + item.name + ' ' + (item.value ?? item.error));
	const opfs = result.opfs;
	console.log('OPFS_BROWSER=' + opfs.opfsBrowser + ' OPFS_GUEST_EXIT=' + opfs.run.exitCode +
		' OPFS_GUEST_STDOUT=' + JSON.stringify(opfs.run.stdout) +
		' OPFS_GUEST_STDERR=' + JSON.stringify(opfs.run.stderr) +
		' OPFS_HOST_READ=' + JSON.stringify(opfs.hostRead));
	assert.equal(opfs.opfsBrowser,true,'Browser OPFS API missing');
	assert.equal(opfs.run.exitCode,0,'Guest OPFS-backed fs/promises write/read failed');
	assert.match(opfs.run.stdout,/NODE_OPFS_RESULT:guest-opfs-roundtrip/);
	assert.equal(opfs.hostRead,'guest-opfs-roundtrip','Host did not read guest OPFS-backed file');
	assert.equal(result.require.at(-1).loaded, false, 'Invalid require control unexpectedly resolved');
	assert.equal(result.import.at(-1).loaded, false, 'Invalid import control unexpectedly resolved');
	console.log('NODE_COMPAT_RESULTS=' + JSON.stringify(result));
	console.log('NODE_BEHAVIOR_RESULTS=' + JSON.stringify(behavior));
	console.log('NODE_PATH_RESULTS=' + JSON.stringify(pathComparison));
}finally {
	if(socket)socket.close();
	if(page)await fetch(cdp + '/json/close/' + page.id).catch(() => {});
}
