// terminal-screen.c (page half) behavior of screen.view.ts that runs
// without a DOM: titles, preference mappings, exit and paste messages.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
registerHooks({
	resolve(spec,ctx,next){
		// a TypeScript import written with the .js extension the bundler maps
		// (src/vgtk/theme/pango/markup.ts) is the .ts file next to it
		if((spec.startsWith('.')||spec.startsWith('/'))&&ctx.parentURL?.startsWith('file:')&&spec.endsWith('.js')){
			const base=path.resolve(path.dirname(fileURLToPath(ctx.parentURL)),spec);
			if(!existsSync(base)&&existsSync(base.slice(0,-3)+'.ts'))return next(pathToFileURL(base.slice(0,-3)+'.ts').href,ctx);
		}
		if((spec.startsWith('.')||spec.startsWith('/'))&&ctx.parentURL?.startsWith('file:')&&!/\.[cm]?[jt]s$/.test(spec)){
			const base=path.resolve(path.dirname(fileURLToPath(ctx.parentURL)),spec);
			for(const c of [base+'.ts',base+'/index.ts'])if(existsSync(c))return next(pathToFileURL(c).href,ctx);
		}
		return next(spec,ctx);
	},
	load(url,ctx,next){
		if(url.startsWith('file:')&&url.endsWith('.ts'))
			return {format:'module',source:stripTypeScriptTypes(readFileSync(fileURLToPath(url),'utf8'),{mode:'transform'}),shortCircuit:true};
		return next(url,ctx);
	},
});
const s=await import('./screen.view.ts');

const parse=(t,vte='vim',dir='/home/user/src')=>s.terminalScreenParseTitle(t,7,()=>dir,()=>vte);
test('terminal_screen_parse_title expands %#, %d, %D, %w and keeps unknown %',()=>{
	assert.equal(parse('Terminal %# - %d (%D) %w'),'Terminal 7 - src (/home/user/src) vim');
	assert.equal(parse('100% done %x %%'),'100% done %x %%');
	assert.equal(parse('end %'),'end %');
	assert.equal(parse(null),'');
	assert.equal(s.terminalScreenParseTitle('%w',1,()=>null,()=>null),'Untitled');
	assert.equal(s.terminalScreenParseTitle('[%d]',1,()=>null,()=>''),'[]');
	assert.equal(s.basename('/'),'/');assert.equal(s.basename('/a/b/'),'b');
});
const state=(o)=>({customTitle:null,initialTitle:null,dynamicTitleMode:s.TERMINAL_TITLE_DEFAULT,titleMode:s.TERMINAL_TITLE_APPEND,
	titleInitial:'Terminal',vteTitle:'',parse:t=>parse(t),...o});
