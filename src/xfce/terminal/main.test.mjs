// main () of the bcc92696 main.c (main-oracle.c, built by
// build-options-oracle.sh into TERMINAL_ORACLE_DIR) against main.ts. Run
// with node --experimental-transform-types (vte/pty.ts has parameter properties).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {version,usage,colortable,terminalCliMatches,terminalCliRun} from './main.ts';

const dir=process.env.TERMINAL_ORACLE_DIR??'.parity/app-oracle',oracle=dir+'/main-oracle.cjs';
const skip=existsSync(oracle)?false:'main oracle not built (build-options-oracle.sh)';
test('--version, --help, -h, --color-table and -V print the bytes of main.c and exit 0',{skip},()=>{
	for(const [args,text] of [[['--version'],version()],[['-V'],version()],[['--help'],usage()],[['-h'],usage()],[['--color-table'],colortable()],[['--disable-server','-h'],usage()]]){
		const r=spawnSync(process.execPath,[oracle,...args],{encoding:'buffer'});
		assert.equal(r.status,0,args.join(' '));
		assert.equal(r.stdout.toString('latin1'),Buffer.from(text).toString('latin1'),args.join(' '));
		assert.equal(r.stderr.length,0);
	}
});
function io(argv){
	const out=[],err=[];
	return {out,err,io:{pid:9,argv,cwd:'/',env:{},stdin:[],stdout:async b=>{out.push(...b);},stderr:async b=>{err.push(...b);},isatty:()=>true,terminalSize:()=>undefined,signal:new AbortController().signal,onSignal:()=>()=>{}}};
}
const text=a=>Buffer.from(a).toString();
test('the native CLI route takes informational options and option errors, as main () ends there',async()=>{
	assert.equal(terminalCliMatches(['xfce4-terminal','--help']),true);
	assert.equal(terminalCliMatches(['xfce4-terminal','--color-table','--bogus']),true);
	assert.equal(terminalCliMatches(['xfce4-terminal','--bogus']),true);
	assert.equal(terminalCliMatches(['xfce4-terminal','--preferences','--bogus']),false);
	assert.equal(terminalCliMatches(['xfce4-terminal','--tab','-x','ls']),false);
	assert.equal(terminalCliMatches(['xfce4-terminal','-x','--help']),false);
	// -Hh is not help: terminal_options_parse has no H, so it never reaches the h
	assert.equal(terminalCliMatches(['xfce4-terminal','-Hh']),true);
	let r=io(['xfce4-terminal','--zoom=9']);
	assert.deepEqual(await terminalCliRun(r.io),{code:1});
	assert.equal(text(r.err),'xfce4-terminal: Option "--zoom" requires specifying the zoom (-7 .. 7) as its parameter\n');
	assert.equal(r.out.length,0);
	r=io(['xfce4-terminal','-V']);
	assert.deepEqual(await terminalCliRun(r.io),{code:0});
	assert.equal(text(r.out),version());
});
