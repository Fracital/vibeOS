import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const page = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.addEventListener('open', resolve, { once: true });
	ws.addEventListener('error', reject, { once: true });
});
const pending = new Map();
const errors = [];
let nextId = 0;
ws.addEventListener('message', ({ data }) => {
	const message = JSON.parse(data);
	if (message.method === 'Runtime.exceptionThrown')
		errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
	if (!message.id) return;
	const item = pending.get(message.id);
	if (!item) return;
	pending.delete(message.id);
	if (message.error) item.reject(Error(JSON.stringify(message.error)));
	else item.resolve(message.result);
});
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('Timed out waiting for ' + method));
		}, 90000);
		pending.set(id, {
			resolve: (value) => {
				clearTimeout(timer);
				resolve(value);
			},
			reject: (error) => {
				clearTimeout(timer);
				reject(error);
			},
		});
		ws.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (source) => {
	const response = await send('Runtime.evaluate', { expression: source, returnByValue: true, awaitPromise: true });
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const eventually = async (expression, predicate, label, timeout = 20000) => {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		last = await evaluate(expression);
		if (predicate(last)) return last;
		await pause(150);
	}
	throw Error(label + ' never became ready: ' + JSON.stringify(last));
};
const run = (lines) => evaluate(lines.join('\n'));

