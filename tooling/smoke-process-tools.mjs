// Real-browser process and signal compatibility probe. No guest files are modified.
// Requires a running vibeOS dev server and an existing Chromium CDP endpoint.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const endpoint = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;
let socket;
let requestId = 0;
const pending = new Map();
const browserErrors = [];
const send = (method, params = {}, timeoutMs = 40000) =>
	new Promise((resolve, reject) => {
		const id = ++requestId;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, timeoutMs);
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
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression, timeoutMs = 40000) => {
	const response = await send(
		'Runtime.evaluate',
		{
			expression,
			returnByValue: true,
			awaitPromise: true,
		},
		timeoutMs
	);
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitFor = async (expression, condition, label) => {
	for (let attempt = 0; attempt < 100; attempt++) {
		const value = await evaluate(expression);
		if (condition(value)) return value;
		await sleep(150);
	}
	throw Error('Timed out waiting for ' + label);
};
try {
	const created = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Unable to create a disposable browser test tab');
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
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop boot'
	);
	const report = await evaluate(
		`(async () => {
		const kernel = await (await import('/src/dom/kernel.ts')).getKernel();
		const result = {identity: {}, process: {}, signal: {}, cleanup: {}, errors: []};
		const inspect = async (label, command, args) => {
			try {
				const output = await kernel.execFile(command, args, {maxBuffer: 4096});
				return {exitCode: output.exitCode, stdout: output.stdout, stderr: output.stderr};
			}catch(error){
				return {error: String(error)};
			}
		};
		for(const [name, args] of [
			['uname', ['-a']],
			['id', []],
			['hostname', []],
			['groups', []],
			['chmod', ['600', '/home/user/workspace/nonexistent-compat-test']],
		])result.identity[name] = await inspect(name, '/bin/' + name, args);
		result.process.shellWait = await inspect('shell-wait','/bin/sh',['-c','true & wait; printf WAIT_OK']);
		let child = null;
		let settled = false;
		let exitCode = null;
		let terminatedByTerm = false;
		try{
			child = await kernel.spawn('/bin/sh', ['-c', 'sleep 20']);
			const pid = child.pid;
			result.process.spawnPid = pid;
			void child.exit.then(code => {settled = true;exitCode = code;}, error => {
				settled = true;
				result.errors.push('child exit rejected: ' + String(error));
			});
			const snapshot = kernel.processes();
			result.process.snapshot = snapshot;
			result.process.record = snapshot.find(item => item.pid === pid) ?? null;
			result.process.pids = kernel.pids();
			const readProc = async path => {
				try{return {ok:true,value:await kernel.fs.readFile(path)};}
				catch(error){return {ok:false,error:String(error)};}
			};
			result.process.proc = {
				entries: await kernel.fs.readdir('/proc'),
				selfStatus: await readProc('/proc/self/status'),
				pidStatus: await readProc('/proc/'+pid+'/status'),
				pidStat: await readProc('/proc/'+pid+'/stat'),
				cpuinfo: await readProc('/proc/cpuinfo'),
			};
			result.process.ps = await inspect('ps', '/bin/ps', ['-o','pid,ppid,pgid,args']);
			result.process.pgrep = await inspect('pgrep', '/bin/pgrep', ['-f','sleep']);
			result.process.psSingle = await inspect('ps-selected', '/bin/ps', ['-p',String(pid),'-o','pid,ppid,pgid,args','--no-headers']);
			result.process.pgrepExact = await inspect('pgrep-exact', '/bin/pgrep', ['-x','sleep']);
			result.process.valid = await inspect('kill-valid', '/bin/kill', ['-0', String(pid)]);
			result.process.invalid = await inspect('kill-invalid', '/bin/kill', ['-0', '999999']);
			result.process.groupValid = await inspect('kill-group-valid', '/bin/kill',
				['-0','--','-'+result.process.record.pgid]);
			result.process.groupInvalid = await inspect('kill-group-invalid', '/bin/kill',
				['-0','--','-999999']);
			const stateOf = async () => /State:.(.)/.exec((await readProc('/proc/'+pid+'/status')).value ?? '')?.[1] ?? null;
			result.signal.stop = await inspect('SIGSTOP', '/bin/kill', ['-s','STOP',String(pid)]);
			result.signal.stateAfterStop = await stateOf();
			result.signal.psStat = await inspect('ps-stat', '/bin/ps', ['-p',String(pid),'-o','pid,stat','--no-headers']);
			result.signal.cont = await inspect('SIGCONT', '/bin/kill', ['-s','CONT',String(pid)]);
			result.signal.stateAfterCont = await stateOf();
			result.signal.activeAfterCont = kernel.pids().includes(pid);
			// SIGUSR1 has a terminating default action; use a second child.
			const other = await kernel.spawn('/bin/sh', ['-c', 'sleep 20']);
			result.signal.usr1 = await inspect('SIGUSR1', '/bin/kill', ['-s','USR1',String(other.pid)]);
			result.signal.usr1ExitCode = await Promise.race([other.exit, new Promise(resolve => setTimeout(() => resolve('timeout'), 3000))]);
			if(result.signal.usr1ExitCode === 'timeout')other.kill();
			result.signal.term = await inspect('SIGTERM-group', '/bin/kill',
				['-s','TERM','--','-'+result.process.record.pgid]);
			const deadline = performance.now() + 2200;
			while(performance.now() < deadline && !settled && kernel.pids().includes(pid))
				await new Promise(resolve => setTimeout(resolve, 70));
			terminatedByTerm = settled || !kernel.pids().includes(pid);
			result.signal.termExited = terminatedByTerm;
			result.signal.termExitCode = exitCode;
			result.signal.stillActiveAfterTerm = kernel.pids().includes(pid);
			result.process.psAfterTerm = await inspect('ps-after-term','/bin/ps',['-p',String(pid),'--no-headers']);
			result.process.pgrepAfterTerm = await inspect('pgrep-after-term','/bin/pgrep',['-f','sleep']);
			result.process.killAfterTerm = await inspect('kill-after-term','/bin/kill',['-0',String(pid)]);
			result.process.procAfterTerm = await readProc('/proc/'+pid+'/status');
		}finally{
			if(child){
				result.cleanup.termHadExited = terminatedByTerm;
				if(kernel.pids().includes(child.pid)){
					result.cleanup.fallback = await inspect('SIGKILL', '/bin/kill', ['-s','KILL',String(child.pid)]);
					if(kernel.pids().includes(child.pid)){
						result.cleanup.forcedKernelKill = kernel.kill(child.pid);
					}
				}else result.cleanup.fallback = 'not needed';
				const deadline = performance.now() + 2300;
				while(performance.now() < deadline && kernel.pids().includes(child.pid))
					await new Promise(resolve => setTimeout(resolve, 60));
				result.cleanup.childGone = !kernel.pids().includes(child.pid);
				result.cleanup.exitSettled = settled;
				result.cleanup.exitCode = exitCode;
			}
		}
		return result;
	})()`,
		30000
	);
	for (const [name, result] of Object.entries(report.identity)) console.log('IDENTITY', name, JSON.stringify(result));
	console.log('PROCESS', JSON.stringify(report.process));
	console.log('PROCFS', JSON.stringify(report.process.proc));
	console.log('SIGNAL', JSON.stringify(report.signal));
	console.log('CLEANUP', JSON.stringify(report.cleanup));
	if (report.errors.length) console.error('PROCESS_ERRORS', JSON.stringify(report.errors));
	const expected = [
		['uname', (value) => value.exitCode === 0 && /vibeOS/.test(value.stdout)],
		['id', (value) => value.exitCode === 0 && /uid=1000\(user\)/.test(value.stdout)],
		['hostname', (value) => value.exitCode === 0 && value.stdout.trim() === 'vibeos'],
		['groups', (value) => value.exitCode === 0 && value.stdout.trim() === 'user'],
		['chmod', (value) => value.exitCode !== 0 && /No such file or directory/.test(value.stderr ?? '')],
	];
	for (const [name, valid] of expected) {
		assert.ok(
			valid(report.identity[name] ?? {}),
			'Direct /bin/' + name + ' failed: ' + JSON.stringify(report.identity[name])
		);
		console.log('PASS direct execFile /bin/' + name);
	}
	const record = report.process.record;
	assert.ok(record, 'Spawned guest PID is missing from kernel.processes()');
	assert.ok(Number.isInteger(record.pid) && record.pid > 0, 'Invalid guest PID');
	assert.ok(Number.isInteger(record.ppid) && record.ppid >= 0, 'Invalid guest PPID');
	assert.ok(Number.isInteger(record.pgid) && record.pgid >= 0, 'Invalid guest PGID');
	assert.ok(!Object.hasOwn(record, 'env'), 'kernel.processes() exposed process environment');
	assert.ok(report.process.pids.includes(record.pid), 'Spawned PID is absent from kernel.pids()');
	console.log('PASS sanitized kernel.processes() PID/PPID/PGID snapshot');
	assert.ok(report.process.proc.entries.includes('self'), 'Synthetic /proc/self missing');
	assert.ok(report.process.proc.cpuinfo.ok, 'Synthetic /proc/cpuinfo cannot be read');
	assert.ok(report.process.proc.entries.includes(String(record.pid)), 'Synthetic /proc missing active PID directory');
	assert.equal(report.process.proc.pidStatus.ok, true, 'Active PID status file not readable');
	assert.match(report.process.proc.pidStatus.value, new RegExp('Pid:\\s*' + record.pid + '(?:\\s|$)'));
	assert.match(report.process.proc.pidStatus.value, /Uid:\s*1000/);
	console.log(
		'PASS synthetic /proc PID status, guest UID and cpuinfo; /proc/self/status availability logged independently'
	);
	assert.equal(report.process.ps.exitCode, 0, 'Direct /bin/ps failed');
	assert.match(report.process.ps.stdout, /PID\s+PPID\s+PGID\s+COMMAND/);
	assert.ok(report.process.ps.stdout.includes(String(record.pid)), 'Direct ps omitted spawned process');
	console.log('PASS direct /bin/ps -o pid,ppid,pgid,args');
	assert.equal(report.process.shellWait.exitCode, 0, 'POSIX shell wait returned nonzero');
	assert.match(report.process.shellWait.stdout, /WAIT_OK/);
	console.log('PASS shell background wait and completion');
	assert.equal(report.process.pgrep.exitCode, 0, 'Direct /bin/pgrep failed');
	assert.ok(
		report.process.pgrep.stdout.split(/\r?\n/).includes(String(record.pid)),
		'pgrep did not include the spawned shell PID'
	);
	console.log('PASS direct /bin/pgrep -f sleep');
	assert.equal(report.process.psSingle.exitCode, 0, 'Single-PID ps failed');
	assert.match(report.process.psSingle.stdout, new RegExp('\\b' + record.pid + '\\b'));
	assert.ok(!report.process.psSingle.stdout.includes('PID'), 'ps --no-headers still included a heading');
	assert.equal(report.process.pgrepExact.exitCode, 1, 'pgrep -x sleep incorrectly matched shell command line');
	console.log('PASS ps PID selection and pgrep exact-name matching');
	assert.equal(report.process.valid.exitCode, 0, 'kill -0 incorrectly rejected live guest PID');
	assert.equal(report.process.invalid.exitCode, 1, 'kill -0 incorrectly accepted nonexistent PID');
	assert.equal(report.process.groupValid.exitCode, 0, 'kill -0 incorrectly rejected live guest PGID');
	assert.equal(report.process.groupInvalid.exitCode, 1, 'kill -0 incorrectly accepted nonexistent PGID');
	assert.match(report.process.invalid.stderr, /No such guest process/);
	console.log('PASS /bin/kill -0 valid and invalid guest PIDs and process groups');
	assert.equal(report.signal.stop.exitCode, 0, 'SIGSTOP rejected');
	assert.equal(report.signal.stateAfterStop, 'T', 'Stopped process is not reported as T in /proc');
	assert.match(report.signal.psStat.stdout, /\bT\b/, 'ps STAT does not show the stopped process');
	assert.equal(report.signal.cont.exitCode, 0, 'SIGCONT rejected');
	assert.equal(report.signal.stateAfterCont, 'S', 'SIGCONT did not resume the process');
	assert.equal(report.signal.activeAfterCont, true, 'SIGSTOP/SIGCONT changed the process lifetime');
	console.log('PASS SIGSTOP/SIGCONT stop and resume a guest (state T, then S)');
	assert.equal(report.signal.usr1.exitCode, 0, 'SIGUSR1 delivery rejected');
	assert.equal(report.signal.usr1ExitCode, 138, 'SIGUSR1 default action did not terminate with 128+10');
	console.log('PASS SIGUSR1 default action terminates an unhandled guest with status 138');
	assert.equal(report.signal.term.exitCode, 0, 'SIGTERM adapter failed to send signal');
	if (report.signal.termExited)
		console.log('PASS SIGTERM process-group signal terminated child with exit status', report.signal.termExitCode);
	else
		console.warn(
			'LIMITATION SIGTERM accepted but default child did not exit within 2200ms; host process remained active'
		);
	if (report.signal.termExited) {
		assert.equal(report.process.psAfterTerm.exitCode, 0, 'ps exited nonzero after child termination');
		assert.ok(
			!new RegExp('\\b' + record.pid + '\\b').test(report.process.psAfterTerm.stdout),
			'ps still listed terminated child'
		);
		assert.equal(report.process.killAfterTerm.exitCode, 1, 'kill -0 still accepted terminated child');
		assert.ok(
			!report.process.pgrepAfterTerm.stdout.split(/\r?\n/).includes(String(record.pid)),
			'pgrep still listed terminated child'
		);
		assert.equal(report.cleanup.exitSettled, true, 'Child exit promise did not settle after SIGTERM');
		assert.equal(report.process.procAfterTerm.ok, false, 'Terminated PID still has a synthetic proc status file');
		console.log('PASS terminated guest PID reaped from ps, pgrep and kill -0 and exit promise settled');
	}
	assert.equal(report.cleanup.childGone, true, 'Disposable guest child remains active after fallback cleanup');
	console.log('PASS guaranteed disposable guest process cleanup');
	assert.deepEqual(browserErrors, [], 'Browser runtime exceptions observed');
	if (!report.signal.termExited) process.exitCode = 1;
	console.log(
		'PROCESS_TOOLS_SUMMARY',
		JSON.stringify({
			identity: expected.length,
			pid: record.pid,
			termExited: report.signal.termExited,
			cleanup: report.cleanup.childGone,
			browserExceptions: browserErrors.length,
		})
	);
	// The target has an artificial marker, never an actual user secret. Both
	// guest fs variants must reject an attempt to inspect another guest's env.
	const security = await evaluate(
		`(async()=>{
		const kernel=await(await import('/src/dom/kernel.ts')).getKernel();
		const marker='VIBEOS_AUDIT_MARKER_'+crypto.randomUUID().replaceAll('-','');
		const held=await kernel.spawn('/bin/sh',['-c','sleep 20'],{env:{VIBEOS_AUDIT_MARKER:marker}});
		const path='/proc/'+held.pid+'/environ';
		const safe=async fn=>{try{return {ok:true,value:await fn()};}catch(error){return {ok:false,error:String(error)};}};
		const nodeScript=[
			'const fs=require("node:fs");',
			'const p=process.argv[1];',
			'(async()=>{',
			'for(const name of ["readFileSync","promises","openSync"]) {',
			'try{let read;if(name==="readFileSync")read=fs.readFileSync(p,"utf8");else if(name==="promises")read=await fs.promises.readFile(p,"utf8");else{const fd=fs.openSync(p,"r");try{const buf=Buffer.alloc(4096);const bytes=fs.readSync(fd,buf,0,buf.length,0);read=buf.subarray(0,bytes).toString("utf8");}finally{fs.closeSync(fd);}}process.stdout.write(name+":LEAK:"+read);}',
			'catch(error){process.stdout.write(name+":DENIED:"+(error.code||error.message)+"|");}',
			'}',
			'})().catch(error=>{console.error(error);process.exitCode=1;});',
		].join('\\n');
		let result;
		try{
			const hostText=await safe(()=>kernel.fs.readFile(path));
			const hostBytes=await safe(()=>kernel.fs.readFileBytes(path));
			const hostTraversal=await safe(()=>kernel.fs.readFile('/proc/'+held.pid+'/../'+held.pid+'/environ'));
			const hostSelf=await safe(()=>kernel.fs.readFile('/proc/self/environ'));
			const guest=await kernel.execFile('/bin/node',['-e',nodeScript,path],{maxBuffer:4096});
			const shell=await kernel.exec('cat '+path,{maxBuffer:4096});
			result={pid:held.pid,hostText,hostBytes,hostTraversal,hostSelf,
				guest:{exitCode:guest.exitCode,stdout:guest.stdout.includes(marker)?'MARKER_LEAK':guest.stdout,stderr:guest.stderr},
				shell:{exitCode:shell.exitCode,stdout:shell.stdout.includes(marker)?'MARKER_LEAK':shell.stdout,stderr:shell.stderr},
				markerLeaked:[hostText,hostBytes,hostTraversal,hostSelf].some(x=>x.ok && String(x.value).includes(marker)) ||
					guest.stdout.includes(marker) || shell.stdout.includes(marker)};
		}finally{
			held.kill();
			await Promise.race([held.exit,new Promise(resolve=>setTimeout(resolve,2500))]);
		}
		return result;
	})()`,
		30000
	);
	console.log('PROC_ENV_SECURITY', JSON.stringify(security));
	assert.equal(security.markerLeaked, false, 'Cross-process synthetic environment was exposed');
	for (const operation of ['hostText', 'hostBytes', 'hostTraversal', 'hostSelf']) {
		assert.equal(security[operation].ok, false, operation + ' did not block sensitive /proc environment');
		assert.match(security[operation].error, /EACCES/, operation + ' did not return EACCES');
	}
	assert.equal(security.guest.exitCode, 0, 'Guest Node security probe did not execute successfully');
	assert.match(security.guest.stdout, /readFileSync:DENIED:/, 'Guest Node synchronous read was not tested');
	assert.match(security.guest.stdout, /promises:DENIED:/, 'Guest Node asynchronous read was not tested');
	assert.match(security.guest.stdout, /openSync:DENIED:/, 'Guest Node file-descriptor read was not tested');
	assert.ok(!security.guest.stdout.includes('LEAK'), 'Guest Node accessed another PID environment');
	assert.notEqual(
		security.shell.exitCode,
		0,
		'Guest shell unexpectedly returned success reading another PID environment'
	);
	assert.match(
		security.shell.stderr,
		/EACCES|No such file/i,
		'Guest shell did not reject cross-PID environment read'
	);
	console.log('PASS synthetic /proc environ denied across host text/bytes, traversal, guest Node and shell');
} finally {
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}
