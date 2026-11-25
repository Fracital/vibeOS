import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {parseOptions,parseWindowAttrs} from '../../../.parity/app-oracle/js/options.js';
const s=x=>x===null?'-':'+'+Buffer.from(x).toString('hex');
const n=x=>Number(x);
function render(args,reuse){
	const argv=['xfce4-terminal',...args],o=parseOptions(argv);
	const lines=[['O',...Object.values(o).map(n)].join(' ')];
	try{
		for(const w of parseWindowAttrs(argv,reuse)){
			lines.push(['W',s(w.display),s(w.geometry),s(w.role),w.workspace,s(w.startup_id),s(w.sm_client_id),s(w.icon),s(w.font),n(w.drop_down),n(w.fullscreen),n(w.maximize),n(w.minimize),n(w.reuse_last_window),w.menubar,w.borders,w.toolbar,w.scrollbar,w.zoom].join(' '));
			for(const t of w.tabs)lines.push(['T',s(t.directory),s(t.title),s(t.initial_title),s(t.color_text),s(t.color_bg),s(t.color_title),t.dynamic_title_mode,t.position,n(t.hold),n(t.active),t.command?.length??-1,...(t.command??[]).map(s)].join(' '));
		}
	}catch(e){lines.push('E '+s(e.message));}
	return lines.join('\n')+'\n';
}
test('window/tab option parser vs original terminal-options.c WASM object',()=>{
	const cases=[[],['--help'],['-V'],['--color-table'],['--preferences'],['--disable-server','-h'],['--','--help'],['-x','sh','-c','--help'],['-x'],['-Hx','echo','x'],['-xH'],['-HThello'],['-HH'],['-Hz'],['-e','echo "hello world"'],['-e','echo \'a b\' "" \\x'],['-e','echo a#b # comment\nnext'],['-e','echo "a\\qb"'],['-e',''],['-e'],['--default-display=:0','--default-working-directory=/home/guest','--window','--tab','--working-directory=/tmp','--title=test','--tab'],['--tab','--tab','--window','--tab'],['--window','--window'],['--title',''],['--dynamic-title-mode=BEFORE','--initial-title=initial','--hold','--active-tab'],['--dynamic-title-mode=no'],['--workspace=0x10','--zoom=-7','--geometry=100x40+0+0','--role=test','--font=Monospace 14'],['--zoom=8'],['--zoom=abc'],['--workspace=077'],['--startup-id=xx','--sm-client-id=yy','-Iicon'],['--drop-down','--fullscreen','--maximize','--minimize','--show-menubar','--hide-borders','--show-toolbar','--hide-scrollbar'],['--color-text=#12a','--color-bg=rgba(10%,20%,30%,0.5)'],['--color-bg=red'],['--color-text=not-a-color'],['--color-bg'],['--class=ignored','--sync','--g-fatal-warnings'],['--titlex'],['plain']];
	for(const args of cases)for(const reuse of [false,true]){
		const actual=execFileSync(process.execPath,['.parity/app-oracle/options-oracle.cjs',String(n(reuse)),...args],{encoding:'utf8'});
		assert.equal(render(args,reuse),actual,JSON.stringify({args,reuse}));
	}
});
