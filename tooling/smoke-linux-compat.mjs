// Browser-kernel Linux compatibility audit. Run with the existing dev server and CDP browser.
// This audits capabilities instead of assuming that the JavaScript runtime is Linux.
// All test-created files live in a unique child of vibeos-linux-audit and are removed.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const endpoint = `http://127.0.0.1:${port}`;
const root = '/home/user/workspace/vibeos-linux-audit';
const runId = 'probe-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
const directory = root + '/' + runId;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const probes = [
	{ group: 'identity', name: 'uname', command: 'uname -a' },
	{ group: 'identity', name: 'uname-s', command: 'uname -s' },
	{ group: 'identity', name: 'id', command: 'id' },
	{ group: 'identity', name: 'id-u', command: 'id -u' },
	{ group: 'identity', name: 'hostname', command: 'hostname' },
	{ group: 'identity', name: 'groups', command: 'groups' },
	{ group: 'identity', name: 'whoami', command: 'whoami' },
	{ group: 'identity', name: 'pwd', command: 'pwd' },
	{ group: 'identity', name: 'env', command: 'env' },
	{ group: 'process', name: 'ps', command: 'ps' },
	{ group: 'process', name: 'ps-aux', command: 'ps aux' },
	{ group: 'process', name: 'jobs', command: 'jobs' },
	{ group: 'process', name: 'kill-help', command: 'kill -l' },
	{ group: 'filesystem', name: 'proc', command: 'ls /proc' },
	{ group: 'filesystem', name: 'dev', command: 'ls /dev' },
	{ group: 'filesystem', name: 'sys', command: 'ls /sys' },
	{ group: 'filesystem', name: 'etc', command: 'ls /etc' },
	{ group: 'filesystem', name: 'proc-self-status', command: 'cat /proc/self/status' },
	{ group: 'filesystem', name: 'etc-passwd', command: 'cat /etc/passwd' },
	{ group: 'filesystem', name: 'dev-null', command: 'printf ignored > /dev/null' },
	{ group: 'filesystem', name: 'dev-zero', command: 'head -c 3 /dev/zero | wc -c' },
	{ group: 'filesystem', name: 'stat', command: 'stat sample.txt' },
	{ group: 'filesystem', name: 'chmod', command: 'chmod 600 sample.txt' },
	{ group: 'filesystem', name: 'stat-after-chmod', command: 'stat sample.txt' },
	{ group: 'filesystem', name: 'symlink', command: 'ln -s sample.txt sample-link' },
	{ group: 'filesystem', name: 'symlink-read', command: 'readlink sample-link' },
	{ group: 'filesystem', name: 'symlink-cat', command: 'cat sample-link' },
	{ group: 'shell', name: 'pipeline', command: 'printf "alpha\\nbeta\\n" | grep beta' },
	{ group: 'shell', name: 'redirect', command: 'printf "REDIRECT_OK\\n" > redirected.txt' },
	{ group: 'shell', name: 'redirect-read', command: 'cat redirected.txt' },
	{ group: 'shell', name: 'append', command: 'printf "APPEND_OK\\n" >> redirected.txt' },
	{ group: 'shell', name: 'append-read', command: 'cat redirected.txt' },
	{ group: 'shell', name: 'conditional-and', command: 'true && printf AND_OK' },
	{ group: 'shell', name: 'conditional-or', command: 'false || printf OR_OK' },
	{ group: 'shell', name: 'variable', command: 'VIBEOS_PROBE=variable-ok; printf "%s" "$VIBEOS_PROBE"' },
	{ group: 'shell', name: 'subshell', command: '(cd nested && pwd); pwd' },
	{ group: 'shell', name: 'glob', command: 'printf "%s\\n" *.txt' },
	{ group: 'shell', name: 'exit-status', command: 'false; printf "status=%s" "$?"' },
	{ group: 'shell', name: 'background-jobs', command: 'true & wait; printf BG_OK' },
	{ group: 'shell', name: 'posix-sh', command: 'sh -c "printf POSIX_SH_OK"' },
	{ group: 'process', name: 'signal-invalid-pid', command: 'kill -0 999999' },
	{ group: 'filesystem', name: 'dev-null-char', command: 'ls -l /dev/null' },
	{ group: 'filesystem', name: 'symlink-ls', command: 'ls -l sample-link' },
	{
		group: 'filesystem',
		name: 'umask',
		command: 'umask 077; printf x > umask-probe.txt; ls -l umask-probe.txt; umask; rm umask-probe.txt',
	},
	{ group: 'filesystem', name: 'etc-write-denied', command: 'printf x > /etc/hostname; printf "status=%s" "$?"' },
	{ group: 'shell', name: 'redirect-missing-dir', command: 'printf x > missing/f; printf "status=%s" "$?"' },
	{ group: 'process', name: 'pid-vars', command: "sh -c 'echo $PPID'; echo $$" },
	{
		group: 'process',
		name: 'signal-term-status',
		command: 'sh -c \'kill -TERM $$; sleep 2\'; printf "status=%s" "$?"',
	},
	{ group: 'process', name: 'signal-kill-status', command: 'sh -c \'kill -9 $$; sleep 2\'; printf "status=%s" "$?"' },
	{
		group: 'process',
		name: 'signal-usr1-status',
		command: 'sh -c \'kill -USR1 $$; sleep 2\'; printf "status=%s" "$?"',
	},
	{
		group: 'node',
		name: 'node-binary-fs',
		command:
			"node -e \"const fs=require('fs');fs.writeFileSync('bin.dat',Buffer.from([0,255,10]));fs.appendFileSync('bin.dat',Buffer.from([254]));" +
			"fs.writeFileSync('b64.txt','aGk=','base64');console.log(fs.readFileSync('bin.dat').toString('hex'),fs.readFileSync('b64.txt','utf8'));" +
			"fs.unlinkSync('bin.dat');fs.unlinkSync('b64.txt')\"",
	},
	{
		group: 'node',
		name: 'node-metadata',
		command:
			"node -e \"const fs=require('fs');fs.writeFileSync('nm.txt','x');fs.chmodSync('nm.txt',0o400);" +
			"let w;try{fs.accessSync('nm.txt',fs.constants.W_OK);w='writable'}catch(e){w=e.code}" +
			"fs.symlinkSync('nm.txt','nm-link');const s=fs.statSync('nm.txt');" +
			"console.log((s.mode&0o777).toString(8),s.uid,w,require('path').basename(fs.realpathSync('nm-link')),fs.lstatSync('nm-link').isSymbolicLink(),fs.statSync('/dev/null').isCharacterDevice());" +
			"fs.unlinkSync('nm-link');fs.unlinkSync('nm.txt')\"",
	},
];
const supportedIf = {
	uname: (r) => r.exitCode === 0 && r.stdout.trim().length > 0,
	'uname-s': (r) => r.exitCode === 0 && r.stdout.trim().length > 0,
	id: (r) => r.exitCode === 0 && /uid=/.test(r.stdout),
	'id-u': (r) => r.exitCode === 0 && r.stdout.trim() === '1000',
	hostname: (r) => r.exitCode === 0 && r.stdout.trim() === 'vibeos',
	groups: (r) => r.exitCode === 0 && r.stdout.trim() === 'user',
	whoami: (r) => r.exitCode === 0 && !!r.stdout.trim(),
	pwd: (r) => r.exitCode === 0 && r.stdout.trim() === directory,
	env: (r) => r.exitCode === 0 && /(?:PATH|HOME)=/.test(r.stdout),
	ps: (r) => r.exitCode === 0 && !!r.stdout.trim(),
	'ps-aux': (r) => r.exitCode === 0 && !!r.stdout.trim(),
	jobs: (r) => r.exitCode === 0,
	'kill-help': (r) => r.exitCode === 0,
	proc: (r) => r.exitCode === 0,
	dev: (r) => r.exitCode === 0,
	sys: (r) => r.exitCode === 0,
	etc: (r) => r.exitCode === 0,
	'proc-self-status': (r) => r.exitCode === 0 && /(?:Name|Pid|State):/.test(r.stdout),
	'etc-passwd': (r) => r.exitCode === 0 && /user:/.test(r.stdout),
	'dev-null': (r) => r.exitCode === 0,
	'dev-zero': (r) => r.exitCode === 0 && r.stdout.trim() === '3',
	stat: (r) => r.exitCode === 0 && !!r.stdout.trim(),
	chmod: (r) => r.exitCode === 0,
	'stat-after-chmod': (r) => r.exitCode === 0 && /(?:0600|-rw-------)/.test(r.stdout),
	symlink: (r) => r.exitCode === 0,
	'symlink-read': (r) => r.exitCode === 0 && r.stdout.trim() === 'sample.txt',
	'symlink-cat': (r) => r.exitCode === 0 && r.stdout.includes('AUDIT_SAMPLE_OK'),
	pipeline: (r) => r.exitCode === 0 && r.stdout.trim() === 'beta',
	redirect: (r) => r.exitCode === 0,
	'redirect-read': (r) => r.exitCode === 0 && r.stdout.includes('REDIRECT_OK'),
	append: (r) => r.exitCode === 0,
	'append-read': (r) => r.exitCode === 0 && r.stdout.includes('REDIRECT_OK') && r.stdout.includes('APPEND_OK'),
	'conditional-and': (r) => r.exitCode === 0 && r.stdout.includes('AND_OK'),
	'conditional-or': (r) => r.exitCode === 0 && r.stdout.includes('OR_OK'),
	variable: (r) => r.exitCode === 0 && r.stdout.includes('variable-ok'),
	subshell: (r) => r.exitCode === 0 && r.stdout.includes(directory + '/nested') && r.stdout.includes(directory),
	glob: (r) => r.exitCode === 0 && r.stdout.includes('sample.txt'),
	'exit-status': (r) => r.exitCode === 0 && r.stdout.includes('status=1'),
	'background-jobs': (r) => r.exitCode === 0 && r.stdout.includes('BG_OK'),
	'posix-sh': (r) => r.exitCode === 0 && r.stdout.includes('POSIX_SH_OK'),
	'signal-invalid-pid': (r) =>
		r.exitCode === 1 && /(?:no such (?:guest )?process|ESRCH|not found: 999999)/i.test(r.stderr),
	'dev-null-char': (r) => r.exitCode === 0 && /^crw-rw-rw- 1 root root\s/.test(r.stdout),
	'symlink-ls': (r) => r.exitCode === 0 && /^lrwxrwxrwx .* sample-link -> sample\.txt\s*$/.test(r.stdout),
	umask: (r) => r.exitCode === 0 && /^-rw------- 1 user user /.test(r.stdout) && /^0077$/m.test(r.stdout),
	'etc-write-denied': (r) => r.stdout === 'status=1' && /\/etc\/hostname: Permission denied/.test(r.stderr),
	'redirect-missing-dir': (r) => r.stdout === 'status=1' && /missing\/f: No such file or directory/.test(r.stderr),
	'pid-vars': (r) => {
		const [parent, self] = r.stdout.trim().split('\n');
		return r.exitCode === 0 && /^[1-9]\d*$/.test(self ?? '') && parent === self;
	},
	'signal-term-status': (r) => r.exitCode === 0 && r.stdout === 'status=143',
	'signal-kill-status': (r) => r.exitCode === 0 && r.stdout === 'status=137',
	'signal-usr1-status': (r) => r.exitCode === 0 && r.stdout === 'status=138',
	'node-binary-fs': (r) => r.exitCode === 0 && r.stdout.trim() === '00ff0afe hi',
	'node-metadata': (r) => r.exitCode === 0 && r.stdout.trim() === '400 1000 EACCES nm.txt true true',
};
const encode = (value) => JSON.stringify(value);
const compact = (value) =>
	typeof value === 'string' && value.length > 900 ? value.slice(0, 900) + ' [truncated]' : value;
