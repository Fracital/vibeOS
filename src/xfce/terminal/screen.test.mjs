// The worker half of terminal-screen.c with a GuestPty double confined to
// the test. Run with node --experimental-transform-types.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ptyDouble,filesDouble,tick} from './test-fixtures.mjs';
import {TerminalScreen,vteMergeEnviron} from './screen.ts';
import {newTabAttr} from './options.ts';

function fixture({prefs={commandLoginShell:false,runCustomCommand:false,customCommand:null},attr=null}={}){
	const pty=ptyDouble(),files=filesDouble({'/proc/7/stat':'7 (xfce4-terminal) S 1 7 7 0','/proc/100/stat':'100 (dsh) S 7 100 100 0','/proc/100/cwd':'->/srv/x','/proc/101/stat':'101 (top) S 7 101 101 0'});
	const events=[],signals=[];
	const env={HOME:'/h',SHELL:'/bin/dsh',COLUMNS:'3',TERM:'dumb',COLORTERM:'old'};
	const services={pty:pty.service,env,pid:7,identity:async()=>({env,uid:1,euid:1,gid:1,egid:1,executable:async p=>p==='/bin/dsh'}),
		preferences:async()=>prefs,readlink:p=>files.readlink(p),readFile:p=>files.readFile(p),signal:async(pid,sig)=>{signals.push([pid,sig]);}};
	const record=name=>(screen,...args)=>events.push([name,...args.map(a=>a instanceof Uint8Array?[...a]:a)]);
	const screen=new TerminalScreen(1,1,attr,'/h',services,{ptyReady:record('ready'),data:record('data'),childExited:record('exit'),eof:record('eof'),error:record('error')});
	return {screen,pty,events,signals};
}
const size={rows:24,columns:80,pixelWidth:640,pixelHeight:384};
test('terminal_screen_launch_child on the first allocation, then resize, input and read control',async()=>{
	const f=fixture();
	assert.equal(f.pty.spawns.length,0);
	await f.screen.resize(size);
	const job=f.pty.spawns[0];
	assert.deepEqual(job.argv,['dsh']);
	assert.deepEqual(job.options,{...size,executable:'/bin/dsh',cwd:'/h',callerPid:7,
		env:{HOME:'/h',SHELL:'/bin/dsh',COLUMNS:'3',TERM:'xterm-256color',COLORTERM:'truecolor',VTE_VERSION:'7606',PWD:'/h'}});
	assert.deepEqual(f.events,[['ready',100,127]]);
	assert.equal(f.screen.pid,100);
	await f.screen.resize({...size,rows:30});await tick();
	assert.deepEqual(job.resizes,[[30,80,640,384]]);
	f.screen.write(Uint8Array.of(108,115,13));await tick();
	assert.deepEqual(job.writes,[[108,115,13]]);
	await f.screen.setReadEnabled(false);assert.deepEqual(job.readEnabled,[false]);
	const bytes=Uint8Array.of(27,91,109);job.handlers.onData(bytes);bytes.fill(0);
	assert.deepEqual(f.events.at(-1),['data',[27,91,109]]);
	// child-exited and eof go to the view as they come (it holds or destroys the tab)
	job.handlers.onExit(3<<8);job.handlers.onEnd();
	assert.deepEqual(f.events.slice(-2),[['exit',3<<8],['eof']]);
	// an exited child gets no SIGHUP on close
	await f.screen.close();
	assert.deepEqual(f.signals,[]);assert.equal(job.closed,1);
});
test('relaunch replaces the PTY; close sends SIGHUP to the process group and the child',async()=>{
	const f=fixture({attr:{...newTabAttr(),hold:true,command:['top','-d','1'],directory:'/w'}});
	await f.screen.resize(size);
	const first=f.pty.spawns[0];
	assert.deepEqual([first.argv,first.options.executable,first.options.cwd],[['top','-d','1'],'top','/w']);
	first.handlers.onExit(0);first.handlers.onEnd();
	await f.screen.launchChild();
	assert.equal(f.pty.spawns.length,2);assert.equal(first.closed,1);
	// events of the old PTY are dropped
	first.handlers.onData(Uint8Array.of(1));
	assert.ok(!f.events.some(e=>e[0]==='data'));
	await f.screen.close();
	assert.equal(f.pty.spawns[1].pid,101);
	// vte terminate_child: kill (-pgrp, SIGHUP) when the group is not ours, then kill (pid, SIGHUP)
	assert.deepEqual(f.signals,[[-101,1],[101,1]]);
	assert.equal(f.pty.spawns[1].closed,1);
	assert.deepEqual(await f.screen.getRestartCommand(),['--hold','/w','--working-directory','top -d 1','-e']);
});
test('Failed to execute child: spawn errors, custom command errors',async()=>{
	let f=fixture({attr:{...newTabAttr(),command:['/missing']}});
	await f.screen.resize(size);
	assert.deepEqual(f.events,[['error','Failed to execute child process \u201c/missing\u201d (No such file or directory)']]);
	f=fixture({prefs:{commandLoginShell:true,runCustomCommand:true,customCommand:'  '}});
	await f.screen.resize(size);
	assert.deepEqual(f.events,[['error','Empty custom command in the terminal preferences']]);
	f=fixture({prefs:{commandLoginShell:true,runCustomCommand:true,customCommand:null}});
	await f.screen.resize(size);
	assert.deepEqual(f.events,[['error',null]]);
	f=fixture({prefs:{commandLoginShell:true,runCustomCommand:true,customCommand:'/bin/dsh -i'}});
	await f.screen.resize(size);
	assert.deepEqual(f.pty.spawns[0].argv,['-dsh','-i']);
});
test('terminal_screen_get_working_directory: OSC 7 first, then /proc/PID/cwd, then the stored one',async()=>{
	const f=fixture();
	assert.equal(await f.screen.getWorkingDirectory(),'/h');
	await f.screen.resize(size);
	assert.equal(await f.screen.getWorkingDirectory(),'/srv/x');
	assert.equal(await f.screen.getWorkingDirectory('/osc7'),'/osc7');
	assert.deepEqual(vteMergeEnviron({A:'1',TERM:'x'},{TERM:'y',VTE_VERSION:'1'},null),{A:'1',TERM:'y',VTE_VERSION:'7606',COLORTERM:'truecolor'});
});
