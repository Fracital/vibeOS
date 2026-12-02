// xfce4-terminal wasm-vs-JS behavior differential. Runs one scripted user
// session against ?native-terminal=0 (the wasm xfce4-terminal) and against
// ?native-terminal=1 (the JS port in src/xfce/terminal), each in its own
// fresh browser profile, with real keyboard and pointer input, and compares
// what each step leaves behind: the bytes the terminal wrote to its PTY,
// the bytes the shell answered, the PTY window size, the WM windows (title,
// geometry), the screen and scrollback text (Terminal > Save Contents into a
// guest file), and the xfce4-terminal xfconf channel.
//
//   node tooling/terminal-differential.mjs [--engine chromium|firefox]
//     [--root dist] [--out DIR] [--http PORT] [--cdp PORT] [--only wasm|js]
//
// Firefox runs headed, so start it under xvfb-run. Exit status 0 only when
// every step matches.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const arg=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i>0?process.argv[i+1]:fallback;};
const engine=arg('engine','chromium'),root=resolve(arg('root','dist')),out=resolve(arg('out','.parity/terminal-differential/'+engine));
const httpPort=Number(arg('http',5370)),cdpPort=Number(arg('cdp',5380)),only=arg('only');
const slow=Number(process.env.VIBEOS_TERMINAL_SLOW??1);
mkdirSync(out,{recursive:true});

const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'};
const server=createServer((req,res)=>{
	let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
	if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return;}
	if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
	if(!existsSync(file)){res.writeHead(404).end();return;}
	res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});
	createReadStream(file).pipe(res);
});
server.listen(httpPort,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+httpPort;

// key names to CDP codes and WebDriver values; text is what the key types
const keyTable={Enter:[13,'Enter','\r','\uE007'],Tab:[9,'Tab','\t','\uE004'],Escape:[27,'Escape',undefined,'\uE00C'],Backspace:[8,'Backspace',undefined,'\uE003'],
	Delete:[46,'Delete',undefined,'\uE017'],ArrowUp:[38,'ArrowUp',undefined,'\uE013'],ArrowDown:[40,'ArrowDown',undefined,'\uE015'],ArrowLeft:[37,'ArrowLeft',undefined,'\uE012'],
	ArrowRight:[39,'ArrowRight',undefined,'\uE014'],Home:[36,'Home',undefined,'\uE011'],End:[35,'End',undefined,'\uE010'],PageUp:[33,'PageUp',undefined,'\uE00E'],
	PageDown:[34,'PageDown',undefined,'\uE00F'],F10:[121,'F10',undefined,'\uE03A'],F11:[122,'F11',undefined,'\uE03B']};
const punct={'-':[189,'Minus'],'_':[189,'Minus'],'/':[191,'Slash'],'?':[191,'Slash'],' ':[32,'Space'],'.':[190,'Period'],'>':[190,'Period'],',':[188,'Comma'],'<':[188,'Comma'],
	';':[186,'Semicolon'],':':[186,'Semicolon'],"'":[222,'Quote'],'"':[222,'Quote'],'=':[187,'Equal'],'+':[187,'Equal'],'[':[219,'BracketLeft'],'{':[219,'BracketLeft'],
	']':[221,'BracketRight'],'}':[221,'BracketRight'],'\\':[220,'Backslash'],'|':[220,'Backslash'],'`':[192,'Backquote'],'~':[192,'Backquote'],
	'!':[49,'Digit1'],'@':[50,'Digit2'],'#':[51,'Digit3'],'$':[52,'Digit4'],'%':[53,'Digit5'],'^':[54,'Digit6'],'&':[55,'Digit7'],'*':[56,'Digit8'],'(':[57,'Digit9'],')':[48,'Digit0']};
const shifted=c=>/[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(c);
const ALT=1,CTRL=2,SHIFT=8;

async function openBrowser(name){
	if(engine==='chromium'){
		const events=[];
		const chrome=await launchBrowser(cdpPort,'terminal-differential-'+name),tab=await openPage(chrome.endpoint,{width:1280,height:850,
			// a renderer crash or a modal dialog stalls every later CDP call;
			// record it so a step failure names the cause
			onEvent:m=>{if(/targetCrashed|javascriptDialogOpening|Target.detachedFromTarget/.test(m.method))events.push({at:new Date().toISOString(),method:m.method,params:m.params});}});
		tab.events=events;
		await tab.send('Inspector.enable');
		await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:1,mobile:false});
		tab.key=async(name,mods=0)=>{
			let vk,code,text;
			if(keyTable[name])[vk,code,text]=keyTable[name];
			else if(punct[name])[vk,code]=punct[name],text=name;
			else if(/^[a-z]$/i.test(name))vk=name.toUpperCase().charCodeAt(0),code='Key'+name.toUpperCase(),text=name;
			else if(/^\d$/.test(name))vk=name.charCodeAt(0),code='Digit'+name,text=name;
			else throw Error('no key '+name);
			if(mods&(ALT|CTRL))text=undefined;
			const press={key:name,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:mods};
			await tab.send('Input.dispatchKeyEvent',{type:text?'keyDown':'rawKeyDown',...press,...(text?{text,unmodifiedText:text}:{})});
			await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...press});
		};
		tab.close2=async()=>{await tab.close?.();await chrome.close();};
		return tab;
	}
	process.env.VIBEOS_FIREFOX_HEADED='1';
	const ff=await startFirefox({port:cdpPort,width:1280,height:850});
	const tab={ff,errors:[],console:[],eval:ff.evaluate,
		click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},
		goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'}),
		screenshot:async()=>Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'),
		key:async(name,mods=0)=>{
			const value=keyTable[name]?.[3]??name;
			const modifiers=[[ALT,'\uE00A'],[CTRL,'\uE009'],[SHIFT,'\uE008']].filter(([bit])=>mods&bit).map(([,k])=>k);
			await ff.keys([...modifiers.map(value=>({type:'keyDown',value})),{type:'keyDown',value},{type:'keyUp',value},...modifiers.reverse().map(value=>({type:'keyUp',value}))]);
		},
		close2:()=>ff.stop()};
	await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:1});
	return tab;
}

