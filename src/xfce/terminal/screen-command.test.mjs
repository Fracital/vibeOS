import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newTabAttr,TitleMode} from '../../../.parity/app-oracle/js/options.js';
import {getChildCommand,getChildEnvironment,screenTitle,parseTitle,childExit} from '../../../.parity/app-oracle/js/screen-command.js';
test('command priority and FILE_AND_ARGV_ZERO semantics',async()=>{
	const tab=newTabAttr(),identity={env:{SHELL:'/bin/zsh'},uid:1000,euid:1000,gid:1000,egid:1000,loginShell:'/bin/bash',executable:async p=>['/bin/zsh','/bin/bash','/bin/sh'].includes(p)};
	assert.deepEqual(await getChildCommand(tab,identity,true,false,null),{file:'/bin/zsh',argv:['-zsh']});
	assert.deepEqual(await getChildCommand(tab,{...identity,euid:0},false,false,null),{file:'/bin/bash',argv:['bash']});
	assert.deepEqual(await getChildCommand(tab,identity,true,true,'/usr/bin/mysh -c "a b"'),{file:'/usr/bin/mysh',argv:['-mysh','-c','a b']});
	tab.command=['echo','hello'];assert.deepEqual(await getChildCommand(tab,identity,true,true,'no'),{file:'echo',argv:['echo','hello']});
	tab.command=null;
	await assert.rejects(getChildCommand(tab,identity,false,true,''),/Empty custom command/);
	await assert.rejects(getChildCommand(tab,{...identity,executable:async()=>false},false,false,null),/Unable to determine/);
});
test('guest environment, title formats and POSIX wait status',()=>{
	assert.deepEqual(getChildEnvironment({TERM:'xterm',COLUMNS:'80',LINES:'24',DISPLAY:':0',SHELL:'/bin/bash',PWD:'/home/guest'}),{SHELL:'/bin/bash',PWD:'/home/guest',COLORTERM:'xfce4-terminal'});
	assert.equal(parseTitle('%# %d %D %w %% %x %',7,'/a/b/','vim'),'7 b /a/b/ vim %% %x %');
	const tab=newTabAttr();assert.equal(screenTitle(tab,7,'/tmp','vim','Terminal',TitleMode.Append),'Terminal - vim');
	tab.dynamic_title_mode=TitleMode.Prepend;assert.equal(screenTitle(tab,7,'/tmp','vim','Terminal',TitleMode.Append),'vim - Terminal');
	tab.title='%d:%w';assert.equal(screenTitle(tab,7,'/tmp',null,'Terminal',TitleMode.Hide),'tmp:Untitled');
	assert.deepEqual(childExit(2<<8,false,true),{destroy:true});
	assert.deepEqual(childExit(2<<8,true,true),{destroy:false,message:'The child process exited normally with status 2.'});
	assert.deepEqual(childExit(2,true,true),{destroy:false,message:'The child process was aborted by signal 2.'});
});