test('terminal_screen_get_title honors title modes, dynamic mode and custom title',()=>{
	// VTE returns an empty, non-NULL window title before any OSC 0/2
	assert.equal(s.terminalScreenGetTitle(state({})),'Terminal - ');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim'})),'Terminal - vim');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',titleMode:s.TERMINAL_TITLE_PREPEND})),'vim - Terminal');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',titleMode:s.TERMINAL_TITLE_REPLACE})),'vim');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',titleMode:s.TERMINAL_TITLE_HIDE})),'Terminal');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',dynamicTitleMode:s.TERMINAL_TITLE_REPLACE})),'vim');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',initialTitle:'Build %#'})),'Build 7 - vim');
	assert.equal(s.terminalScreenGetTitle(state({vteTitle:'vim',customTitle:'Mine %w'})),'Mine vim');
	assert.throws(()=>s.terminalScreenGetTitle(state({titleMode:9})));
});
test('TerminalScreen:title (tab label) shows Untitled for empty titles',()=>{
	assert.equal(s.terminalScreenTitleProperty(state({})),'Untitled');
	assert.equal(s.terminalScreenTitleProperty(state({vteTitle:'vim'})),'vim');
	assert.equal(s.terminalScreenTitleProperty(state({vteTitle:'vim',titleMode:s.TERMINAL_TITLE_HIDE})),'Terminal');
	assert.equal(s.terminalScreenTitleProperty(state({customTitle:'%d'})),'src');
});
test('unsafe paste: newline or carriage return, sudo wording',()=>{
	assert.equal(s.terminalScreenIsTextUnsafe('ls'),false);
	assert.equal(s.terminalScreenIsTextUnsafe('ls\n'),true);
	assert.equal(s.terminalScreenIsTextUnsafe('a\rb'),true);
	assert.equal(s.terminalScreenIsTextUnsafe(null),false);
	assert.match(s.terminalScreenUnsafePasteMessage('sudo rm -rf /\n'),/root access \('sudo'\)/);
	assert.doesNotMatch(s.terminalScreenUnsafePasteMessage('rm\n'),/sudo/);
	assert.deepEqual(s.disableUnsafePastDialogTexts.length,5);
});
test('child exit infobar messages decode the raw wait status',()=>{
	assert.equal(s.terminalScreenChildExitMessage(0),'The child process exited normally with status 0.');
	assert.equal(s.terminalScreenChildExitMessage(3<<8),'The child process exited normally with status 3.');
	assert.equal(s.terminalScreenChildExitMessage(9),'The child process was aborted by signal 9.');
	assert.equal(s.terminalScreenChildExitMessage(0x137f),'The child process was aborted.');
});
test('preference enums map to the VTE settings terminal-screen.c applies',()=>{
	assert.deepEqual([0,1,2,3,4].map(s.terminalScreenBindingVte),['AUTO','ASCII_DELETE','DELETE_SEQUENCE','ASCII_BACKSPACE','TTY']);
	assert.deepEqual([0,1,2].map(s.terminalScreenCursorShape),['block','ibeam','underline']);
	assert.deepEqual([0,1,2,3].map(s.terminalScreenTextBlinkMode),[0,1,2,3]);
	assert.throws(()=>s.terminalScreenCursorShape(3));
});
test('zoom levels give the Pango font scales of terminal_screen_update_font',()=>{
	assert.equal(s.terminalScreenFontScale(0),1);
	assert.equal(s.terminalScreenFontScale(1),1.2);
	assert.equal(s.terminalScreenFontScale(3),1.728);
	assert.equal(s.terminalScreenFontScale(-3),0.5787037037037);
	assert.ok(Math.abs(s.terminalScreenFontScale(7)-1.728*1.2**4)<1e-12);
	assert.ok(Math.abs(s.terminalScreenFontScale(-7)-0.5787037037037/1.2**4)<1e-12);
});
test('terminal_screen_get_restart_command builds the reversed GSList',()=>{
	assert.deepEqual(s.terminalScreenRestartCommand({customCommand:['vim','a b'],customTitle:'T',directory:'/tmp',hold:true}),
		['--hold','/tmp','--working-directory','T','--title','vim a b','-e']);
	assert.deepEqual(s.terminalScreenRestartCommand({customCommand:null,customTitle:null,directory:'/',hold:false}),['/','--working-directory']);
});
test('color-background-vary keeps value, moves hue and saturation window',()=>{
	const bg={red:0.1,green:0.1,blue:0.1,alpha:1};
	const picks=[];
	const c=s.terminalScreenVaryBackground(bg,(lo,hi)=>{picks.push([lo,hi]);return lo;});
	assert.deepEqual(picks,[[0,1],[0,0.4]]);
	assert.ok(Math.abs(Math.max(c.red,c.green,c.blue)-0.1)<1e-12);
	const [h,sat,v]=s.gtkRgbToHsv(1,0.5,0);
	assert.deepEqual(s.gtkHsvToRgb(h,sat,v).map(x=>Math.round(x*1000)/1000),[1,0.5,0]);
});
test('GdkRGBA to VTE colors keeps 8-bit hex exact',()=>{
	assert.deepEqual(s.rgbFromRGBA(s.preferenceColor('#151515')),{red:0x1515,green:0x1515,blue:0x1515});
	assert.deepEqual(s.rgbFromRGBA(s.preferenceColor('rgb(255,0,128)')),{red:0xffff,green:0,blue:Math.trunc(128/255*65535)});
	assert.equal(s.preferenceColor(''),undefined);
	assert.equal(s.preferenceColor(null),undefined);
});
test('TerminalViewHost keeps the preference snapshot and routes replies',async()=>{
	const sent=[];
	const host=new s.TerminalViewHost({send:(type,payload)=>sent.push([type,payload]),requestClose(){},root:null},{defaultCharset:()=>'ISO-8859-1'});
	const seen=[];host.preferences.connect(n=>seen.push(n));
	assert.equal(host.receive({type:'preferences',payload:{values:{'misc-bell':true,'title-mode':2}}}),true);
	assert.equal(host.preferences.get('title-mode'),2);
	host.receive({type:'preference-changed',payload:{name:'misc-bell',value:false}});
	assert.deepEqual(seen,['misc-bell','title-mode','misc-bell']);
	host.preferences.set('misc-show-unsafe-paste-dialog',false);
	assert.deepEqual(sent.at(-1),['preference-set',{name:'misc-show-unsafe-paste-dialog',value:false}]);
	assert.equal(host.defaultCharset(),'ISO-8859-1');
	const opened=host.openUri('https://example.com/');
	const [type,payload]=sent.at(-1);
	assert.equal(type,'open-uri');
	host.receive({type:'reply',payload:{request:payload.request}});
	await opened;
	const failed=host.openUri('bad:');
	host.receive({type:'reply',payload:{request:sent.at(-1)[1].request,error:'no handler'}});
	await assert.rejects(failed,/no handler/);
	assert.equal(host.receive({type:'screen-data',payload:{}}),false);
});
