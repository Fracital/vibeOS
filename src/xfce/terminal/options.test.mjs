// Differential test against the terminal-options.c object of the wasm
// xfce4-terminal bcc92696 build, linked with the real GLib, GDK and Pango
// code by build-options-oracle.sh. TERMINAL_OPTIONS_ORACLE names the built
// options-oracle.cjs (default .parity/app-oracle/options-oracle.cjs).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {parseOptions,parseWindowAttrs,shellParseArgv,parseRGBA,strtol} from './options.ts';

const oracle=process.env.TERMINAL_OPTIONS_ORACLE??'.parity/app-oracle/options-oracle.cjs';
const s=x=>x===null?'-':'+'+Buffer.from(x).toString('hex');
const n=x=>Number(x);
function render(args,reuse){
	const argv=['xfce4-terminal',...args],o=parseOptions(argv);
	const lines=[['O',n(o.show_help),n(o.show_version),n(o.show_colors),n(o.show_preferences),n(o.disable_server)].join(' ')];
	try{
		for(const w of parseWindowAttrs(argv,reuse)){
			lines.push(['W',s(w.display),s(w.geometry),s(w.role),w.workspace,s(w.startup_id),s(w.sm_client_id),s(w.icon),s(w.font),n(w.drop_down),n(w.fullscreen),n(w.maximize),n(w.minimize),n(w.reuse_last_window),w.menubar,w.borders,w.toolbar,w.scrollbar,w.zoom].join(' '));
			for(const t of w.tabs)lines.push(['T',s(t.directory),s(t.title),s(t.initial_title),s(t.color_text),s(t.color_bg),s(t.color_title),t.dynamic_title_mode,t.position,n(t.hold),n(t.active),t.command?.length??-1,...(t.command??[]).map(s)].join(' '));
		}
	}catch(e){lines.push('E '+s(e.message));}
	return lines.join('\n')+'\n';
}
const valueOptions=['default-display','default-working-directory','command','working-directory','title','dynamic-title-mode','initial-title','color-text','color-bg','display','geometry','role','workspace','sm-client-id','startup-id','icon','font','zoom','class'];
const cases=[
	[],['--help'],['-h'],['-V'],['--version'],['--color-table'],['--preferences'],['--disable-server','-h'],['--','--help'],['-x','sh','-c','--help'],
	['-x'],['-Hx','echo','x'],['-xH'],['-HThello'],['-HH'],['-Hz'],['-HIicon','-Ttitle'],['-He','ls -l'],['-eTx'],
	// every value option without its value, with "=value" and with a separate value
	...valueOptions.map(o=>['--'+o]),...valueOptions.map(o=>['--'+o+'=1']),...valueOptions.map(o=>['--'+o,'1']),
	['-e'],['-T'],['-I'],['--titlex'],['--title-x=1'],['plain'],['-q'],['-Hq'],['---'],['-'],
	// g_shell_parse_argv through --command
	['-e','echo "hello world"'],['-e','echo \'a b\' "" \\x'],['-e','echo a#b # comment\nnext'],['-e','echo a\t#b'],['-e','#only'],['-e','  #c\n'],
	['-e','echo "a\\qb"'],['-e','echo "a\\"b" \'c\\d\''],['-e','a\\\nb'],['-e',''],['-e','   '],['-e','echo "open'],['-e',"echo 'open"],['-e','echo \\'],
	['-e','x"y z"w'],['-e','a\\ b c'],['-e','"\\\\"'],['-e','a\n\nb'],
	['--default-display=:0','--default-working-directory=/home/guest','--window','--tab','--working-directory=/tmp','--title=test','--tab'],
	['--tab','--tab','--window','--tab'],['--window','--window'],['--window','--tab','--window'],['--tab','--window','--tab'],['--title',''],
	['--dynamic-title-mode=BEFORE','--initial-title=initial','--hold','--active-tab'],['--dynamic-title-mode=Replace'],['--dynamic-title-mode=after'],
	['--dynamic-title-mode=none'],['--dynamic-title-mode=no'],
	['--workspace=0x10','--zoom=-7','--geometry=100x40+0+0','--role=test','--font=Monospace 14'],['--zoom=8'],['--zoom=-8'],['--zoom=7'],['--zoom=abc'],
	['--zoom=0x7'],['--zoom= 3'],['--zoom=3x'],['--workspace=077'],['--workspace=-5'],['--workspace=99999999999'],['--workspace=0x'],['--workspace=junk'],
	['--startup-id=xx','--sm-client-id=yy','-Iicon'],
	['--drop-down','--fullscreen','--maximize','--minimize','--show-menubar','--hide-borders','--show-toolbar','--hide-scrollbar'],
	['--hide-menubar','--show-borders','--hide-toolbar','--show-scrollbar'],['--show-menubarx'],['--show-'],['--hide-tabs'],
	['--color-text=#12a','--color-bg=rgba(10%,20%,30%,0.5)'],['--color-bg=red'],['--color-bg=Dark Slate Gray'],['--color-bg= red'],['--color-bg=red '],
	['--color-text=not-a-color'],['--color-bg'],['--color-text=#1234'],['--color-text=#123456789abc'],['--color-text=#12g'],
	['--color-text=rgb(1,2,3)'],['--color-text=rgb (1 , 2 , 3 ) '],['--color-text=rgb(1,2)'],['--color-text=rgba(1,2,3)'],['--color-text=rgba(1,2,3,inf)'],
	['--color-text=rgb(1e999,2,3)'],['--color-text=rgb(0x10,2,3)'],['--color-text= rgb(1,2,3)'],['--color-text=rgb(1%,2 %,3)'],['--color-text=rgb:1/2/3'],
	['--class=ignored','--sync','--g-fatal-warnings','--disable-server'],['--class'],['--sync=1'],
	['--display',':1','--window','--display=:2'],['--default-display',':9','--window'],['--working-directory','/a','--tab','--default-working-directory=/b'],
	['-x','vim','--tab'],['--tab','-x'],['--startup-id'],['--font'],
];
test('terminal_options_parse and terminal_window_attr_parse match the wasm terminal-options.c object',{skip:existsSync(oracle)?false:'options oracle not built (build-options-oracle.sh)'},()=>{
	for(const args of cases)for(const reuse of [false,true]){
		const actual=execFileSync(process.execPath,[oracle,String(n(reuse)),...args],{encoding:'utf8'});
		assert.equal(render(args,reuse),actual,JSON.stringify({args,reuse}));
	}
});
test('g_shell_parse_argv errors carry the GLib 2.86 text and codes',()=>{
	assert.throws(()=>shellParseArgv(''),{message:'Text was empty (or contained only whitespace)',code:1});
	assert.throws(()=>shellParseArgv('# x'),{code:1});
	assert.throws(()=>shellParseArgv('a "b'),{message:'Text ended before matching quote was found for ". (The text was \u201ca "b\u201d)',code:0});
	assert.throws(()=>shellParseArgv('a\\'),{message:'Text ended just after a \u201c\\\u201d character. (The text was \u201ca\\\u201d)',code:0});
	assert.deepEqual(shellParseArgv('a\t#b c'),['a','#b','c']);
});
test('gdk_rgba_parse and strtol edge cases',()=>{
	assert.deepEqual(parseRGBA('rgb(255,0,100%)'),{red:1,green:0,blue:1,alpha:1});
	assert.equal(parseRGBA('rgba(1,2,3,0.5)').alpha,0.5);
	assert.equal(parseRGBA('rgb(1,2,3'),undefined);
	assert.equal(strtol('0x1f'),31);assert.equal(strtol(' -010'),-8);assert.equal(strtol('4294967296'),2147483647);
});