const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
async function runMode(mode){
	const tab=await openBrowser(mode),record={mode,engine,steps:[]};
	const session=body=>tab.eval(`(async()=>{const w=${frame},s=w?.vibeosSession;if(!s)return null;${body}})()`);
	// one slow CDP read under load is tolerated: a read that timed out past
	// the deadline gets one more try before the step fails
	const wait=async(fn,label,ms=20000)=>{
		let last,retried=false;const until=Date.now()+ms*slow;
		for(;;){
			try{last=await fn();if(last)return last;}catch(e){last=String(e);}
			if(Date.now()>=until){
				if(!retried&&/timed out/.test(String(last))){retried=true;continue;}
				throw Error(label+': '+JSON.stringify(last)?.slice(0,1500));
			}
			await pause(100);
		}
	};
	const ptys=async()=>(await session('return [...s.kernel.ptys.values()].map(p=>({index:p.index,winsize:p.winsize,transcript:s.kernel.transcriptText(p.transcript)}));'))??[];
	// the PTY indexes alone: decoding every transcript of a just hung-up PTY
	// held the page's main thread past the 90 s CDP timeout
	const ptyIndexes=async()=>(await session('return [...s.kernel.ptys.values()].map(p=>p.index);'))??[];
	const windows=()=>tab.eval(`[...document.querySelectorAll(".vo-window")].filter(e=>!e.hidden&&e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return {app:e.dataset.appId,title:e.querySelector(".vo-window-title")?.textContent??"",active:e.classList.contains("vo-active"),x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};})`);
	const terminals=async()=>(await windows()).filter(w=>w.app==='native-terminal');
	const type=async s=>{for(const c of s){await tab.key(c,shifted(c)?SHIFT:0);await pause(20);}};
	const xfconf=async()=>session('return s.xfconfQuery(["-c","xfce4-terminal","-l","-v"]);');
	const fileText=path=>session(`try{return await s.fs("text",${JSON.stringify(path)})}catch(e){return "ERROR "+e.message}`);
	let pty=-1,inputMark=0,outputMark=0;
	const current=async()=>(await ptys()).find(p=>p.index===pty);
	const mark=async()=>{const p=await current();inputMark=p?p.transcript.input.length:0;outputMark=p?p.transcript.output.length:0;};
	const since=async()=>{const p=await current();return p?{input:p.transcript.input.slice(inputMark),output:p.transcript.output.slice(outputMark),winsize:p.winsize}:null;};
	const prompt=async(label,ms=20000)=>wait(async()=>{const s=await since();return s&&/\$ $/.test(s.output)&&s;},'prompt after '+label,ms);
	const run=async line=>{await mark();await type(line);await tab.key('Enter');return prompt(line);};
	const step=async(name,fn)=>{
		const entry={name};record.steps.push(entry);
		try{Object.assign(entry,await fn());}catch(e){
			entry.error=String(e).slice(0,2000);
			// a CDP call that timed out means the page no longer answers (a
			// crashed or hung renderer): end this mode, every later step would
			// only time out too
			if(/CDP .*timed out/.test(entry.error)){entry.browserEvents=tab.events?.splice(0);console.log(mode,name,'ABORT',JSON.stringify(entry.browserEvents)?.slice(0,800));throw e;}
			entry.at=await since().catch(()=>null);
		}
		entry.windows=await windows().catch(e=>String(e));
		if(!tab.ff)entry.heap=await tab.eval('performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):null').catch(e=>String(e));
		if(tab.events?.length)entry.browserEvents=tab.events.splice(0);
		console.log(mode,name,entry.error?'ERROR '+entry.error.slice(0,200):'ok');
		return entry;
	};
	// a click in the middle of the active terminal window gives the VTE
	// keyboard focus back after a dialog or popover
	const refocus=async()=>{const w=(await terminals()).find(t=>t.active)??(await terminals())[0];if(w){await tab.click(w.x+w.w/2,w.y+w.h/2);await pause(300);}};
	// Terminal > Save Contents into a fresh guest file, by mnemonics and the
	// dialog's Save button, then the file text
	let saved=0;
	const saveContents=async()=>{
		const path=`/home/user/contents-${mode}-${++saved}.txt`,name=path.split('/').pop();
		const before=(await windows()).length;
		await tab.key('t',ALT);await pause(500);await tab.key('v');
		const dialog=await wait(async()=>(await windows()).find(w=>w.title==='Save contents...'&&w.active),'Save contents dialog',15000);
		await pause(400);await type(name);await pause(300);
		await tab.click(dialog.x+dialog.w-50,dialog.y+dialog.h-24);
		const text=await wait(async()=>{const t=await fileText(path);return typeof t==='string'&&!t.startsWith('ERROR')&&t;},'saved contents',15000);
		await wait(async()=>(await windows()).length<before+1,'dialog closed',10000);
		return {dialog:{w:dialog.w,h:dialog.h},text};
	};
	try{
		await tab.goto(base+'/?native-terminal='+(mode==='js'?1:0));
		await wait(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'),'native shell',150000);
		const welcome=await tab.eval('(()=>{const r=document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()');
		if(welcome)await tab.click(welcome.x,welcome.y);
		if(tab.ff)await tab.ff.focusContent();
		await pause(800);
		record.xfconfBefore=await xfconf();
		await step('launch',async()=>{
			await tab.click(45,13);await pause(700);await tab.click(65,68);
			const win=await wait(async()=>(await terminals()).find(w=>w.active),'terminal window',30000);
			const p=await wait(async()=>(await ptys()).find(q=>/\$ $/.test(q.transcript.output)),'first prompt',30000);
			pty=p.index;
			await tab.click(win.x+win.w/2,win.y+win.h/2);await pause(300);
			const registered=await tab.eval('!!document.querySelector(\'.vo-window[data-app-id="native-terminal"] [data-native-port="terminal"]\')');
			assert.equal(registered,mode==='js','the JS mode must run the registered port and the wasm mode must not');
			return {winsize:p.winsize,output:p.transcript.output,input:p.transcript.input};
		});
		// tabs through the menus: Ctrl+Shift+W, Ctrl+PageUp and Ctrl+PageDown
		// are browser shortcuts (close the browser window, switch browser
		// tabs) that a page cannot keep, so a user and this harness reach the
		// terminal's tab actions by File > Open Tab, Tabs > Previous/Next Tab
		// and File > Close Tab
		const menu=async(bar,item)=>{await tab.key(bar,ALT);await pause(500);await tab.key(item);await pause(800);};
		const openTab=()=>step('open tab',async()=>{
			const known=new Set(await ptyIndexes());
			await menu('f','t');
			const p=await wait(async()=>(await ptys()).find(q=>!known.has(q.index)&&/\$ $/.test(q.transcript.output)),'tab prompt',20000);
			const first=pty;pty=p.index;const r=await run('echo second tab');
			// Tabs > Previous Tab: which PTY the next line reaches
			await menu('a','p');
			const before=new Map((await ptys()).map(q=>[q.index,q.transcript.input.length]));
			await type('echo which tab');await tab.key('Enter');await pause(1500);
			const after=await ptys(),switched=after.filter(q=>q.transcript.input.length>(before.get(q.index)??0)).map(q=>q.index===first?'first':q.index===p.index?'second':'other');
			await menu('a','n');pty=p.index;await mark();
			const tabs=await terminals();
			await menu('f','a');
			await wait(async()=>!(await ptyIndexes()).includes(p.index),'tab closed',15000);
			pty=first;
			return {second:r,switched,winsize:p.winsize,tabs,after:await terminals()};
		});
		await step('echo',()=>run('echo hello world'));
		if(process.env.TAB_EARLY)await openTab();
		await step('history up',async()=>{await mark();await tab.key('ArrowUp');await pause(200);await tab.key('Enter');return prompt('history');});
		await step('line editing',async()=>{await mark();await type('echo abx');await tab.key('Backspace');await type('c');await tab.key('ArrowLeft');await tab.key('ArrowRight');await tab.key('Home');await tab.key('End');await tab.key('Enter');return prompt('editing');});
		await step('ctrl-c',async()=>{await mark();await type('sleep 100');await tab.key('Enter');await pause(800);await tab.key('c',CTRL);return prompt('ctrl-c',10000);});
		await step('tab completion',async()=>{await mark();await type('ech');await tab.key('Tab');await pause(300);await type(' done');await tab.key('Enter');return prompt('completion');});
		await step('title osc',async()=>{const r=await run("printf '\\033]0;diff title\\007'");await pause(500);return {...r,title:(await terminals()).find(w=>w.active)?.title};});
		await step('stty size',()=>run('stty size'));
		await step('tty',()=>run('tty; test -t 0 && echo stdin-tty; test -t 1 && echo stdout-tty'));
		await step('env',()=>run('echo $TERM $COLORTERM $COLUMNS $LINES'));
		await step('color ls',()=>run('ls --color=always /'));
		await step('seq scrollback',()=>run('seq 1 120'));
		await step('save contents',saveContents);
		await step('scroll keys',async()=>{await mark();await tab.key('PageUp',SHIFT);await tab.key('PageUp',SHIFT);await pause(300);await tab.key('PageDown',SHIFT);await tab.key('End',SHIFT);await pause(300);return since();});
		await step('copy paste',async()=>{
			// a word selected by double click (the VTE word chars), copied with
			// Ctrl+Shift+C and pasted with Ctrl+Shift+V: one line, so no unsafe
			// paste dialog; then Edit > Select All + Copy + Paste, which is
			// multi-line and must bring the unsafe paste dialog (cancelled)
			await run('clear');await run('echo copied');
			const win=(await terminals()).find(w=>w.active);
			// client top: 30 px WM title bar, 25 px menubar, 1 px VTE border
			const top=win.y+30+25+1,cellH=19,cellW=10;
			await mark();
			const x=win.x+1+cellW*2+5,y=top+cellH*1+cellH/2;
			if(tab.ff){await tab.ff.move(x,y);await tab.ff.pointer([{type:'pointerDown',button:0},{type:'pointerUp',button:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]);}
			else{for(const n of [1,2]){await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:n});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:n});}}
			await pause(300);await tab.key('C',CTRL|SHIFT);await pause(300);
			await type('echo ');await tab.key('V',CTRL|SHIFT);await pause(1000);await tab.key('Enter');
			const word=await prompt('paste word');
			await tab.key('e',ALT);await pause(400);await tab.key('a');await pause(300);
			await tab.key('C',CTRL|SHIFT);await pause(300);await tab.key('V',CTRL|SHIFT);
			const dialog=await wait(async()=>(await windows()).find(w=>/Unsafe Paste/.test(w.title)&&w.active),'unsafe paste dialog',10000).catch(()=>null);
			if(dialog){await pause(500);await tab.key('Escape');await pause(800);}
			await refocus();
			return {word,unsafeDialog:dialog&&{title:dialog.title,w:dialog.w,h:dialog.h},after:await since()};
		});
		if(!process.env.TAB_EARLY)await openTab();
		// View > Zoom Out (<control>minus) and Normal Size (<control>0).
		// Zoom In (<control>plus) is left out: under Broadway the wasm GTK
		// accel match does not consume Shift for '+', so Ctrl+Shift+= never
		// zooms in the wasm terminal (named wasm defect, PORT_STATUS.md)
		await step('zoom',async()=>{
			await mark();
			await tab.key('-',CTRL);await pause(1500);
			const out=(await since()).winsize,outWindow=(await terminals()).find(w=>w.active);
			await tab.key('0',CTRL);await pause(1500);
			return {zoomedOut:out,zoomWindow:outWindow,restored:(await since()).winsize,restoredWindow:(await terminals()).find(w=>w.active)};
		});
		await step('set title',async()=>{
			await tab.key('t',ALT);await pause(400);await tab.key('s');await pause(800);
			// Enter activates the entry and the title popover closes (no
			// Escape: once the popover is gone it would reach the PTY and turn
			// the next typed letter into a Meta key)
			await type('custom');await tab.key('Enter');await pause(1000);
			const title=(await terminals()).find(w=>w.active)?.title;
			await refocus();
			return {title};
		});
		await step('preferences dialog',async()=>{
			await tab.key('e',ALT);await pause(400);await tab.key('e');
			const d=await wait(async()=>(await windows()).find(w=>/Preferences/.test(w.title)&&w.active),'preferences',15000);
			// General tab mnemonics: _Unlimited Scrollback and _Working
			// directory toggle (one target each), _Initial title focuses
			// its entry; then _Close
			await pause(800);
			await tab.key('u',ALT);await pause(400);
			await tab.key('w',ALT);await pause(400);
			await tab.key('i',ALT);await pause(300);await tab.key('End');await type(' prefs');await tab.key('Tab');await pause(600);
			const written=await xfconf();
			await tab.key('c',ALT);await pause(800);
			const closed=!(await windows()).some(w=>/Preferences/.test(w.title));
			if(!closed){await tab.key('Escape');await pause(600);}
			await refocus();
			return {dialog:{title:d.title,w:d.w,h:d.h},written,closedByClose:closed};
		});
		await step('final contents',saveContents);
		await step('exit',async()=>{
			await mark();await type('exit');await tab.key('Enter');
			await wait(async()=>!(await terminals()).length,'terminal window closes',15000);
			return {output:(await since())?.output??null};
		});
		record.xfconfAfter=await xfconf();
	}catch(e){record.error=String(e);console.error(mode,String(e));}
	finally{
		try{writeFileSync(out+'/'+mode+'-final.png',await tab.screenshot());}catch{}
		record.pageErrors=(tab.errors??[]).slice(-20);
		writeFileSync(out+'/'+mode+'.json',JSON.stringify(record,null,2));
		await tab.close2();
	}
	return record;
}

