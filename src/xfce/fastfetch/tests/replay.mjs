// Replay captured wasm rendering with synthetic guest inputs reconstructed
// from its reported facts. This isolates formatting, not live detection.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {ffRun} = require('../../../../.parity/fastfetch-js/fastfetch.js');
const text = bytes => Buffer.from(bytes).toString();
const preset = readFileSync('/home/dev/src/vibeos/.claude/upstream-src/fastfetch-2.71.0/presets/neofetch.jsonc','utf8');
let count=0;
for(const browser of ['Chromium','Firefox']){
	const {results} = JSON.parse(readFileSync('.parity/fastfetch-oracle/'+browser+'.json','utf8'));
	const j=Object.fromEntries(JSON.parse(text(results.find(x=>x.id==='json').stdout)).map(x=>[x.type,x.result]));
	for(const c of results){
		const expected=text(c.stdout);
		const plain=expected.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,'');
		const memory=plain.match(/Memory: ([\d.]+)\s*(MiB|GiB) \/ ([\d.]+)\s*(MiB|GiB)/);
		const unit=s=>s==='MiB'?1048576:1073741824;
		const total=j.Memory.total;
		const used=memory?Math.round(+memory[1]*unit(memory[2])/1024)*1024:j.Memory.used;
		const uptime=plain.match(/Uptime: (\d+) seconds?/);
		const ms=uptime?+uptime[1]*1000:j.Uptime.uptime;
		const boot=Date.parse(j.Uptime.bootTime);
		const {width,height}=j.Display[0].output;
		const fileMap={
			'/etc/os-release': 'NAME="'+j.OS.name+'"\nID='+j.OS.id+'\nPRETTY_NAME="'+j.OS.prettyName+'"\nVERSION_ID='+j.OS.versionID+'\n',
			'/proc/cpuinfo': Array.from({length:j.CPU.cores.online},(_,i)=>'model name\t: '+j.CPU.cpu+'\nprocessor\t: '+i+'\n\n').join(''),
			'/proc/meminfo': 'MemTotal: '+total/1024+' kB\nMemAvailable: '+(total-used)/1024+' kB\n',
			'/proc/uptime':ms/1000+' 0\n',
			'/proc/swaps':'Filename Type Size Used Priority\n',
			'/proc/mounts':'vkfs /home/user vkfs rw 0 0\n',
			'/sys/class/drm/card0-Virtual-1/status':'connected\n',
			'/sys/class/drm/card0-Virtual-1/modes':width+'x'+height+'\n',
			'/usr/share/fastfetch/presets/neofetch.jsonc':preset,
		};
		for(const [key,field] of Object.entries({product_name:'name',product_version:'version',sys_vendor:'vendor'}))fileMap['/sys/devices/virtual/dmi/id/'+key]=j.Host[field];
		const settings={'/Net/ThemeName':j.Theme.theme2.split(' [')[0],'/Net/IconThemeName':j.Icons.icons2.split(' [')[0],'/Gtk/FontName':j.Font.fonts[1].replace(/ \((\d+)pt\)/,' $1')};
		const guest={env:{TERM:'xterm-256color',SHELL:j.Shell.exe,LANG:j.Locale,XDG_CURRENT_DESKTOP:j.WM.processName,...c.env},identity:{...j.Title,uid:j.Title.userId,pid:c.pid,ppid:0},isTTY:c.tty,cols:80,pageSize:j.Kernel.pageSize,
			uname:async()=>({sysname:j.Kernel.name,nodename:j.Title.hostName,release:j.Kernel.release,version:j.Kernel.version,machine:j.Kernel.architecture}),
			readText:async p=>fileMap[p],readDir:async p=>p==='/sys/class/drm'?['card0','card0-Virtual-1']:[],
			statvfs:async()=>({frsize:1024,bsize:1024,blocks:j.Disk[0].bytes.total/1024,bfree:j.Disk[0].bytes.free/1024,bavail:j.Disk[0].bytes.free/1024,files:0,ffree:0,flags:0}),
			xfconf:async(_,key)=>settings[key],run:async()=>({code:0,stdout:'xfce4-session (Xfce '+j.DE.version+')',stderr:''}),now:()=>boot+ms,timezoneOffset:()=>-300};
		const r=await ffRun(c.args,guest);
		try{
			assert.equal(r.stdout,expected);
			assert.equal(r.stderr,text(c.stderr));
			assert.equal(r.code,c.status>>8);
			console.log('PASS',browser,c.id);count++;
		}catch(e){
			const at=[...Array(Math.max(r.stdout.length,expected.length)).keys()].find(i=>r.stdout[i]!==expected[i])??0;
			console.error('FAIL',browser,c.id,'at',at,'expected',JSON.stringify(expected.slice(Math.max(0,at-20),at+120)),'actual',JSON.stringify(r.stdout.slice(Math.max(0,at-20),at+120)),r.code,r.stderr);
			process.exitCode=1;
		}
	}
}
console.log(count+' / 18 replay cases matched byte for byte');
