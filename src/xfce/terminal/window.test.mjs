// terminal-window.c (bcc92696) behaviors of window.ts, checked against the
// upstream source where the source holds the data (action_entries[]).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {
	actionEntries,getActionEntry,AccelMap,accelMapAddEntries,matchingEntries,tabAccelPath,parseAccelerator,acceleratorLabel,
	acceleratorName,accelMatches,stripMnemonic,mnemonicKey,mnemonicModifier,SHIFT_MASK,CONTROL_MASK,MOD1_MASK,
	ClosedTabs,closedTabAttr,confirmClose,confirmResponse,CONFIRMED_NONE,CONFIRMED_CLOSE_TAB,CONFIRMED_CLOSE_WINDOW,
	canGoLeft,canGoRight,switchTabTarget,moveTabTarget,showTabs,newTabPosition,workingDirectory,visibilityValue,dropPosition,
	scrollDirection,notebookScroll,scrollZoom,zoomIn,zoomOut,zoomReset,fileMenu,editMenu,viewMenu,terminalMenu,tabsMenu,contextMenu,
	menuSection,MENU_SECTION_SIGNAL,toolbarItems,menubarMenus,restartCommand,signalNames,
} from './window.ts';

const upstream='/home/dev/src/vibeos/.claude/upstream-src/xfce4-terminal-bcc92696/terminal/terminal-window.c';
const cString=s=>s==='NULL'?null:JSON.parse(s.replace(/^N_ \(|\)$/g,'').trim());
function parseActionEntries(){
	const src=readFileSync(upstream,'utf8');
	const body=src.slice(src.indexOf('static XfceGtkActionEntry action_entries[] = {'),src.indexOf('#define get_action_entry'));
	const out=[];
	for(const m of body.matchAll(/\{\s*(TERMINAL_WINDOW_ACTION_\w+),([\s\S]*?)\n  \},/g)){
		const fields=m[2].split(/,\n/).map(f=>f.trim().replace(/,$/,'')).filter(Boolean);
		const [path,accel,type,label,tooltip,icon,callback]=fields;
		out.push({id:m[1],accelPath:cString(path),defaultAccelerator:cString(accel),
			type:{XFCE_GTK_MENU_ITEM:'menu-item',XFCE_GTK_IMAGE_MENU_ITEM:'image-menu-item',XFCE_GTK_CHECK_MENU_ITEM:'check-menu-item'}[type],
			label:cString(label),tooltip:cString(tooltip),icon:cString(icon),
			callback:callback==='NULL'?null:/G_CALLBACK \((\w+)\)/.exec(callback)[1]});
	}
	return out;
}

test('action_entries[] matches terminal-window.c field by field, in TerminalWindowAction order',()=>{
	const c=parseActionEntries();
	assert.equal(c.length,61);
	assert.equal(actionEntries.length,c.length);
	c.forEach((e,i)=>{
		const js=actionEntries[i];
		assert.deepEqual({accelPath:js.accelPath,defaultAccelerator:js.defaultAccelerator,type:js.type,label:js.label,tooltip:js.tooltip,icon:js.icon,callback:js.callback},
			{accelPath:e.accelPath,defaultAccelerator:e.defaultAccelerator,type:e.type,label:e.label,tooltip:e.tooltip,icon:e.icon,callback:e.callback},e.id);
		assert.equal('<Actions>/terminal-window/'+js.name,js.accelPath);
	});
	const header=readFileSync(upstream.replace(/\.c$/,'.h'),'utf8');
	const ids=[...header.matchAll(/^\s+(TERMINAL_WINDOW_ACTION_\w+),/gm)].map(m=>m[1]);
	assert.deepEqual(c.map(e=>e.id),ids);
});

