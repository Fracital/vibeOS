// Positive detection paths not exercised by the headless reference session.
// Run against the isolated TypeScript compilation in .parity/fastfetch-js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const base='../../../../.parity/fastfetch-js/';
const {ffRun}=require(base+'fastfetch.js');
const {ffDetectGPUImpl}=require(base+'detection/gpu/gpu_linux.js');
const {ffDetectMemory}=require(base+'detection/memory/memory_linux.js');
const {ffDetectTerminalFont}=require(base+'detection/terminalfont/terminalfont_linux.js');
const {ffDetectShell,ffDetectTerminal}=require(base+'detection/terminalshell/terminalshell_linux.js');
const {ffFontInitPango}=require(base+'common/impl/font.js');
function guest(files={},extra={}){
	return {env:{LANG:'C.UTF-8',TERM:'xterm-256color',XDG_CONFIG_HOME:'/home/user/.config'},identity:{uid:1000,userName:'user',fullUserName:'vibeOS User',homeDir:'/home/user/',userShell:'/bin/dsh',exePath:'/usr/bin/fastfetch',pid:40,ppid:0,cwd:'/home/user/'},isTTY:false,cols:80,pageSize:65536,
	uname:async()=>({sysname:'vibeOS',nodename:'vibeos',release:'0.1.0',version:'#1 Browser Worker Userspace',machine:'wasm32'}),
	readText:async path=>files[path],readDir:async()=>undefined,readLink:async()=>undefined,statvfs:async()=>undefined,xfconf:async()=>undefined,run:async()=>({code:127,stdout:'',stderr:''}),now:()=>1000000,timezoneOffset:()=>0,...extra};
}
test('patched WebGL renderer preserves spaces, capitals and commas',async()=>{
	const name='ANGLE (GPU, Renderer)';
	const g=guest({'/sys/class/drm/card0/device/modalias':'of:NgpuTwebglC'+name+'\n'},{readDir:async()=>['card0','card1']});
	const [gpu]=await ffDetectGPUImpl(g);
	assert.equal(gpu.name,name);
	assert.equal(gpu.platformApi,'WebGL');
	assert.equal(gpu.type,null);
	assert.equal((await ffRun(['--logo','none','-s','GPU'],g)).stdout,'GPU: '+name+'\n');
});
test('memory without MemAvailable uses kernel fallback',async()=>{
	const g=guest({'/proc/meminfo':'MemTotal: 200 kB\nMemFree: 100 kB\nBuffers: 5 kB\nCached: 10 kB\nSReclaimable: 4 kB\nShmem: 2 kB\n'});
	assert.deepEqual(await ffDetectMemory(g),{bytesTotal:204800,bytesUsed:83*1024});
});
test('Pango style and size formatting',()=>{
	assert.deepEqual(ffFontInitPango('DejaVu Sans Mono Bold Italic 12'),{name:'DejaVu Sans Mono',size:'12',styles:['Bold','Italic'],pretty:'DejaVu Sans Mono (12pt, Bold, Italic)'});
	assert.equal(ffFontInitPango('Sans Semi Bold 10').pretty,'Sans (10pt, SemiBold)');
});
test('Xfce terminal parent, user font, and exact JSON shape',async()=>{
	const files={'/proc/30/stat':'30 (dsh) S 20 30 20 34817 0\n','/proc/30/cmdline':'/bin/dsh\0','/proc/20/stat':'20 (xfce4-terminal) S 1 20 20 0 0\n','/proc/20/cmdline':'/usr/bin/xfce4-terminal\0','/home/user/.config/xfce4/terminal/terminalrc':'FontUseSystem=FALSE\nFontName=Monospace Bold 11\n'};
	const g=guest(files,{readLink:async path=>path.includes('/30/')?'/bin/dsh':'/usr/bin/xfce4-terminal',run:async()=>({code:0,stdout:'xfce4-terminal 1.1.5 (Xfce 4.21)',stderr:''})});
	g.identity.ppid=30;
	assert.equal((await ffDetectShell(g)).tty,1);
	assert.equal((await ffDetectTerminal(g)).version,'1.1.5');
	assert.deepEqual(await ffDetectTerminalFont(g),{font:{name:'Monospace',size:'11',styles:['Bold'],pretty:'Monospace (11pt, Bold)'},fallback:{name:'',size:'',styles:[],pretty:''}});
});
test('Xfce terminal font uses live xsettings when config requests system font',async()=>{
	const g=guest({'/proc/30/stat':'30 (dsh) S 20 30 20 0 0','/proc/20/stat':'20 (xfce4-terminal) S 1 20 20 0 0','/home/user/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-terminal.xml':'<property name="font-use-system" type="bool" value="true"/>'},{xfconf:async(c,p)=>c==='xsettings'&&p==='/Gtk/MonospaceFontName'?'Monospace 10':undefined});
	g.identity.ppid=30;
	assert.equal((await ffDetectTerminalFont(g)).font.pretty,'Monospace (10pt)');
});
