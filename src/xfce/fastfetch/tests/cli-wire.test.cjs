// Isolated wire-v1 integration test. The peer is a test kernel endpoint,
// not the session dispatcher, which is owned by native-port-plan.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MessageChannel}=require('node:worker_threads');
const {startCliWire}=require('../../../../.parity/fastfetch-cli/vgtk/platform/cliWire.js');
const {NativePortRegistry}=require('../../../../.parity/fastfetch-cli/vgtk/platform/nativePorts.js');
const {port,runFastfetchCli}=require('../../../../.parity/fastfetch-cli/xfce/fastfetch/port.js');
const {ffRun}=require('../../../../.parity/fastfetch-cli/xfce/fastfetch/fastfetch.js');
const encode=s=>new TextEncoder().encode(s);
const enoent=()=>Object.assign(Error('ENOENT'),{errno:44});
const uname={sysname:'vibeOS',nodename:'vibeos',release:'0.1.0',version:'#1 Browser Worker Userspace',machine:'wasm32'};
function servicesFor(pid){
	const files={
		'/etc/passwd':'guest:x:1001:1001:Guest User:/home/guest:/bin/sh\n',
		['/proc/'+pid+'/stat']:pid+' (fastfetch) S 20 20 20 0 0\n',
		'/etc/os-release':'NAME=vibeOS\nID=vibeos\nPRETTY_NAME="vibeOS 0.1.0"\n',
		'/proc/meminfo':'MemTotal: 2048 kB\nMemAvailable: 1024 kB\n',
		'/proc/mounts':'vkfs /home/guest vkfs rw 0 0\n',
		'/proc/20/stat':'20 (busybox) S 10 20 20 0 0\n',
		'/proc/20/cmdline':'sh\0',
		'/proc/10/stat':'10 (xfce4-terminal) S 0 10 10 0 0\n',
		'/proc/10/cmdline':'xfce4-terminal\0',
	};
	const readPaths=[],calls=[];
	const services={
		fs:{
			async readFile(path){readPaths.push(path);if(!(path in files))throw enoent();return encode(files[path]);},
			async readDir(){return [];},
			async readlink(path){if(path==='/proc/'+pid+'/exe')return '/usr/bin/fastfetch';if(path==='/proc/20/exe')return '/bin/sh';if(path==='/proc/10/exe')return '/usr/bin/xfce4-terminal';throw enoent();},
		},
		xfconf:{channel(name){return {async getProperty(path){calls.push([name,path]);return path==='/Gtk/MonospaceFontName'?'Monospace 11':undefined;}};}},
		async guestSystem(actualPid){
			assert.equal(actualPid,pid);
			return {
				uname:async()=>uname,pageSize:async()=>65536,
				credentials:async()=>({uid:1001,euid:1001,gid:1001,egid:1001}),
				statvfs:async path=>{assert.equal(path,'/home/guest');return {bsize:4096,frsize:4096,blocks:1024,bfree:768,bavail:768,files:0,ffree:0,flags:0};},
				execCapture:async(argv,opts)=>{calls.push([argv,opts]);assert.equal(opts.cwd,'/home/guest');return {code:0,stdout:encode('xfce4-terminal 1.2.0 (Xfce 4.21)'),stderr:new Uint8Array()};},
			};
		},
	};
	return {services,readPaths,calls};
}
function init(pid,argv,tty=false){
	return {version:1,pid,ppid:20,pgid:20,sid:10,argv:['/usr/bin/fastfetch',...argv],cwd:'/home/guest',env:{TERM:'xterm-256color',LANG:'C.UTF-8'},fds:[{fd:0,isatty:tty},{fd:1,isatty:tty,terminalSize:tty?{rows:24,columns:80}:undefined},{fd:2,isatty:tty}]};
}
async function invoke(init,services){
	const {port1,port2}=new MessageChannel();
	const output={1:[],2:[]};let writes=0,exits=0,lastId=0,dispose;
	const reports=[];
	const result=new Promise((resolve,reject)=>{
		const timer=setTimeout(()=>reject(Error('CLI test timed out')),3000);
		port1.onmessage=({data:m})=>{
			try{
				if(m.type==='request'){
					assert.ok(m.id>lastId);lastId=m.id;assert.equal(m.op,'write');
					assert.ok(m.fd===1||m.fd===2);
					// Enforce partial writes (including across UTF-8 and CSI bytes).
					const accepted=Math.min(5,m.bytes.length);
					output[m.fd].push(...m.bytes.slice(0,accepted));writes++;
					port1.postMessage({type:'reply',id:m.id,value:accepted});
				}else if(m.type==='exit'){
					exits++;port1.postMessage({type:'reaped'});
					clearTimeout(timer);resolve({code:m.code,stdout:Buffer.from(output[1]).toString(),stderr:Buffer.from(output[2]).toString(),writes,exits,reports});
				}
			}catch(error){clearTimeout(timer);reject(error);}
		};
		dispose=startCliWire(init,port2,io=>runFastfetchCli(io,services),()=>{},error=>reports.push(String(error)));
	});
	try{return await result;}finally{dispose?.();port1.close();}
}
test('fastfetch switch routes only the explicit CLI, default remains WASM',()=>{
	const registry=new NativePortRegistry([port]);
	assert.equal(registry.route('', ['fastfetch']),'wasm');
	assert.equal(registry.route('?native-fastfetch=1',['/usr/bin/fastfetch','-j']),'cli');
	assert.equal(registry.route('?native-fastfetch=1',['xfce4-terminal']),'wasm');
	assert.deepEqual(registry.metadata('?native-fastfetch=1')[0].cliNames,['fastfetch']);
});
test('wire v1 preserves partial writes and separate fds; actual scoped identity',async()=>{
	const {services,readPaths}=servicesFor(200);
	const r=await invoke(init(200,['--logo','none','-s','OS:Kernel:Memory:Disk']),services);
	assert.equal(r.code,0);
	assert.equal(r.stdout,'OS: vibeOS 0.1.0 wasm32\nKernel: vibeOS 0.1.0\nMemory: 1.00 MiB / 2.00 MiB (50%)\nDisk (/home/guest): 1.00 MiB / 4.00 MiB (25%) - vkfs\n');
	assert.equal(r.stderr,'');assert.equal(r.exits,1);assert.ok(r.writes>10);
	assert.ok(readPaths.includes('/proc/200/stat'));assert.ok(readPaths.includes('/proc/meminfo'));
	const err=await invoke(init(201,['--list-structure']),servicesFor(201).services);
	assert.equal(err.code,159);assert.equal(err.stdout,'');assert.equal(err.stderr,'Error: unsupported list option: --list-structure\n');assert.equal(err.exits,1);
});
test('concurrent invocations retain each PID and use guest child capture + xfconf',async()=>{
	const a=servicesFor(300),b=servicesFor(301);
	const [ra,rb]=await Promise.all([invoke(init(300,['-j','-s','Title:Shell:Terminal:TerminalFont']),a.services),invoke(init(301,['-j','-s','Title']),b.services)]);
	const ja=JSON.parse(ra.stdout),jb=JSON.parse(rb.stdout);
	assert.equal(ja[0].result.pid,300);assert.equal(jb[0].result.pid,301);
	assert.equal(ja[1].result.prettyName,'ash');assert.equal(ja[2].result.version,'1.2.0');
	assert.equal(ja[3].result.font.pretty,'Monospace (11pt)');
	assert.ok(a.calls.some(x=>x[0]==='xsettings'&&x[1]==='/Gtk/MonospaceFontName'));
	assert.ok(a.calls.some(x=>Array.isArray(x[0])&&x[0][0]==='xfce4-terminal'));
});
test('missing provider exits once without a synthetic kernel result',async()=>{
	const {services}=servicesFor(400);delete services.guestSystem;
	const r=await invoke(init(400,['-j']),services);
	assert.equal(r.code,1);assert.equal(r.stdout,'');assert.equal(r.exits,1);
	assert.ok(r.reports.some(s=>s.includes('PID-bound guestSystem service is not installed')));
});