// what must be equal in each step; per-run values are normalised
const normalise=(value,mode)=>JSON.parse(JSON.stringify(value??null).replace(/"pid":\d+/g,'"pid":0').replaceAll('contents-'+mode+'-','contents-MODE-').replace(/\b\d\d:\d\d(:\d\d)?\b/g,'HH:MM'));
// heap and browserEvents are diagnostics of the run, not terminal behavior
const pick=s=>{const {name,windows,heap,browserEvents,...rest}=s;return {...rest,windows:Array.isArray(windows)?windows.map(({active,...w})=>w):windows};};
// named residuals, declared before the run (PORT_STATUS.md 2026-12-01):
// pixel layout of the Preferences dialog (the port uses a GtkDialog where
// upstream has an XfceTitledDialog, 643x701 against 657x715). They are
// reported apart and do not fail the step; the dialog's function (its
// mnemonics and the xfconf writes) is compared.
// The tab strip of a two-tab window is 8 px shorter than the wasm one
// (546 against 554 px window height; the PTY sizes match): notebook tab
// padding in the vgtk theme.
const residuals={'preferences dialog':['dialog'],'open tab':['tabs']};
function compare(a,b){
	const steps=[],names=[...new Set([...a.steps.map(s=>s.name),...b.steps.map(s=>s.name)])];
	for(const name of names){
		const x=normalise(pick(a.steps.find(s=>s.name===name)??{missing:true}),'wasm'),y=normalise(pick(b.steps.find(s=>s.name===name)??{missing:true}),'js');
		const diffs=[];
		const named=[];
		for(const key of new Set([...Object.keys(x),...Object.keys(y)]))if(JSON.stringify(x[key])!==JSON.stringify(y[key]))(residuals[name]?.includes(key)?named:diffs).push({key,wasm:x[key],js:y[key]});
		steps.push({name,match:!diffs.length,diffs,residuals:named});
	}
	for(const key of ['xfconfBefore','xfconfAfter']){
		const match=JSON.stringify(normalise(a[key],'wasm'))===JSON.stringify(normalise(b[key],'js'));
		steps.push({name:key,match,diffs:match?[]:[{key,wasm:a[key],js:b[key]}]});
	}
	return steps;
}

try{
	const runs={};
	// --compare-only: compare the wasm.json and js.json already in --out
	if(process.argv.includes('--compare-only'))for(const mode of ['wasm','js'])runs[mode]=JSON.parse(readFileSync(out+'/'+mode+'.json','utf8'));
	else for(const mode of ['wasm','js'])if(!only||only===mode)runs[mode]=await runMode(mode);
	if(runs.wasm&&runs.js){
		const steps=compare(runs.wasm,runs.js),matched=steps.filter(s=>s.match).length;
		writeFileSync(out+'/compare.json',JSON.stringify({engine,matched,total:steps.length,steps},null,2));
		for(const s of steps)console.log((s.match?'MATCH ':'DIFF  ')+s.name+(s.match?'':' '+s.diffs.map(d=>d.key).join(','))+(s.residuals?.length?' (named residual: '+s.residuals.map(d=>d.key+' '+JSON.stringify(d.wasm)+' vs '+JSON.stringify(d.js)).join('; ')+')':''));
		console.log(`${engine}: ${matched}/${steps.length} steps match`);
		if(matched!==steps.length)process.exitCode=1;
	}
}finally{server.closeAllConnections();server.close();}