test('gtk_accelerator_parse of every default accel and the GTK accel label',()=>{
	assert.deepEqual(parseAccelerator('<control><shift>t'),{key:'t',mods:CONTROL_MASK|SHIFT_MASK});
	assert.deepEqual(parseAccelerator('<Primary><Shift>C'),{key:'c',mods:CONTROL_MASK|SHIFT_MASK});
	assert.deepEqual(parseAccelerator('<Alt>1'),{key:'1',mods:MOD1_MASK});
	assert.deepEqual(parseAccelerator(''),{key:'',mods:0});
	assert.deepEqual(parseAccelerator('<bogus>x'),{key:'',mods:0});
	for(const e of actionEntries)if(e.defaultAccelerator)assert.notEqual(parseAccelerator(e.defaultAccelerator).key,'',e.name);
	const label=name=>acceleratorLabel(parseAccelerator(getActionEntry(name).defaultAccelerator));
	assert.equal(label('new-tab'),'Shift+Ctrl+T');
	assert.equal(label('paste-alt'),'Shift+Ctrl+Insert');
	assert.equal(label('zoom-in'),'Ctrl++');
	assert.equal(label('zoom-in-alt'),'Ctrl++');
	assert.equal(label('zoom-out'),'Ctrl+-');
	assert.equal(label('zoom-reset-alt'),'Ctrl+0');
	assert.equal(label('prev-tab'),'Ctrl+Page Up');
	assert.equal(label('move-tab-right'),'Shift+Ctrl+Page Down');
	assert.equal(label('contents'),'F1');
	assert.equal(label('goto-tab-3'),'Alt+3');
	assert.equal(acceleratorName(parseAccelerator('<control><shift>t')),'<Shift><Primary>t');
});

test('key events match accels as gtkkeyhash does: Shift counts for letters, is consumed for shifted symbols',()=>{
	const key=(k,o={})=>({key:k,code:o.code??'',shiftKey:!!o.shift,ctrlKey:!!o.ctrl,altKey:!!o.alt,metaKey:false});
	const copy=parseAccelerator('<control><shift>c');
	assert.ok(accelMatches(key('C',{ctrl:1,shift:1}),copy));
	assert.ok(!accelMatches(key('c',{ctrl:1}),copy),'Ctrl+C stays with the terminal (0x03)');
	assert.ok(accelMatches(key('+',{ctrl:1,shift:1,code:'Equal'}),parseAccelerator('<control>plus')));
	assert.ok(accelMatches(key('+',{ctrl:1,code:'NumpadAdd'}),parseAccelerator('<control>KP_Add')));
	assert.ok(!accelMatches(key('+',{ctrl:1,code:'NumpadAdd'}),parseAccelerator('<control>plus')));
	assert.ok(accelMatches(key('0',{ctrl:1,code:'Numpad0'}),parseAccelerator('<control>KP_0')));
	assert.ok(accelMatches(key('0',{ctrl:1,code:'Digit0'}),parseAccelerator('<control>0')));
	assert.ok(accelMatches(key('PageUp',{ctrl:1,shift:1}),parseAccelerator('<control><shift>Page_Up')));
	assert.ok(!accelMatches(key('PageUp',{ctrl:1,shift:1}),parseAccelerator('<control>Page_Up')));
	assert.ok(accelMatches(key('F11'),parseAccelerator('F11')));
	assert.ok(accelMatches(key('2',{alt:1,code:'Digit2'}),parseAccelerator('<Alt>2')));
});

test('accel map: xfce_gtk_accel_map_add_entries defaults, then the loaded map overrides',()=>{
	const map=new AccelMap();
	accelMapAddEntries(map);
	assert.deepEqual(map.lookupEntry('<Actions>/terminal-window/copy'),{key:'c',mods:CONTROL_MASK|SHIFT_MASK});
	// a path with an empty default still gets an entry (keyval 0)
	assert.deepEqual(map.lookupEntry('<Actions>/terminal-window/file-menu'),{key:'',mods:0});
	let changed=0;map.connect(()=>changed++);
	map.load({'<Actions>/terminal-window/copy':'<Primary>y','<Actions>/terminal-window/close-tab':''});
	assert.equal(changed,1);
	accelMapAddEntries(map);
	assert.deepEqual(map.lookupEntry('<Actions>/terminal-window/copy'),{key:'y',mods:CONTROL_MASK},'defaults do not replace loaded entries');
	const ev={key:'y',code:'KeyY',ctrlKey:true,shiftKey:false,altKey:false,metaKey:false};
	assert.deepEqual(matchingEntries(map,ev).map(e=>e.name),['copy']);
	assert.deepEqual(matchingEntries(map,{...ev,key:'W',shiftKey:true}).map(e=>e.name),[],'cleared close-tab accel');
	// go-to entries connect terminal_window_action_do_nothing
	assert.deepEqual(matchingEntries(map,{key:'1',code:'Digit1',altKey:true}).map(e=>e.callback),['terminal_window_action_do_nothing']);
	map.load({'<Actions>/terminal-window/next-tab':'<Primary>Tab'});
	assert.equal(tabAccelPath(map,{key:'Tab',ctrlKey:true}),'<Actions>/terminal-window/next-tab');
	assert.equal(tabAccelPath(map,{key:'PageDown',ctrlKey:true}),undefined);
});

