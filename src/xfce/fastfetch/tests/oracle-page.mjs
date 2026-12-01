// Capture unmodified fastfetch.wasm stdout/stderr via the kernel's pty/pipe.
// No output normalization: store byte arrays, including terminal controls.
const defaultCases = [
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

const flagCases = [
	{id:'color',args:['--logo','none','--color','red','--color-output','green','--color-separator','yellow','-s','Title:OS:Memory'],tty:true},
	{id:'keyless',args:['--logo','none','--key-type','none','-s','OS:Kernel'],tty:true},
	{id:'key-padding',args:['--logo','none','--key-padding-left','2','--key-width','20','-s','OS:Kernel'],tty:true},
	{id:'bright-off',args:['--bright-color','false','-s','Title:OS'],tty:true},
	{id:'cursor-wrap',args:['--logo-type','none','--hide-cursor','true','--disable-linewrap','false','-s','OS'],tty:true},
	{id:'size',args:['--logo','none','--size-binary-prefix','si','--size-ndigits','1','--size-space-before-unit','never','-s','Memory:Disk'],tty:false},
	{id:'size-max',args:['--logo','none','--size-max-prefix','MB','--size-ndigits','0','-s','Memory'],tty:false},
	{id:'duration',args:['--logo','none','--duration-abbreviation','true','--duration-space-before-unit','never','-s','Uptime'],tty:false},
	{id:'percent-num',args:['--logo','none','--percent-type','1','--percent-ndigits','2','--percent-space-before-unit','always','-s','Memory'],tty:true},
	{id:'percent-bar',args:['--logo','none','--percent-type','3','--bar-width','6','-s','Memory'],tty:true},
	{id:'percent-hide',args:['--logo','none','--percent-type','5','-s','Memory'],tty:false},
	{id:'percent-off',args:['--logo','none','--percent-type','0','-s','Memory'],tty:false},
	{id:'logo-linux',args:['--logo','linux','-s','Title:OS'],tty:true},
	{id:'logo-small',args:['--logo','small','-s','Title:OS'],tty:true},
	{id:'logo-debian',args:['--logo','debian','-s','Title:OS'],tty:false},
	{id:'logo-pad',args:['--logo-padding-left','2','--logo-padding-top','1','--logo-padding-right','3','--logo-print-remaining','false','-s','OS'],tty:true},
	{id:'logo-top',args:['--logo-position','top','-s','OS'],tty:false},
	{id:'logo-right',args:['--logo-position','right','-s','OS'],tty:true},
	{id:'logo-custom',args:['--data','$1red $$\n$2blue','--logo-color-1','red','--logo-color-2','blue','-s','OS:Kernel'],tty:true},
	{id:'logo-file',args:['--file','/home/user/ff-oracle-logo.txt','-s','OS:Kernel'],tty:false},
	{id:'config-format',args:['-c','/home/user/ff-oracle-config.jsonc'],tty:true},
	{id:'json-alias',args:['-j','-s','OS:Kernel'],tty:false},
	{id:'disabled',args:['-s','OS:Kernel:Memory','--structure-disabled','Kernel'],tty:false},
];
const extraFiles={
	'/home/user/ff-oracle-logo.txt':'$1Alpha\n$2Beta\n',
	'/home/user/ff-oracle-config.jsonc':JSON.stringify({logo:{type:'none'},display:{constants:['ok'],color:{keys:'blue'}},modules:[{type:'kernel',key:'K {module-name}',format:'{sysname} {release} {?arch}({arch}){?} {$1}'},{type:'memory',format:'{used} of {total} {percentage}'},{type:'terminal',key:' '}]}),
};
const moduleConfig=[
 {type:'title',format:'{user-name}|{host-name}|{home-dir}|{exe-path}|{user-shell}|{full-user-name}|{user-id}|{pid}|{cwd}'},
 {type:'os',format:'{sysname}|{name}|{pretty-name}|{id}|{id-like}|{variant}|{variant-id}|{version}|{version-id}|{codename}|{build-id}|{arch}|{kernel-release}'},
 {type:'host',format:'{family}|{name}|{version}|{sku}|{vendor}|{serial}|{uuid}'},
 {type:'shell',format:'{process-name}|{exe}|{exe-name}|{version}|{pid}|{pretty-name}|{exe-path}|{tty}'},
 {type:'display',format:'{width}|{height}|{refresh-rate}|{scaled-width}|{scaled-height}|{name}|{type}|{rotation}|{is-primary}|{physical-width}|{physical-height}|{inch}|{ppi}|{bit-depth}|{hdr-enabled}|{manufacture-year}|{manufacture-week}|{serial}|{platform-api}|{hdr-compatible}|{scale-factor}|{preferred-width}|{preferred-height}|{preferred-refresh-rate}|{dpi}'},
 {type:'de',format:'{process-name}|{pretty-name}|{version}'},
 {type:'wm',format:'{process-name}|{pretty-name}|{protocol-name}|{plugin-name}|{version}'},
 {type:'theme',format:'{theme1}|{theme2}'},{type:'icons',format:'{icons1}|{icons2}'},
 {type:'font',format:'{font1}|{font2}|{font3}|{font4}|{combined}'},
 {type:'terminal',format:'{process-name}|{exe}|{exe-name}|{pid}|{pretty-name}|{version}|{exe-path}|{tty}'},
 {type:'terminalfont',format:'{combined}|{name}|{size}|{styles}'},
 {type:'cpu',format:'{name}|{vendor}|{cores-physical}|{cores-logical}|{cores-online}|{freq-base}|{freq-max}|{temperature}|{core-types}|{packages}|{march}|{numa-nodes}'},
 {type:'gpu',format:'{vendor}|{name}|{driver}|{temperature}|{core-count}|{type}|{dedicated-total}|{dedicated-used}|{shared-total}|{shared-used}|{platform-api}|{frequency}|{index}|{dedicated-percentage-num}|{dedicated-percentage-bar}|{shared-percentage-num}|{shared-percentage-bar}|{core-usage-num}|{core-usage-bar}|{memory-type}|{pcie-max-speed}|{pcie-curr-speed}'},
 {type:'memory',format:'{used}|{total}|{percentage}|{percentage-bar}',percent:{type:3}},
 {type:'swap',format:'{used}|{total}|{percentage}|{percentage-bar}|{name}'},
 {type:'disk',format:'{size-used}|{size-total}|{size-percentage}|{files-used}|{files-total}|{files-percentage}|{is-external}|{is-hidden}|{filesystem}|{name}|{is-readonly}|{create-time}|{size-percentage-bar}|{files-percentage-bar}|{days}|{hours}|{minutes}|{seconds}|{milliseconds}|{mountpoint}|{mount-from}|{years}|{days-of-year}|{years-fraction}|{size-free}|{bytes-used}|{bytes-total}'},
 {type:'locale',format:'{result}'},
 {type:'uptime',format:'{days}|{hours}|{minutes}|{seconds}|{milliseconds}|{boot-time}|{years}|{days-of-year}|{years-fraction}|{formatted}'}
];
extraFiles['/home/user/ff-oracle-modules.jsonc']=JSON.stringify({logo:{type:'none'},modules:moduleConfig});
Object.assign(extraFiles,globalThis.ffOracleFiles??{});
const moduleCases=[
 {id:'module-formats',args:['-c','/home/user/ff-oracle-modules.jsonc'],tty:false,gpu:true,terminalParent:true},
 {id:'module-formats-tty',args:['-c','/home/user/ff-oracle-modules.jsonc'],tty:true,gpu:true,terminalParent:true},
];
// The expanded set as first captured (before the clock import probe),
// captured again so that every bootTime has its imported clock sample.
const expandedIds=['default-pipe','default-tty','logo-none','pipe-flag','json','config','version','structure','print-structure','subset','extra-modules','errors','no-logo-pipe','pipe-false','no-color'];
// Every module the wasm build registers, alone, as text with errors shown
// and as JSON: what each detector reaches in the session.
const moduleNames=['Battery','BIOS','Bluetooth','BluetoothRadio','Board','Bootmgr','Break','Brightness','Btrfs','Camera','Chassis','Codec','Colors','CPU','CPUCache','CPUUsage','Cursor','Custom','DateTime','DE','Display','Disk','DiskIO','DNS','Editor','Font','Gamepad','GPU','Host','Icons','InitSystem','Kernel','Keyboard','LM','Loadavg','Locale','LocalIp','Logo','Media','Memory','Monitor','Mouse','NetIO','OpenCL','OpenGL','OS','Packages','PhysicalDisk','PhysicalMemory','Player','PowerAdapter','Processes','PublicIp','Separator','Shell','Sound','Swap','Terminal','TerminalFont','TerminalSize','TerminalTheme','Title','Top','Theme','TPM','Uptime','Users','Version','Vulkan','Wallpaper','Weather','WM','Wifi','WMTheme','Zpool'];
const surveyCases=moduleNames.flatMap(name=>[
 {id:'text-'+name,args:['-s',name,'--show-errors','--logo','none'],tty:true,gpu:true},
 {id:'json-'+name,args:['-s',name,'-j'],tty:false,gpu:true},
]);
const extraBatches=globalThis.ffOracleBatches??{};
const batch=new URLSearchParams(location.search).get('batch');
const flagsBatch=batch==='flags'||batch==='modules'||batch in extraBatches;
const cases=batch==='modules'?moduleCases:batch==='expanded'?defaultCases.filter(c=>expandedIds.includes(c.id)):batch==='survey'?surveyCases:batch in extraBatches?extraBatches[batch]:flagsBatch?flagCases:defaultCases;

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
	if(flagsBatch)for(const [path,source] of Object.entries(extraFiles))await session.fs("write",path,source);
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
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ results, settings, version, terminalVersion, extraFiles:flagsBatch?extraFiles:{}, uname:session.kernel.uname, offset:-new Date().getTimezoneOffset() }) });
} catch (error) {
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ error: String(error), results, log: window.vibeosSession?.lines }) });
}