let page;
let socket;
let seq = 0;
const pending = new Map();
const exceptions = [];
const send = (method, params = {}, timeoutMs = 45000) =>
	new Promise((resolve, reject) => {
		const id = ++seq;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP ' + method + ' timed out'));
		}, timeoutMs);
		pending.set(id, {
			resolve: (v) => {
				clearTimeout(timer);
				resolve(v);
			},
			reject: (e) => {
				clearTimeout(timer);
				reject(e);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression, timeoutMs = 45000) => {
	const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
	if (reply.exceptionDetails)
		throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
	return reply.result.value;
};
const waitFor = async (expression, condition, label) => {
	for (let i = 0; i < 100; i++) {
		if (condition(await evaluate(expression))) return;
		await pause(150);
	}
	throw Error('Timed out waiting for ' + label);
};
const audit = { directory, results: [], regressions: [], cleanup: null, system: null, exceptions };
let basePreexisting = true;
const browserCall = async (expression, timeoutMs = 45000) => evaluate(expression, timeoutMs);
try {
	const created = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Unable to open disposable Chrome CDP tab');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.method === 'Runtime.exceptionThrown')
			exceptions.push(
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
		'vibeOS desktop boot'
	);
	audit.system = await browserCall(
		'({crossOriginIsolated,opfs:typeof navigator.storage?.getDirectory==="function",userAgent:navigator.userAgent})'
	);
	assert.equal(audit.system.crossOriginIsolated, true, 'Kernel needs COOP/COEP, not a shell feature failure');
	assert.equal(audit.system.opfs, true, 'Kernel needs OPFS, not a shell feature failure');
	console.log('RUNTIME', encode(audit.system));
	const setup = await browserCall(
		`(async()=>{
		const fs=await import('/src/dom/fsPromises.ts');
		const k=await (await import('/src/dom/kernel.ts')).getKernel();
		const base=${encode(root)};
		const dir=${encode(directory)};
		const parent='/home/user/workspace';
		const names=await fs.readdir(parent);
		if(!names.includes('vibeos-linux-audit'))await fs.mkdir(base,{recursive:false});
		const entries=await fs.readdir(base);
		if(entries.includes(${encode(runId)}))throw Error('Audit directory already exists, refusing to overwrite user data');
		await fs.mkdir(dir,{recursive:false});
		await fs.mkdir(dir+'/nested',{recursive:false});
		await fs.writeFile(dir+'/sample.txt','AUDIT_SAMPLE_OK\\n');
		return {ok:true,pids:k.pids(),basePreexisting:names.includes('vibeos-linux-audit')};
	})()`,
		60000
	);
	basePreexisting = setup.basePreexisting;
	console.log('SETUP', encode(setup));
	for (const probe of probes) {
		let response;
		try {
			response = await browserCall(
				`(async()=>{
				const kernel=await(await import('/src/dom/kernel.ts')).getKernel();
				const controller=new AbortController();
				const stop=setTimeout(()=>controller.abort(),8000);
				try{return await kernel.exec(${encode(probe.command)},{cwd:${encode(directory)},signal:controller.signal,maxBuffer:8192});}
				finally{clearTimeout(stop);}
			})()`,
				15000
			);
		} catch (error) {
			response = { error: String(error), exitCode: null, stdout: '', stderr: '' };
		}
		const passes = Boolean(supportedIf[probe.name](response));
		const record = {
			group: probe.group,
			name: probe.name,
			command: probe.command,
			status: passes ? 'supported' : 'missing-or-incomplete',
			exitCode: response.exitCode ?? null,
			stdout: compact(response.stdout ?? ''),
			stderr: compact(response.stderr ?? ''),
			error: compact(response.error ?? ''),
		};
		audit.results.push(record);
		console.log((passes ? 'SUPPORTED ' : 'MISSING   ') + probe.name + ' ' + encode(record));
	}
	const chmod = audit.results.find((item) => item.name === 'chmod');
	const mode = audit.results.find((item) => item.name === 'stat-after-chmod');
	if (chmod?.status === 'supported' && mode?.status !== 'supported') {
		chmod.status = 'missing-or-incomplete';
		chmod.error = 'chmod exited 0, but subsequent stat did not reflect requested 0600 permissions';
		console.log('CORRECTION chmod ' + encode(chmod));
	}
	// Isolated cwd tests do not create files outside the audit root.
	for (const [name, cwd] of [
		['nested-cwd', directory + '/nested'],
		['parent-cwd', directory],
	]) {
		const result = await browserCall(
			`(async()=>{const k=await(await import('/src/dom/kernel.ts')).getKernel();return k.exec('pwd',{cwd:${encode(cwd)}});})()`
		);
		const ok = result.exitCode === 0 && result.stdout.trim() === cwd;
		const record = {
			group: 'process',
			name,
			command: 'pwd',
			status: ok ? 'supported' : 'missing-or-incomplete',
			exitCode: result.exitCode,
			stdout: compact(result.stdout),
			stderr: compact(result.stderr),
		};
		audit.results.push(record);
		console.log((ok ? 'SUPPORTED ' : 'MISSING   ') + name + ' ' + encode(record));
	}
	// Native host entry points are a separate compatibility dimension from shell commands.
	const native = await browserCall(`(async()=>{
		const k=await(await import('/src/dom/kernel.ts')).getKernel();
		const commands={};
		for(const [name,args] of [['uname',['-a']],['id',['-u']],['hostname',[]],['groups',[]]]){
			try{commands[name]=await k.execFile('/bin/'+name,args,{cwd:${encode(directory)}});}
			catch(error){commands[name]={error:String(error)};}
		}
		return {pids:k.pids(),shell:await k.execFile('/bin/sh',['-c','printf NATIVE_SH_OK'],{cwd:${encode(directory)}}),commands};
	})()`);
	audit.results.push({
		group: 'process',
		name: 'native-shell-execFile',
		status:
			native.shell.exitCode === 0 && native.shell.stdout.includes('NATIVE_SH_OK')
				? 'supported'
				: 'missing-or-incomplete',
		command: '/bin/sh -c printf',
		...native.shell,
	});
	console.log('NATIVE', encode(native));
	for (const [name, expected] of [
		['uname', /vibeOS/],
		['id', /^1000\s*$/],
		['hostname', /^vibeos\s*$/],
		['groups', /^user\s*$/],
	]) {
		const outcome = native.commands[name];
		const ok = outcome?.exitCode === 0 && expected.test(outcome?.stdout ?? '');
		audit.results.push({
			group: 'process',
			name: 'host-binary-' + name,
			command: 'kernel.execFile(' + name + ')',
			status: ok ? 'supported' : 'missing-or-incomplete',
			...outcome,
		});
		console.log((ok ? 'SUPPORTED ' : 'MISSING   ') + 'host-binary-' + name + ' ' + encode(outcome));
	}
	const identities = await browserCall(`(async()=>{
		const tools=await import('/src/dom/processTools.ts');
		return {
			uname:tools.runGuestIdentityTool('uname',['-a']),
			id:tools.runGuestIdentityTool('id',['-u']),
			hostname:tools.runGuestIdentityTool('hostname'),
			groups:tools.runGuestIdentityTool('groups'),
			unknownUser:tools.runGuestIdentityTool('id',['nonexistent']),
			invalidSignal:tools.runGuestIdentityTool('hostname',['--set','dangerous']),
		};
	})()`);
	console.log('HOST_IDENTITY', encode(identities));
	const identityValid =
		identities.uname.stdout.includes('vibeOS') &&
		identities.id.stdout.trim() === '1000' &&
		identities.hostname.stdout.trim() === 'vibeos' &&
		identities.groups.stdout.trim() === 'user' &&
		identities.unknownUser.status !== 0 &&
		identities.invalidSignal.status !== 0;
	audit.results.push({
		group: 'process',
		name: 'host-identity-entry',
		command: 'runGuestIdentityTool',
		status: identityValid ? 'supported' : 'missing-or-incomplete',
	});
	if (!identityValid) audit.regressions.push('runGuestIdentityTool returned inconsistent guest identity');
	const fsHost = await browserCall(
		`(async()=>{
		const fs=await import('/src/dom/fsPromises.ts');
		const base=${encode(directory)};
		const sample=base+'/sample.txt';
		const copied=base+'/copy.txt';
		const attempt=async fn=>{try{return {ok:true,value:await fn()};}catch(error){return {ok:false,error:String(error)};}};
		const original=await fs.readFile(sample,'utf8');
		const exists=await attempt(()=>fs.access(sample,fs.constants.F_OK));
		const nonexistent=await attempt(()=>fs.access(base+'/does-not-exist',fs.constants.F_OK));
		const readPermission=await attempt(()=>fs.access(sample,fs.constants.R_OK));
		const stat=await attempt(async()=>{const result=await fs.stat(sample);return {mode:result.mode,size:result.size,regular:result.isFile()};});
		const lstat=await attempt(async()=>{const result=await fs.lstat(sample);return {mode:result.mode,size:result.size,regular:result.isFile()};});
		const chmod=await attempt(()=>fs.chmod(sample,0o600));
		const chown=await attempt(()=>fs.chown(sample,1000,1000));
		const utimes=await attempt(()=>fs.utimes(sample,new Date(),new Date()));
		const statfs=await attempt(()=>fs.statfs(base));
		const modeAfter=(await fs.stat(sample)).mode;
		await fs.writeFile(base+'/read-only.txt','RO\\n');
		await fs.chmod(base+'/read-only.txt',0o400);
		const writeDenied=await attempt(()=>fs.access(base+'/read-only.txt',fs.constants.W_OK));
		const symlink=await attempt(()=>fs.symlink('sample.txt',base+'/link.txt'));
		const linkTarget=await attempt(()=>fs.readlink(base+'/link.txt'));
		const linkStat=await attempt(async()=>(await fs.lstat(base+'/link.txt')).isSymbolicLink());
		const linkRealpath=await attempt(()=>fs.realpath(base+'/link.txt'));
		const hardlink=await attempt(()=>fs.link(sample,base+'/hardlink.txt'));
		const invalidMode=await attempt(()=>fs.chmod(sample,-1));
		const selfCopy=await attempt(()=>fs.copyFile(sample,sample));
		const exclusiveFirst=await attempt(()=>fs.copyFile(sample,copied,fs.constants.COPYFILE_EXCL));
		const exclusiveSecond=await attempt(()=>fs.copyFile(sample,copied,fs.constants.COPYFILE_EXCL));
		const copyContents=await fs.readFile(copied,'utf8');
		const opendir=await fs.readdir(base,{withFileTypes:true});
		return {original,exists,nonexistent,readPermission,stat,lstat,chmod,modeAfter,writeDenied,chown,utimes,statfs,symlink,linkTarget,linkStat,linkRealpath,sample,hardlink,invalidMode,selfCopy,exclusiveFirst,exclusiveSecond,copyContents,dirents:opendir.map(x=>({name:x.name,file:x.isFile(),directory:x.isDirectory(),symlink:x.isSymbolicLink()}))};
	})()`,
		30000
	);
	console.log('HOST_FS', encode(fsHost));
	const hostRequirements = [
		['existence', fsHost.exists.ok && !fsHost.nonexistent.ok && /ENOENT/.test(fsHost.nonexistent.error)],
		['permissions', fsHost.readPermission.ok && !fsHost.writeDenied.ok && /EACCES/.test(fsHost.writeDenied.error)],
		[
			'metadata',
			fsHost.stat.ok &&
				fsHost.lstat.ok &&
				fsHost.stat.value.mode === fsHost.lstat.value.mode &&
				fsHost.stat.value.size === 16,
		],
		[
			'modes',
			fsHost.chmod.ok && fsHost.modeAfter === 0o100600 && fsHost.chown.ok && fsHost.utimes.ok && fsHost.statfs.ok,
		],
		['unsupported', !fsHost.hardlink.ok && /ENOSYS/.test(fsHost.hardlink.error)],
		[
			'symlink',
			fsHost.symlink.ok &&
				fsHost.linkTarget.value === 'sample.txt' &&
				fsHost.linkStat.value === true &&
				fsHost.linkRealpath.value === fsHost.sample,
		],
		['invalid-mode', !fsHost.invalidMode.ok && /RangeError/.test(fsHost.invalidMode.error)],
		[
			'copy',
			!fsHost.selfCopy.ok &&
				fsHost.exclusiveFirst.ok &&
				!fsHost.exclusiveSecond.ok &&
				/EEXIST/.test(fsHost.exclusiveSecond.error) &&
				fsHost.copyContents === fsHost.original,
		],
	];
	for (const [name, ok] of hostRequirements) {
		audit.results.push({
			group: 'host-fs',
			name: 'host-' + name,
			command: 'fsPromises host API',
			status: ok ? 'supported' : 'missing-or-incomplete',
		});
		if (!ok) audit.regressions.push('host-fs ' + name + ': API violated verified contract');
	}
	try {
		const processProbe = await browserCall(
			`(async()=>{
			const k=await(await import('/src/dom/kernel.ts')).getKernel();
			const child=await k.spawn('/bin/sh',['-c','sleep 5'],{cwd:${encode(directory)}});
			try{
				const active=k.pids().includes(child.pid);
				const killed=k.kill(child.pid);
				const code=await Promise.race([child.exit,new Promise(resolve=>setTimeout(()=>resolve('timeout'),2000))]);
				return {pid:child.pid,active,killed,code};
			}finally{try{child.kill();}catch{}}
		})()`,
			8000
		);
		const status =
			processProbe.active && processProbe.killed && processProbe.code !== 'timeout'
				? 'supported'
				: 'missing-or-incomplete';
		audit.results.push({
			group: 'process',
			name: 'kernel-pid-kill-api',
			command: 'kernel.spawn + k.pids + k.kill (own child)',
			status,
			...processProbe,
		});
		console.log('KERNEL_PROCESS', encode(processProbe));
	} catch (error) {
		audit.results.push({
			group: 'process',
			name: 'kernel-pid-kill-api',
			command: 'kernel.spawn + k.pids + k.kill (own child)',
			status: 'missing-or-incomplete',
			error: String(error),
		});
		console.log('KERNEL_PROCESS_ERROR', String(error));
	}
	// Signal dispositions, stop/continue, PTY job control and concurrent guest
	// writers go through the kernel API because they need timing control.
	const kernelCases = {
		'signal-handler': {
			command: 'node: process.on(SIGUSR1) then exit(7)',
			body: `const p=await k.spawn('/bin/node',['-e','process.on("SIGUSR1",()=>{console.log("GOT_USR1");process.exit(7)});setInterval(()=>{},1000)'],{cwd});const out=text(p.stdout);await sleep(1000);k.jobs.deliver(p.pid,'SIGUSR1');const code=await race(p.exit);return {code,out:await out};`,
			ok: (r) => r.code === 7 && r.out === 'GOT_USR1\n',
		},
		'signal-default-term': {
			command: 'node busy loop, SIGTERM without handler',
			body: `const p=await k.spawn('/bin/node',['-e','for(;;){}'],{cwd});await sleep(800);k.jobs.deliver(p.pid,'SIGTERM');return {code:await race(p.exit)};`,
			ok: (r) => r.code === 143,
		},
		'signal-shell-int': {
			command: 'dsh -c "sleep 5; echo after", SIGINT',
			body: `const p=await k.spawn('/bin/dsh',['-c','sleep 5; echo after'],{cwd});const out=text(p.stdout);await sleep(800);k.jobs.deliver(p.pid,'SIGINT');const code=await race(p.exit);return {code,out:await out};`,
			ok: (r) => r.code === 130 && r.out === '',
		},
		'signal-stop-cont': {
			command: 'SIGSTOP freezes a ticking writer, SIGCONT resumes it',
			body: `const f=cwd+'/ticks.txt';const p=await k.spawn('/bin/node',['-e','let n=0;setInterval(()=>require("fs").writeFileSync("ticks.txt",String(++n)),50)'],{cwd});await sleep(1200);k.jobs.deliver(p.pid,'SIGSTOP');await sleep(300);const stopped=/State:.(.)/.exec(await k.fs.readFile('/proc/'+p.pid+'/status'))?.[1];const a=Number(await k.fs.readFile(f));await sleep(700);const b=Number(await k.fs.readFile(f));k.jobs.deliver(p.pid,'SIGCONT');await sleep(700);const resumed=/State:.(.)/.exec(await k.fs.readFile('/proc/'+p.pid+'/status'))?.[1];const c=Number(await k.fs.readFile(f));k.jobs.deliver(p.pid,'SIGKILL');return {stopped,a,b,resumed,c,code:await race(p.exit)};`,
			ok: (r) => r.stopped === 'T' && r.b - r.a <= 1 && r.resumed === 'S' && r.c > r.b && r.code === 137,
		},
		'pty-job-control': {
			command: 'interactive dsh: ^C, ^Z, jobs, fg, ^C',
			body: `const p=await k.spawn('/bin/dsh',[],{cwd,pty:{cols:120,rows:30}});let o='';const d=new TextDecoder();for(const s of [p.stdout,p.stderr])(async()=>{const r=s.getReader();for(;;){const {done,value}=await r.read();if(done)return;o+=d.decode(value)}})();const w=s=>p.master.masterWrite(new TextEncoder().encode(s));await sleep(1500);w('sleep 5; echo after\\n');await sleep(700);w('\\x03');await sleep(1200);w('echo int=$?\\n');await sleep(800);w('sh -c "sleep 30; echo late"\\n');await sleep(2000);w('\\x1a');await sleep(800);w('echo stp=$?\\n');await sleep(600);w('jobs\\n');await sleep(800);w('fg\\n');await sleep(1200);w('\\x03');await sleep(1500);w('echo fg=$?\\n');await sleep(800);w('exit\\n');await race(p.exit);return {screen:o.replace(/\\x1b\\[[0-9;?]*[a-zA-Z]/g,'')};`,
			ok: (r) =>
				/int=130/.test(r.screen) &&
				!/\nafter/.test(r.screen) &&
				/\[1\]\+\s+Stopped\s+\S*sh -c "?sleep 30; echo late/.test(r.screen) &&
				/stp=148/.test(r.screen) &&
				/fg=130/.test(r.screen) &&
				!/late/.test(r.screen.replace(/sleep 30; echo late/g, '')),
			timeoutMs: 40000,
		},
		'parallel-guest-writers': {
			command: '6 guest Node processes write private and shared files concurrently',
			body: `const script=i=>'const fs=require("fs");for(let n=0;n<40;n++){fs.writeFileSync("w'+i+'.txt","w'+i+':"+n);fs.appendFileSync("shared.log","'+i+'\\\\n");if(!fs.existsSync("w'+i+'.txt"))throw Error("lost w'+i+'");fs.statSync("w'+i+'.txt")}';const ps=await Promise.all([0,1,2,3,4,5].map(i=>k.spawn('/bin/node',['-e',script(i)],{cwd})));const errs=await Promise.all(ps.map(p=>text(p.stderr)));const codes=await Promise.all(ps.map(p=>race(p.exit,30000)));const files=await Promise.all([0,1,2,3,4,5].map(i=>k.fs.readFile(cwd+'/w'+i+'.txt')));const lines=(await k.fs.readFile(cwd+'/shared.log')).trim().split('\\n');return {codes,errs:errs.filter(Boolean),files,lines:lines.length,each:[0,1,2,3,4,5].map(i=>lines.filter(l=>l===String(i)).length)};`,
			ok: (r) =>
				r.codes.every((c) => c === 0) &&
				r.errs.length === 0 &&
				r.files.every((f, i) => f === 'w' + i + ':39') &&
				r.lines > 0 &&
				r.each.every((n) => n > 0),
			timeoutMs: 60000,
		},
	};
	for (const [name, item] of Object.entries(kernelCases)) {
		let value;
		try {
			value = await browserCall(
				`(async()=>{
				const k=await(await import('/src/dom/kernel.ts')).getKernel();
				const cwd=${encode(directory)};
				const sleep=ms=>new Promise(r=>setTimeout(r,ms));
				const race=(p,ms=5000)=>Promise.race([p,sleep(ms).then(()=>'timeout')]);
				const text=async s=>{let o='';const d=new TextDecoder();const r=s.getReader();for(;;){const {done,value}=await r.read();if(done)return o;o+=d.decode(value)}};
				${item.body}
			})()`,
				item.timeoutMs ?? 20000
			);
		} catch (error) {
			value = { error: String(error) };
		}
		const ok = !value.error && Boolean(item.ok(value));
		audit.results.push({
			group: 'process',
			name,
			command: item.command,
			status: ok ? 'supported' : 'missing-or-incomplete',
			stdout: compact(encode(value)),
		});
		console.log((ok ? 'SUPPORTED ' : 'MISSING   ') + name + ' ' + encode(value).slice(0, 900));
	}
	// Confirmed working baseline operations are regression checks. Unsupported
	// Linux features above remain informational, not failed smoke assertions.
	for (const [name, expected] of [
		['whoami', /^user\s*$/],
		['pwd', /vibeos-linux-audit\/probe-/],
		['pipeline', /beta/],
		['redirect-read', /REDIRECT_OK/],
		['append-read', /REDIRECT_OK\s+APPEND_OK/],
		['conditional-and', /AND_OK/],
		['variable', /variable-ok/],
		['parent-cwd', /vibeos-linux-audit\/probe-/],
		['chmod', /^$/],
		['stat-after-chmod', /0600/],
		['symlink-cat', /AUDIT_SAMPLE_OK/],
		['dev-zero', /^3\s*$/],
		['proc-self-status', /State:/],
		['umask', /0077/],
		['etc-write-denied', /status=1/],
		['signal-term-status', /status=143/],
		['node-metadata', /EACCES/],
		['node-binary-fs', /00ff0afe hi/],
		['parallel-guest-writers', /"codes":\[0,0,0,0,0,0\]/],
	]) {
		const result = audit.results.find((entry) => entry.name === name);
		if (result?.status !== 'supported' || !expected.test(result.stdout))
			audit.regressions.push(name + ': previously supported behavior failed');
	}
	if (native.shell.exitCode !== 0 || !native.shell.stdout.includes('NATIVE_SH_OK'))
		audit.regressions.push('native-shell-execFile: /bin/sh execFile baseline failed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			const outcome = await browserCall(
				`(async()=>{
				const fs=await import('/src/dom/fsPromises.ts');
				const path=${encode(directory)};
				const names=await fs.readdir(${encode(root)});
				if(!names.includes(${encode(runId)}))return 'not-created';
				await fs.rm(path,{recursive:true});
				if(!${encode(basePreexisting)} && (await fs.readdir(${encode(root)})).length===0){
					await fs.rmdir(${encode(root)});
					return 'removed-own-subdirectory-and-new-empty-root';
				}
				return 'removed-own-subdirectory';
			})()`,
				30000
			);
			audit.cleanup = outcome;
		} catch (error) {
			audit.cleanup = 'FAILED: ' + String(error);
		}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
	const supported = audit.results.filter((result) => result.status === 'supported');
	const missing = audit.results.filter((result) => result.status !== 'supported');
	console.log(
		'AUDIT_SUMMARY',
		encode({
			supported: supported.length,
			missing: missing.length,
			probes: audit.results.length,
			missingNames: missing.map((result) => result.name),
			cleanup: audit.cleanup,
			regressions: audit.regressions,
			exceptions: exceptions.length,
		})
	);
	console.log(
		'PRIORITIES: 1) Real /proc, /dev, /sys mounts with useful process/device views; 2) POSIX uid/gid and metadata/permissions; 3) symlink and chmod support; 4) process groups/signals/jobs; 5) shell parser/redirection/exit status fidelity, based on missing probes above.'
	);
}
if (!['removed-own-subdirectory', 'removed-own-subdirectory-and-new-empty-root', 'not-created'].includes(audit.cleanup))
	process.exitCode = 1;
if (audit.regressions.length) process.exitCode = 1;