test('mnemonics: labels show without underscores, the window mnemonic modifier follows shortcuts-no-mnemonics',()=>{
	assert.equal(stripMnemonic('Open T_erminal'),'Open Terminal');
	assert.equal(stripMnemonic('a__b'),'a_b');
	assert.deepEqual(menubarMenus.map(n=>mnemonicKey(getActionEntry(n).label)),['f','e','v','t','a','h']);
	assert.equal(mnemonicModifier(false),MOD1_MASK);
	assert.equal(mnemonicModifier(true),0x1c001fff);
});

test('terminal_window_confirm_close decisions and dialog texts',()=>{
	assert.equal(confirmClose(false,true,3,[true,true,true],0),CONFIRMED_CLOSE_TAB);
	assert.equal(confirmClose(false,false,3,[true,true,true]),CONFIRMED_CLOSE_WINDOW);
	assert.equal(confirmClose(true,true,2,[false,true],0),CONFIRMED_CLOSE_TAB,'only the closing tab counts');
	assert.equal(confirmClose(true,false,1,[false]),CONFIRMED_CLOSE_WINDOW);
	assert.deepEqual(confirmClose(true,false,3,[false,false,false]),{title:'Close all tabs?',
		message:'This window has 3 tabs open. Closing this window\nwill also close all its tabs.',closeTab:true,closeWindow:true});
	assert.deepEqual(confirmClose(true,false,2,[false,true]),{title:'Close all tabs?',
		message:'There are still processes running in some tabs.\nClosing this window will kill all of them.',closeTab:true,closeWindow:true});
	assert.deepEqual(confirmClose(true,true,2,[true,false],0),{title:'Close tab?',message:'There is still a process running.\nClosing this tab will kill it.',closeTab:true,closeWindow:false});
	assert.deepEqual(confirmClose(true,false,1,[true]),{title:'Close window?',message:'There is still a process running.\nClosing this window will kill it.',closeTab:false,closeWindow:true});
	assert.equal(confirmResponse(-8),CONFIRMED_CLOSE_WINDOW);
	assert.equal(confirmResponse(-7),CONFIRMED_CLOSE_TAB);
	assert.equal(confirmResponse(-6),CONFIRMED_NONE);
	assert.equal(confirmResponse(-4),CONFIRMED_NONE);
});

test('tab switching and moving index math, with and without misc-cycle-tabs',()=>{
	assert.equal(switchTabTarget(0,3,true),2,'(0 - 1) % 3 = -1: the last page');
	assert.equal(switchTabTarget(2,3,false),0);
	assert.equal(switchTabTarget(1,3,true),0);
	assert.equal(moveTabTarget(0,3,true),2);
	assert.equal(moveTabTarget(2,3,false),0);
	assert.equal(moveTabTarget(1,3,false),2);
	assert.ok(!canGoLeft(false,3,0));assert.ok(canGoLeft(true,3,0));assert.ok(!canGoLeft(true,1,0));
	assert.ok(!canGoRight(false,3,2));assert.ok(canGoRight(true,3,2));assert.ok(canGoRight(false,3,1));
	assert.equal(newTabPosition(true,1),2);assert.equal(newTabPosition(false,1),-1);
	assert.equal(dropPosition(5,[{x:0,width:20},{x:20,width:20}]),0);
	assert.equal(dropPosition(15,[{x:0,width:20},{x:20,width:20}]),1);
	assert.equal(dropPosition(99,[{x:0,width:20},{x:20,width:20}]),2);
});

test('tab visibility, window options and working directory',()=>{
	assert.equal(showTabs(1,false),false);assert.equal(showTabs(1,true),true);assert.equal(showTabs(2,false),true);
	assert.equal(visibilityValue(0,true),true);assert.equal(visibilityValue(1,false),true);assert.equal(visibilityValue(2,true),false);
	assert.equal(workingDirectory(true,'/srv','/home'),'/srv');
	assert.equal(workingDirectory(true,'','/home'),'/home');
	assert.equal(workingDirectory(false,'/srv',undefined),null);
});