try {
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
	await send('Page.navigate', { url: origin });
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'desktop');
	const features = await evaluate(
		'({isolated:crossOriginIsolated,opfs:!!navigator.storage?.getDirectory,shared:typeof SharedArrayBuffer})'
	);
	assert.equal(features.isolated, true, 'Cross-origin isolation is missing');
	assert.equal(features.opfs, true, 'OPFS is not available');
	assert.equal(features.shared, 'function', 'SharedArrayBuffer is not available');
	console.log('PASS isolated browser worker runtime and OPFS');

	const summary = await run([
		'(async () => {',
		' const {getKernel} = await import("/src/dom/kernel.ts");',
		' const k = await getKernel();',
		' return {pids:k.pids(),binaries:k.manager.listBinaries(),fs:!!k.fs};',
		'})()',
	]);
	assert.equal(summary.fs, true);
	assert.ok(
		summary.binaries.includes('/bin/git') || summary.binaries.includes('git'),
		'Git executable is not registered'
	);
	assert.ok(
		summary.binaries.includes('/bin/ssh') || summary.binaries.includes('ssh'),
		'SSH executable is not registered'
	);
	console.log(
		'PASS kernel boot:',
		JSON.stringify({
			processes: summary.pids.length,
			commands: summary.binaries.length,
			fs: summary.fs,
		})
	);

	const files = await run([
		'(async () => {',
		' let step = "start";',
		' try {',
		' const fs = await import("/src/dom/fsPromises.ts");',
		' const dir = "/home/user/workspace/vibeos-kernel-smoke";',
		' await fs.rm(dir,{recursive:true,force:true});',
		' step = "mkdir";',
		' await fs.mkdir(dir,{recursive:true});',
		' step = "writeFile";',
		' await fs.writeFile(dir+"/hello.txt","hello");',
		' step = "appendFile";',
		' await fs.appendFile(dir+"/hello.txt"," world");',
		' step = "readFile";',
		' const text = await fs.readFile(dir+"/hello.txt","utf8");',
		' step = "stat";',
		' const stats = await fs.stat(dir+"/hello.txt");',
		' step = "readdir";',
		' const entries = await fs.readdir(dir,{withFileTypes:true});',
		' step = "open";',
		' const handle = await fs.open(dir+"/hello.txt","r");',
		' const data = new Uint8Array(5);',
		' step = "read handle";',
		' await handle.read(data);',
		' await handle.close();',
		' step = "copyFile";',
		' await fs.copyFile(dir+"/hello.txt",dir+"/temp.txt");',
		' step = "rename";',
		' await fs.rename(dir+"/temp.txt",dir+"/renamed.txt");',
		' step = "readdir after rename";',
		' const names = await fs.readdir(dir);',
		' step = "rm";',
		' await fs.rm(dir,{recursive:true});',
		' return {text,size:stats.size,entries:entries.length,first:new TextDecoder().decode(data),names};',
		' }catch(error){return {step,error:String(error),stack:error?.stack,code:error?.code};}',
		'})()',
	]);
	if (files.error) throw Error(JSON.stringify(files));
	assert.equal(files.text, 'hello world');
	assert.equal(files.size, 11);
	assert.equal(files.first, 'hello');
	assert.equal(files.entries, 1);
	assert.deepEqual(files.names.sort(), ['hello.txt', 'renamed.txt']);
	console.log('PASS fs.promises operations:', JSON.stringify(files));

	const shell = await run([
		'(async () => {',
		' const k = await (await import("/src/dom/kernel.ts")).getKernel();',
		' return k.exec("printf test-ok | cat");',
		'})()',
	]);
	assert.equal(shell.exitCode, 0);
	assert.ok(shell.stdout.includes('test-ok'), 'Shell stdout did not arrive');
	console.log('PASS async worker process, pipes and exit:', JSON.stringify(shell));

	const nodeScript = 'const util = require("node:util"); console.log(util.format("%s %d", "value", 42));';
	const node = await run([
		'(async () => {',
		' const k = await (await import("/src/dom/kernel.ts")).getKernel();',
		' return k.execFile("/bin/node",["-e",' + JSON.stringify(nodeScript) + ']);',
		'})()',
	]);
	assert.equal(node.exitCode, 0, 'Node process failed: ' + node.stderr);
	assert.ok(node.stdout.includes('value 42'), 'Node util.format output missing: ' + node.stdout);
	console.log('PASS Node child process and util.format:', JSON.stringify(node));

	const nodeFsScript = [
		'const fs = require("node:fs/promises");',
		'(async () => {',
		' await fs.writeFile("/home/user/workspace/node-fs-smoke.txt", "node-fs-ok");',
		' console.log(await fs.readFile("/home/user/workspace/node-fs-smoke.txt", "utf8"));',
		'})().catch(e => {console.error(e.stack || e);process.exitCode=1;});',
	].join('\n');
	const nodeFs = await run([
		'(async () => {',
		' const k = await (await import("/src/dom/kernel.ts")).getKernel();',
		' return k.execFile("/bin/node",["-e",' + JSON.stringify(nodeFsScript) + ']);',
		'})()',
	]);
	assert.equal(nodeFs.exitCode, 0, 'Node fs.promises failed: ' + nodeFs.stderr);
	assert.ok(nodeFs.stdout.includes('node-fs-ok'));
	console.log('PASS native worker require node:fs/promises:', JSON.stringify(nodeFs));
	const esm = await run([
		'(async () => {',
		' const fs=await import("/src/dom/fsPromises.ts");',
		' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
		' const script="/home/user/workspace/esm-import-smoke.mjs";',
		' const output="/home/user/workspace/esm-import-output.txt";',
		' const source=' +
			JSON.stringify(
				[
					'import {readFile, writeFile} from "node:fs/promises";',
					'await writeFile("/home/user/workspace/esm-import-output.txt","esm-ok");',
					'console.log(await readFile("/home/user/workspace/esm-import-output.txt","utf8"));',
				].join('\n')
			) +
			';',
		' await fs.writeFile(script,source);',
		' try{return await kernel.execFile("/bin/node",[script]);}',
		' finally{await fs.rm(script,{force:true});await fs.rm(output,{force:true});}',
		'})()',
	]);
	assert.equal(esm.exitCode, 0, 'ESM node:fs/promises import failed: ' + esm.stderr);
	assert.ok(esm.stdout.includes('esm-ok'), 'ESM import did not return file contents');
	console.log('PASS native worker ESM import {readFile} from node:fs/promises:', JSON.stringify(esm));
	const interactiveRepl = await run([
		'(async () => {',
		' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
		' const process=await kernel.spawn("/bin/vibe-repl",[]);',
		' let output="";',
		' const pump=async stream => {const reader=stream.getReader();for(;;){const {value,done}=await reader.read();if(done)break;output+=new TextDecoder().decode(value);}};',
		' const done=Promise.all([pump(process.stdout),pump(process.stderr)]);',
		' await new Promise(r=>setTimeout(r,350));',
		' const aliveAtStart=kernel.pids().includes(process.pid);',
		' await process.stdin.write(new TextEncoder().encode("util.format(\\"%s %d\\", \\"value\\", 42)\\n"));',
		' await new Promise(r=>setTimeout(r,750));',
		' const aliveAfterCommand=kernel.pids().includes(process.pid);',
		' process.kill();',
		' await done;',
		' return {output,aliveAtStart,aliveAfterCommand};',
		'})()',
	]);
	assert.equal(interactiveRepl.aliveAtStart, true, 'Node REPL exited before user input');
	assert.equal(interactiveRepl.aliveAfterCommand, true, 'Node REPL exited after user input');
	assert.ok(
		interactiveRepl.output.includes('value 42'),
		'Node REPL did not evaluate util.format: ' + JSON.stringify(interactiveRepl)
	);
	console.log('PASS persistent interactive Node worker REPL:', JSON.stringify(interactiveRepl));
	const processAPI = await run([
		'(async () => {',
		' const cp=await import("/src/dom/childProcess.ts");',
		' const child=await cp.spawn("/bin/cat");',
		' const events=[];',
		' child.on("spawn",()=>events.push("spawn"));',
		' child.on("exit",code=>events.push("exit:"+code));',
		' child.on("close",()=>events.push("close"));',
		' const read=(async()=>{const r=child.stdout.getReader();let text="";for(;;){const {value,done}=await r.read();if(done)break;text+=new TextDecoder().decode(value);}return text;})();',
		' await child.stdin.write(new TextEncoder().encode("stdin-capture-ok\\n"));',
		' await child.stdin.close();',
		' const exitCode=await child.wait();',
		' const output=await read;',
		' await new Promise(r=>setTimeout(r,50));',
		' const execResult=await cp.exec("echo shell-exec-ok | cat");',
		' return {output,exitCode,events,execResult};',
		'})()',
	]);
	assert.equal(processAPI.exitCode, 0);
	assert.ok(processAPI.output.includes('stdin-capture-ok'));
	assert.ok(processAPI.events.includes('spawn'));
	assert.ok(processAPI.events.includes('exit:0'));
	assert.ok(processAPI.events.includes('close'));
	assert.equal(processAPI.execResult.code, 0);
	assert.ok(processAPI.execResult.stdout.includes('shell-exec-ok'));
	console.log('PASS Node-style child_process.spawn/exec/stdin/events:', JSON.stringify(processAPI));
	const processErrors = await run([
		'(async () => {',
		' const cp=await import("/src/dom/childProcess.ts");',
		' const fs=await import("/src/dom/fsPromises.ts");',
		' const script="/home/user/workspace/kernel-fork-smoke.js";',
		' await fs.writeFile(script,"console.log(\\"fork-script-ok\\");");',
		' let forkResult;',
		' try {const fork=await cp.fork(script);const output=(async()=>{const r=fork.stdout.getReader();let text="";for(;;){const {value,done}=await r.read();if(done)break;text+=new TextDecoder().decode(value);}return text;})();const code=await fork.wait();forkResult={code,stdout:await output,ipc:fork.connected};}',
		' finally{await fs.rm(script,{force:true});}',
		' let failure;',
		' try{await cp.execFile("/bin/false");}catch(error){failure={name:error.name,code:error.code};}',
		' let limit;',
		' try{await cp.execFile("/bin/node",["-e","console.log(\\"x\\".repeat(4000))"],{maxBuffer:128});}catch(error){limit={code:error.code,message:String(error)};}',
		' return {forkResult,failure,limit};',
		'})()',
	]);
	assert.equal(processErrors.forkResult.code, 0);
	assert.ok(processErrors.forkResult.stdout.includes('fork-script-ok'));
	assert.equal(processErrors.forkResult.ipc, false);
	assert.equal(processErrors.failure.code, 1);
	assert.equal(processErrors.limit.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
	console.log('PASS child_process.fork, nonzero exits and output limits:', JSON.stringify(processErrors));
	const signals = await run([
		'(async () => {',
		' const cp=await import("/src/dom/childProcess.ts");',
		' const child=await cp.spawn("/bin/sleep",["20"]);',
		' const events=[];',
		' child.on("spawn",()=>events.push("spawn"));',
		' child.on("exit",(code,signal)=>events.push("exit:"+code+":"+signal));',
		' child.on("close",(code,signal)=>events.push("close:"+code+":"+signal));',
		' const signalAccepted=child.kill("SIGWINCH");',
		' await new Promise(resolve=>setTimeout(resolve,125));',
		' const survivesIgnoredSignal=child.exitCode===null;',
		' const stopped=child.kill("SIGTERM");',
		' const exitCode=await Promise.race([child.wait(),new Promise((_,reject)=>setTimeout(()=>reject(Error("SIGTERM timeout")),3000))]);',
		' await new Promise(resolve=>setTimeout(resolve,40));',
		' const after=child.kill("SIGKILL");',
		' const timed=await cp.spawn("/bin/sleep",["20"],{timeout:125,killSignal:"SIGKILL"});',
		' const timedCode=await Promise.race([timed.wait(),new Promise((_,reject)=>setTimeout(()=>reject(Error("timeout process was not terminated")),3000))]);',
		' return {signalAccepted,survivesIgnoredSignal,stopped,after,exitCode,events,signalCode:child.signalCode,timedCode,timedSignal:timed.signalCode};',
		'})()',
	]);
	assert.equal(signals.signalAccepted, true);
	assert.equal(signals.survivesIgnoredSignal, true, 'SIGWINCH (ignored by default) terminated the child');
	assert.equal(signals.stopped, true);
	assert.equal(signals.after, false, 'Signals to exited processes should fail');
	assert.equal(signals.signalCode, 'SIGTERM');
	assert.equal(signals.timedSignal, 'SIGKILL');
	assert.ok(
		signals.events[0] === 'spawn' &&
			signals.events[1]?.startsWith('exit:') &&
			signals.events[2]?.startsWith('close:')
	);
	console.log('PASS child_process process signals, timeout and event ordering:', JSON.stringify(signals));

	const git = await run([
		'(async () => {',
		' const fs = await import("/src/dom/fsPromises.ts");',
		' const kernel = await (await import("/src/dom/kernel.ts")).getKernel();',
		' const dir="/home/user/workspace/vibeos-git-smoke";',
		' await fs.rm(dir,{recursive:true,force:true});',
		' await fs.mkdir(dir,{recursive:true});',
		' const steps=[];',
		' for(const args of [[' + JSON.stringify('init') + '],["config","user.name","vibeOS Tester"],',
		' ["config","user.email","test@vibeos.invalid"]]){',
		'  steps.push({args,result:await kernel.execFile("git",args,{cwd:dir})});',
		' }',
		' await fs.writeFile(dir+"/README.txt","hello from OPFS");',
		' for(const args of [["add","README.txt"],["commit","-m","smoke commit"],["status","--short"],["log","--oneline"]])',
		'  steps.push({args,result:await kernel.execFile("git",args,{cwd:dir})});',
		' await fs.rm(dir,{recursive:true,force:true});',
		' return steps;',
		'})()',
	]);
	for (const step of git)
		assert.equal(step.result.exitCode, 0, 'git ' + step.args.join(' ') + ' failed: ' + JSON.stringify(step.result));
	assert.ok(git.at(-1).result.stdout.includes('smoke commit'), 'Git commit not in log');
	console.log(
		'PASS browser Git init/config/add/commit/status/log:',
		JSON.stringify({ steps: git.length, head: git.at(-1).result.stdout.trim() })
	);

	const ssh = await run([
		'(async () => {',
		' const k=await (await import("/src/dom/kernel.ts")).getKernel();',
		' return k.execFile("ssh",[]);',
		'})()',
	]);
	assert.equal(ssh.exitCode, 2, 'SSH usage should reject missing host');
	assert.ok(ssh.stderr.includes('usage:'), 'SSH command did not print its usage');
	console.log('PASS LunaSSH command registration:', JSON.stringify(ssh));
	const shellProbe = await run([
		'(async () => {',
		' const k = await (await import("/src/dom/kernel.ts")).getKernel();',
		' const commands=' + JSON.stringify(['type git', 'type ssh', 'git --version', 'ssh']) + ';',
		' return Promise.all(commands.map(async command => ({command,result:await k.exec(command)})));',
		'})()',
	]);
	for (const [index, expected] of ['git is /bin/git', 'ssh is /bin/ssh', 'git version', 'usage: ssh'].entries()) {
		const merged = shellProbe[index].result.stdout + shellProbe[index].result.stderr;
		assert.ok(
			merged.includes(expected),
			'Shell command dispatch failed for ' + shellProbe[index].command + ': ' + merged
		);
	}
	console.log('PASS interactive shell Git/SSH command dispatch');

	assert.equal(await evaluate('window.vibeosApps.open("terminal")'), true, 'Terminal launch');
	const window = await eventually(
		'({sessions:document.querySelectorAll(".vo-terminal-tab").length,screen:!!document.querySelector(".vo-terminal-pane .xterm"),files:!!document.querySelector(".vo-terminal-files"),status:!!document.querySelector(".vo-terminal-status")})',
		(value) => value.sessions > 0 && value.screen,
		'interactive terminal',
		30000
	);
	console.log('PASS terminal PTY:', JSON.stringify(window));
	assert.equal(window.files, false, 'File Manager view should be absent from the terminal');
	assert.equal(window.status, false, 'The terminal should not have a bottom PID/status strip');
	const menus = await evaluate(
		'[...document.querySelectorAll(".vo-terminal-menu-trigger")].map(button => button.textContent)'
	);
	assert.deepEqual(menus, ['File', 'Edit', 'View', 'Terminal', 'Tabs', 'Help']);
	console.log('PASS XFCE Terminal-only menu UI, no file browser or bottom status');
	assert.equal(errors.length, 0, errors.join('\n'));
	if (process.argv.includes('--network')) {
		const remote = await run([
			'(async () => {',
			' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
			' const controller=new AbortController();',
			' const timer=setTimeout(()=>controller.abort(),20000);',
			' try{return {direct:await kernel.execFile("/bin/curl",["-L","-s","-i","https://example.com/"],{signal:controller.signal}),shell:await kernel.exec("curl -i https://example.com/",{signal:controller.signal}),node:await kernel.execFile("/bin/node",["-e","fetch(\\"https://example.com/\\").then(async r=>console.log(r.status, (await r.text()).slice(0,100))).catch(e=>console.error(String(e)))"],{signal:controller.signal})};}',
			' finally{clearTimeout(timer);}',
			'})()',
		]);
		console.log(
			'Wisp network probes:',
			JSON.stringify({
				direct: { status: remote.direct.exitCode, bytes: remote.direct.stdout.length },
				shell: { status: remote.shell.exitCode, bytes: remote.shell.stdout.length },
				node: { status: remote.node.exitCode, bytes: remote.node.stdout.length },
			})
		);
		assert.ok(
			[remote.direct.stdout, remote.shell.stdout, remote.node.stdout].some((output) =>
				/Example Domain|200/i.test(output)
			),
			'Wisp HTTP GET did not return a recognizable response'
		);
		console.log('PASS Wisp HTTP GET');
	}
	if (process.argv.includes('--git-remote')) {
		const remoteGit = await run([
			'(async () => {',
			' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
			' const fs=await import("/src/dom/fsPromises.ts");',
			' const target="/home/user/workspace/vibeos-git-network-smoke";',
			' await fs.rm(target,{force:true,recursive:true});',
			' const controller=new AbortController();',
			' const limit=setTimeout(()=>controller.abort(),25000);',
			' try{const result=await kernel.execFile("git",["clone","https://github.com/octocat/Hello-World.git","vibeos-git-network-smoke"],{signal:controller.signal});',
			' const names=await fs.readdir(target);',
			' return {result,names};}',
			' finally{clearTimeout(limit);await fs.rm(target,{force:true,recursive:true});}',
			'})()',
		]);
		assert.equal(remoteGit.result.exitCode, 0, JSON.stringify(remoteGit));
		assert.ok(remoteGit.names.includes('.git'), 'Remote clone missing .git directory');
		console.log(
			'PASS Git HTTPS clone over Wisp:',
			JSON.stringify({ exitCode: remoteGit.result.exitCode, files: remoteGit.names })
		);
		const shellClone = await run([
			'(async () => {',
			' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
			' const fs=await import("/src/dom/fsPromises.ts");',
			' const target="/home/user/workspace/vibeos-shell-clone-smoke";',
			' await fs.rm(target,{force:true,recursive:true});',
			' try{const result=await kernel.exec("git clone https://github.com/octocat/Hello-World.git vibeos-shell-clone-smoke");',
			' const names=await fs.readdir(target);return {result,names};}',
			' finally{await fs.rm(target,{force:true,recursive:true});}',
			'})()',
		]);
		assert.equal(shellClone.result.exitCode, 0, JSON.stringify(shellClone));
		assert.ok(shellClone.names.includes('.git'), 'Interactive-shell Git clone missing .git directory');
		console.log(
			'PASS Git HTTPS clone through the interactive shell:',
			JSON.stringify({
				exitCode: shellClone.result.exitCode,
				names: shellClone.names,
			})
		);
	}
	if (process.argv.includes('--ssh-network')) {
		const sshNetwork = await run([
			'(async () => {',
			' const kernel=await (await import("/src/dom/kernel.ts")).getKernel();',
			' const child=await kernel.spawn("ssh",["-p","443","-o","HostKeyFingerprint=SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM","git@ssh.github.com"]);',
			' let stdout="",stderr="";',
			' const pump=async (stream, which)=>{',
			'  const reader=stream.getReader();',
			'  for(;;){const {value,done}=await reader.read();if(done)break;',
			'   if(which==="stdout")stdout+=new TextDecoder().decode(value);',
			'   else stderr+=new TextDecoder().decode(value);',
			'  }',
			' };',
			' const reading=Promise.all([pump(child.stdout,"stdout"),pump(child.stderr,"stderr")]);',
			' const timer=setTimeout(()=>child.kill(),12000);',
			' try{const code=await child.exit;await reading;return {stdout:stdout.slice(0,4000),stderr:stderr.slice(0,4000),code};}',
			' finally{clearTimeout(timer);}',
			'})()',
		]);
		const transcript = sshNetwork.stdout + sshNetwork.stderr;
		assert.equal(sshNetwork.code, 1, 'Unauthenticated GitHub SSH probe should be rejected');
		assert.match(
			transcript,
			/unable to authenticate|permission denied/i,
			'The verified SSH handshake did not reach the authentication step'
		);
		console.log(
			'PASS SSH host-key verified handshake, expected unauthenticated rejection:',
			JSON.stringify(sshNetwork)
		);
	}
	console.log('All kernel smoke tests passed without runtime exceptions.');
} finally {
	ws.close();
	await fetch('http://127.0.0.1:' + port + '/json/close/' + page.id).catch(() => {});
}
