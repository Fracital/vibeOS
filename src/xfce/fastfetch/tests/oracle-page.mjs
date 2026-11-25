// Capture unmodified fastfetch.wasm stdout/stderr via the kernel's pty/pipe.
// No output normalization: store byte arrays, including terminal controls.
const cases = [
	{ id: 'default-pipe', args: [], tty: false },
	{ id: 'default-tty', args: [], tty: true },
	{ id: 'logo-none', args: ['--logo', 'none'], tty: true },
	{ id: 'pipe-flag', args: ['--pipe'], tty: true },
	{ id: 'json', args: ['--format', 'json'], tty: false },
	{ id: 'config', args: ['-c', '/usr/share/fastfetch/presets/neofetch.jsonc'], tty: false },
	{ id: 'version', args: ['--version'], tty: false },
	{ id: 'structure', args: ['--list-structure'], tty: false },
	{ id: 'print-structure', args: ['--print-structure'], tty: false },
	{ id: 'subset', args: ['-s', 'OS:Kernel:Memory:Disk'], tty: false },
	{ id: 'extra-modules', args: ['-s', 'Loadavg:Users', '--format', 'json'], tty: false },
	{ id: 'errors', args: ['-s', 'GPU:LocalIp:Battery:PowerAdapter:Loadavg:Users', '--show-errors', '--logo', 'none'], tty: true },
	{ id: 'no-logo-pipe', args: ['--logo', 'none'], tty: false },
	{ id: 'pipe-false', args: ['--pipe', 'false', '--logo', 'none'], tty: false },
	{ id: 'gpu-positive', args: ['-s','GPU','--format','json'], tty:false, gpu:true },
	{ id: 'gpu-text', args: ['-s','GPU','--logo','none'], tty:true, gpu:true },
	{ id: 'terminal-font-positive', args: ['-s','Shell:Terminal:TerminalFont','--format','json'], tty:false, terminalParent:true },
	{ id: 'help', args: ['--help','logo'], tty:false },
	{ id: 'list-modules', args: ['--list-modules'], tty:false },
	{ id: 'logo-padding', args: ['-s','OS','--logo-padding-right','1'], tty:false },
	{ id: 'key-format', args: ['-s','Kernel','--logo','none','--kernel-format','{name} {release} {?release}yes{?}'], tty:false },
	{ id: 'no-color', args: [], tty: true, env: { NO_COLOR: '1' } },
];
const results = [];
const clock = new BroadcastChannel('fastfetch-clock-oracle');
const clockRecords = [];
clock.onmessage = ({data})=>clockRecords.push(data);
const decode = new TextDecoder();
function traceProcFs(kernel) {
	const fs = kernel.procfs;
	const paths = new Map(fs.mounts().map(([path, ino]) => [ino, path]));
	for (const [path, ino] of kernel.fs.mounts()) paths.set(ino, path);
	function pathOf(ino) {
		if (paths.has(ino)) return paths.get(ino);
		const node = fs.fixed.get(ino);
		if (node) return pathOf(node.parent) + '/' + node.name;
		if (ino >= 0x48000000) {
			const n = ino - 0x48000000;
			const name = ['', 'stat', 'cmdline', 'comm', 'exe', 'status', 'loginuid', 'fd'][n % 16];
			return '/proc/' + Math.floor(n / 16) + (name ? '/' + name : '');
		}
		return String(ino);
	}
	let active;
	const run = fs.run;
	fs.run = function(pid, op, a, b, args) {
		const r = run.call(this, pid, op, a, b, args);
		if (active && pid === active.pid) {
			const path = pathOf(args.ino);
			if (op === 11 && r.value >= 0) {
				const data = this.handles.get(r.value)?.data;
				if (data) {
					active.files[path] = decode.decode(data);
					if(path === '/proc/uptime') active.now = Date.now();
				}
			} else if (op === 10 && r.value === 0) {
				active.dirs[path] = JSON.parse(decode.decode(r.bytes)).entries.map(x => x[0]);
			} else if(op === 6 && r.value === 0) {
				active.links[path] = JSON.parse(decode.decode(r.bytes)).target;
			}
		}
		return r;
	};
	const request = fs.request;
	fs.request = function(pid, op, a, b, payload) {
		const r = request.call(this,pid,op,a,b,payload);
		if (active && pid === active.pid && op === 19 && r?.value === 0) {
			const n = new DataView(payload.buffer,payload.byteOffset,4).getUint32(0,true);
			const ino = JSON.parse(decode.decode(payload.subarray(4,4+n))).ino;
			active.stats[pathOf(ino)] = JSON.parse(decode.decode(r.bytes));
		}
		return r;
	};
	return {start(pid) {active={pid,files:{},dirs:{},links:{},stats:{},now:Date.now()};}, stop(){const result=active;active=undefined;return result;}};
}
try {
	const session = await window.vibeosSession.ready;
	const trace = traceProcFs(session.kernel);
	const settings = {};
	for (const [channel, property] of [
		['xsettings','/Net/ThemeName'], ['xsettings','/Net/IconThemeName'], ['xsettings','/Gtk/FontName'],
		['xsettings','/Gtk/CursorThemeName'], ['xsettings','/Gtk/CursorThemeSize'], ['xfwm4','/general/theme']
	]) {
		const r = await session.xfconfQuery(['-c',channel,'-p',property]);
		if(r.code === 0) settings[channel+':'+property]=r.stdout.trim();
	}
	const version = await session.run(['xfce4-session','--version']);
	const terminalVersion = await session.run(['xfce4-terminal','--version']);
	const mono = await session.xfconfQuery(['-c','xsettings','-p','/Gtk/MonospaceFontName']);
	if(mono.code===0)settings['xsettings:/Gtk/MonospaceFontName']=mono.stdout.trim();
	let terminalPid=0,shellPid=0;
	const gpuOriginal = session.kernel.procfs.gpu;
	for (const entry of cases) {
		const stdout = [], stderr = [];
		// Positive fixture is injected only into the existing session's DRM
		// procfs generator, before either implementation reads it.
		session.kernel.procfs.gpu = entry.gpu ? 'ANGLE (Oracle GPU, WebGL Renderer)' : gpuOriginal;
		if(entry.terminalParent) {
			terminalPid = session.spawn(['xfce4-terminal','--disable-server']).pid;
			for(let n=0;n<40;n++){
				await new Promise(resolve=>setTimeout(resolve,250));
				const child=session.processes().find(p=>p.ppid===terminalPid && /sh|busybox/.test(p.name));
				if(child){shellPid=child.pid;break;}
			}
			if(!shellPid)throw Error('real terminal child not found: '+JSON.stringify(session.processes()));
		}
		const clockStart=clockRecords.length;
		const options = entry.tty
			? { tty: { rows: 24, cols: 80, onData: bytes => stdout.push(...bytes) } }
			: { pipe: (fd, bytes) => (fd === 2 ? stderr : stdout).push(...bytes) };
		const { pid } = session.spawn(['fastfetch', ...entry.args], { ...options, ...(entry.terminalParent?{ppid:shellPid}:{}), env: { TERM: 'xterm-256color', ...entry.env } });
		trace.start(pid);
		const proc = session.kernel.procs.get(pid);
		const identity = {pid,ppid:proc.ppid||proc.hostPpid||0,exePath:proc.path};
		const status = await session.kernel.exited(pid);
		const inputs = trace.stop();
		await new Promise(resolve => setTimeout(resolve, 50));
		inputs.clock=clockRecords.slice(clockStart);
		results.push({ ...entry, pid, status, stdout, stderr, inputs, identity });
	}
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ results, settings, version, terminalVersion, uname:session.kernel.uname, offset:-new Date().getTimezoneOffset() }) });
} catch (error) {
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ error: String(error), results, log: window.vibeosSession?.lines }) });
}