test('scroll: XfceNotebook pages, terminal_window_scroll_event zoom with Shift+Ctrl',()=>{
	assert.equal(scrollDirection(0,3),'down');assert.equal(scrollDirection(-2,0),'left');
	assert.equal(notebookScroll(0,'down',0,3,2),'next');
	assert.equal(notebookScroll(0,'left',-2,0,2),'prev');
	assert.equal(notebookScroll(CONTROL_MASK,'down',0,3,2),null);
	assert.equal(notebookScroll(0,'smooth',0,0,2),'stop');
	assert.equal(scrollZoom(true,SHIFT_MASK|CONTROL_MASK,'up'),'in');
	assert.equal(scrollZoom(true,SHIFT_MASK|CONTROL_MASK,'down'),'out');
	assert.equal(scrollZoom(true,CONTROL_MASK,'up'),null);
	assert.equal(scrollZoom(false,SHIFT_MASK|CONTROL_MASK,'up'),null);
	assert.equal(zoomIn(7),null);assert.equal(zoomIn(6),7);assert.equal(zoomOut(-7),null);assert.equal(zoomReset(0),null);assert.equal(zoomReset(3),0);
});

test('closed tabs stack: last closed reopens first, only non-empty strings kept',()=>{
	const s=new ClosedTabs();
	assert.ok(s.isEmpty());
	s.pushTail(closedTabAttr(true,0,'/a','',null,'#fff',null));
	s.pushTail(closedTabAttr(false,2,'/b','T','#000',null,'red'));
	assert.deepEqual(s.popTail(),{active:false,position:2,directory:'/b',title:'T',colorText:'#000',colorBg:null,colorTitle:'red'});
	assert.deepEqual(s.popTail(),{active:true,position:0,directory:'/a',title:null,colorText:null,colorBg:'#fff',colorTitle:null});
	assert.equal(s.popTail(),undefined);
});

const state=(o={})=>({nPages:1,page:0,closedTabs:false,lastActive:false,cycleTabs:true,hasSelection:false,inputEnabled:true,scrollOnOutput:true,
	canSearch:false,zoom:0,menubarVisible:true,toolbarVisible:false,decorated:true,fullscreen:false,titles:['one'],...o});
const sens=nodes=>Object.fromEntries(nodes.filter(n=>n.kind==='action').map(n=>[n.name,n.sensitive]));
const flat=nodes=>nodes.flatMap(n=>n.kind==='submenu'?[n,...flat(n.items)]:[n]);

test('menu sensitivity: single tab, no selection, read-only, zoom limits, search',()=>{
	assert.deepEqual(sens(fileMenu(state())),{'new-tab':true,'new-window':true,'open-folder':true,'undo-close-tab':false,'detach-tab':false,
		'close-tab':true,'close-other-tabs':false,'close-window':true});
	assert.equal(sens(fileMenu(state({nPages:2,closedTabs:true})))['detach-tab'],true);
	assert.deepEqual(sens(editMenu(state())),{copy:false,'copy-html':false,paste:true,'paste-selection':true,'select-all':true,'copy-input':true,preferences:true});
	const ro=editMenu(state({inputEnabled:false,hasSelection:true}));
	assert.deepEqual([sens(ro).copy,sens(ro).paste,sens(ro)['paste-selection']],[true,false,false]);
	const term=terminalMenu(state({inputEnabled:false}));
	assert.deepEqual(term.filter(n=>n.kind==='toggle').map(n=>[n.name,n.active]),[['read-only',true],['scroll-on-output',true]]);
	assert.deepEqual([sens(term)['search-next'],sens(term)['search-prev']],[false,false]);
	assert.ok(term.some(n=>n.kind==='encoding'));
	assert.deepEqual(sens(viewMenu(state({zoom:7}))),{'zoom-in':false,'zoom-out':true,'zoom-reset':true});
	assert.notEqual(viewMenu(state()).at(-1)?.kind,'separator');
	assert.deepEqual(viewMenu(state()).filter(n=>n.kind==='toggle').map(n=>[n.name,n.active]),
		[['show-menubar',true],['show-toolbar',false],['show-borders',true],['fullscreen',false]]);
	const ctx=flat(contextMenu(state()));
	assert.deepEqual(ctx.filter(n=>n.kind==='submenu').map(n=>n.label),['Send Signal','Zoom']);
	assert.ok(ctx.some(n=>n.kind==='toggle'&&n.name==='read-only'&&n.active===false));
});

test('Send Signal submenu: signals 1 to 30 as "%i - %s"',()=>{
	const items=flat(menuSection(state(),MENU_SECTION_SIGNAL,true)).filter(n=>n.kind==='signal');
	assert.equal(items.length,30);
	assert.deepEqual(items[0],{kind:'signal',signal:1,label:'1 - HUP'});
	assert.deepEqual(items[29],{kind:'signal',signal:30,label:'30 - PWR'});
	assert.equal(signalNames[31],'SYS');
});

