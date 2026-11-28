import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newTabAttr,TitleMode} from './options.ts';
import {getChildCommand,getChildEnvironment,screenTitle,parseTitle,childExit} from './screen-command.ts';
test('terminal_screen_get_child_command: priority and G_SPAWN_FILE_AND_ARGV_ZERO argv[0]',async()=>{
	const identity={env:{SHELL:'/bin/zsh'},uid:1000,euid:1000,gid:1000,egid:1000,loginShell:'/bin/bash',executable:async p=>['/bin/zsh','/bin/bash','/bin/sh'].includes(p)};
	assert.deepEqual(await getChildCommand(null,identity,true,false,null),{file:'/bin/zsh',argv:['-zsh']});
	assert.deepEqual(await getChildCommand(null,{...identity,euid:0},false,false,null),{file:'/bin/bash',argv:['bash']});
	assert.deepEqual(await getChildCommand(null,{...identity,euid:0,loginShell:'/bin/nope'},false,false,null),{file:'/bin/sh',argv:['sh']});
	assert.deepEqual(await getChildCommand(null,identity,true,true,'/usr/bin/mysh -c "a b"'),{file:'/usr/bin/mysh',argv:['-mysh','-c','a b']});
	assert.deepEqual(await getChildCommand(['echo','hello'],identity,true,true,'no'),{file:'echo',argv:['echo','hello']});
	await assert.rejects(getChildCommand(null,identity,false,true,''),{message:'Empty custom command in the terminal preferences'});
	await assert.rejects(getChildCommand(null,identity,false,true,'# only a comment'),{message:'Empty custom command in the terminal preferences'});
	await assert.rejects(getChildCommand(null,identity,false,true,'sh "x'),/Text ended before matching quote/);
	await assert.rejects(getChildCommand(null,identity,false,true,null),e=>e.detail===null);
	await assert.rejects(getChildCommand(null,{...identity,executable:async()=>false},false,false,null),{message:'Unable to determine your login shell.'});
});
test('terminal_screen_get_child_environment, titles and the relaunch message',()=>{
	assert.deepEqual(getChildEnvironment({TERM:'xterm',COLUMNS:'80',LINES:'24',DISPLAY:':0',WAYLAND_DISPLAY:'w',WINDOWID:'1',COLORTERM:'x',GNOME_DESKTOP_ICON:'i',SHELL:'/bin/bash',PWD:'/home/guest'}),{SHELL:'/bin/bash',PWD:'/home/guest',COLORTERM:'xfce4-terminal'});
	assert.equal(parseTitle('%# %d %D %w %% %x %',7,'/a/b/','vim'),'7 b /a/b/ vim %% %x %');
	assert.equal(parseTitle(null,7,'/a','vim'),'');
	const tab=newTabAttr();assert.equal(screenTitle(tab,7,'/tmp','vim','Terminal',TitleMode.Append),'Terminal - vim');
	tab.dynamic_title_mode=TitleMode.Prepend;assert.equal(screenTitle(tab,7,'/tmp','vim','Terminal',TitleMode.Append),'vim - Terminal');
	tab.title='%d:%w';assert.equal(screenTitle(tab,7,'/tmp',null,'Terminal',TitleMode.Hide),'tmp:Untitled');
	assert.deepEqual(childExit(2<<8,false,true),{destroy:true});
	assert.deepEqual(childExit(2<<8,true,true),{destroy:false,message:'The child process exited normally with status 2.'});
	assert.deepEqual(childExit(2,true,true),{destroy:false,message:'The child process was aborted by signal 2.'});
	assert.deepEqual(childExit(2<<8,true,false),{destroy:false});
});
