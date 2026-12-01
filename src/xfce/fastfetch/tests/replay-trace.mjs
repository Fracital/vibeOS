// Compare raw WASM output with the port using the actual opened procfs/sysfs
// bytes, directories and statfs replies traced by oracle-page.mjs.
// Rootfs data is read from the same session artifact. Xfconf and DE version
// inputs are obtained by independently running their guest commands.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {ffRun}=require('../../../../.parity/fastfetch-js/fastfetch.js');
const base=(process.env.FASTFETCH_ORACLE_DIR??'.parity/fastfetch-oracle')+'/';
const index=JSON.parse(readFileSync(base+'www/rootfs.json','utf8'));
const root=readFileSync(base+'www/rootfs.data');
const rootText=path=>{
	const file=index.files.find(x=>x[0]===path);
	return file?root.subarray(file[2],file[3]).toString():undefined;
};
const [userName,,uid,,fullUserName,home,userShell]=rootText('/etc/passwd').split('\n').find(l=>l.startsWith('user:')).split(':');
let count=0, total=0, clockOnly=0;
for(const browser of ['Chromium','Firefox']){
	const path=base+browser+(process.env.FASTFETCH_TRACE_SUFFIX??'-positive')+'.json';
	if(!existsSync(path)){console.error('SKIP',path);continue;}
	const trace=JSON.parse(readFileSync(path,'utf8'));
	for(const c of trace.results){
		total++;
		const input=c.inputs;let clockIndex=0;
		const guest={
			env:{HOME:home,USER:userName,LOGNAME:userName,SHELL:userShell,LANG:'C.UTF-8',XDG_CURRENT_DESKTOP:'XFCE',XDG_CONFIG_HOME:home+'/.config',TERM:'xterm-256color',...c.env},
			identity:{...c.identity,uid:+uid,userName,fullUserName,homeDir:home+'/',userShell,cwd:home+'/'},
			isTTY:c.tty,cols:80,pageSize:65536,uname:async()=>trace.uname,
			readText:async path=>input.files[path]??trace.extraFiles?.[path]??rootText(path),
			readDir:async path=>input.dirs[path],
			readLink:async path=>input.links[path],
			statvfs:async path=>input.stats[path],
			xfconf:async(channel,key)=>trace.settings[channel+':'+key],
			run:async argv=>argv.join(' ')==='xfce4-session --version'?trace.version:argv[0].endsWith('xfce4-terminal')&&argv[1]==='--version'?trace.terminalVersion:{code:127,stdout:'',stderr:''},
			now:()=>{if(!input.clock?.[clockIndex])throw Error('missing WASM clock sample '+clockIndex);return input.clock[clockIndex++].ms;},timezoneOffset:()=>trace.offset,
		};
		let r;
		try{r=await ffRun(c.args,guest);}
		catch(error){r={stdout:'',stderr:'THROW '+(error?.stack??error),code:-1};}
		const expected=Buffer.from(c.stdout).toString();
		try{
			assert.equal(clockIndex,input.clock?.length??0);
			assert.equal(r.stdout,expected);
			assert.equal(r.stderr,Buffer.from(c.stderr).toString());
			assert.equal(r.code,c.status>>8);
			console.log('PASS',browser,c.id);count++;
		}catch(e){
			if(c.id==='json'){
				try{
					const boot=s=>JSON.parse(s).find(x=>x.type==='Uptime').result.bootTime;
					const a=boot(r.stdout), b=boot(expected);
					if(a!==b&&r.stdout.replace(JSON.stringify(a),JSON.stringify(b))===expected&&r.stderr===Buffer.from(c.stderr).toString()&&r.code===c.status>>8){
						clockOnly++;
						console.error('CLOCK ONLY (strict failure)',browser,Date.parse(a)-Date.parse(b),'ms');
					}
				}catch{}
			}
			const at=Array.from({length:Math.max(r.stdout.length,expected.length)},(_,i)=>i).find(i=>r.stdout[i]!==expected[i])??0;
			console.error('FAIL',browser,c.id,'at',at,'expected',JSON.stringify(expected.slice(Math.max(0,at-20),at+120)),'actual',JSON.stringify(r.stdout.slice(Math.max(0,at-20),at+120)),r.code,r.stderr);
			process.exitCode=1;
		}
	}
}
console.log(count+' / '+total+' traced input cases matched byte for byte; '+clockOnly+' clock-only strict failures');