test('Tabs menu: go-to radio items with titles, sensitivity and the current page',()=>{
	const one=tabsMenu(state({cycleTabs:false}));
	assert.deepEqual(sens(one),{'prev-tab':false,'next-tab':false,'last-active-tab':false,'move-tab-left':false,'move-tab-right':false});
	const firstGoto=one.findIndex(n=>n.kind==='goto');
	assert.equal(one[firstGoto-1]?.kind,'separator');
	assert.deepEqual(one.filter(n=>n.kind==='goto'),[{kind:'goto',index:0,label:'one',sensitive:false,active:true,accelPath:'<Actions>/terminal-window/goto-tab-1'}]);
	const three=tabsMenu(state({nPages:3,page:1,titles:['a','b','c'],lastActive:true,cycleTabs:false}),p=>!p.endsWith('-3'));
	assert.deepEqual(sens(three),{'prev-tab':true,'next-tab':true,'last-active-tab':true,'move-tab-left':true,'move-tab-right':true});
	assert.deepEqual(three.filter(n=>n.kind==='goto').map(n=>[n.label,n.active,n.sensitive,n.accelPath]),
		[['a',false,true,'<Actions>/terminal-window/goto-tab-1'],['b',true,true,'<Actions>/terminal-window/goto-tab-2'],['c',false,true,null]]);
});

test('toolbar layout and restart command as terminal_window_init / _get_restart_command build them',()=>{
	assert.deepEqual(toolbarItems,['new-tab','new-window','separator','copy','paste','separator','search','separator','prev-tab','next-tab',
		'separator','preferences','separator','contents','expand','fullscreen']);
	assert.deepEqual(restartCommand({gridSize:{columns:80,rows:24},display:null,role:'r1',workspace:-1,fullscreen:false,menubar:true,decorated:false,
		toolbar:false,zoom:2,font:'Mono 9',tabs:[{command:['/tmp','--working-directory'],active:false},{command:['/srv','--working-directory'],active:true}]}),
	['--geometry=80x24','--role=r1','--show-menubar','--hide-borders','--hide-toolbar','--zoom=2','--font=Mono 9',
		'--working-directory','/tmp','--tab','--active-tab','--working-directory','/srv']);
});

// app.ts reaches vte/pty.ts, which has TypeScript parameter properties that
// strip-only mode rejects, so this check runs in a child with transform-types
test('help.rc auto-online: xfce_rc_read_bool_entry over the config dirs and the simple_write flush',()=>{
	const script=`
		import assert from 'node:assert/strict';
		import {TerminalApp,rcEscape} from ${JSON.stringify(new URL('./app.ts',import.meta.url).href)};
		const files=new Map([['/etc/xdg/xfce4/help.rc','auto-online=Yes\\n']]),dirs=[];
		const fs={async readFile(p){if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));},
			async writeFile(p,d){files.set(p,new TextDecoder().decode(d));},async mkdir(p){dirs.push(p);},async stat(){return {directory:false};},async readDir(){return [];}};
		// the two methods read only this.deps
		const app=Object.create(TerminalApp.prototype);
		app.deps={files:fs,env:{HOME:'/home/u'}};
		assert.equal(await app.readHelpAutoOnline(),true);
		await app.writeHelpAutoOnline(false);
		assert.equal(files.get('/home/u/.config/xfce4/help.rc'),'auto-online=false\\n\\n');
		assert.deepEqual(dirs,['/home/u/.config/xfce4']);
		assert.equal(await app.readHelpAutoOnline(),false);
		files.set('/home/u/.config/xfce4/help.rc','[Other]\\nkey= a \\n');
		await app.writeHelpAutoOnline(true);
		assert.equal(files.get('/home/u/.config/xfce4/help.rc'),'auto-online=true\\n\\n[Other]\\nkey=a\\n\\n');
		for(const [input,output] of ${JSON.stringify([['  a b  ','\\ \\ a b\\ \\ '],['x\\y\n\t\r','x\\\\y\\n\\t\\r'],['a b \\','a b \\\\']])})assert.equal(rcEscape(input),output);
	`;
	const r=spawnSync(process.execPath,['--experimental-transform-types','--no-warnings','--input-type=module','-e',script],{encoding:'utf8'});
	assert.equal(r.status,0,r.stderr);
});
