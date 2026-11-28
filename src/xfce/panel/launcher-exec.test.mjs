import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shellParseArgv,shellQuote,expandFieldCodes,uriListExtract,supportedDrop,execBatches,uriFromPath,itemMarkup,ShellError} from './plugins/launcher/launcher-exec.ts';
import {addVisible,removeQuestion,markupName} from './plugins/launcher/launcher-dialog.ts';

test('g_shell_parse_argv quoting rules',()=>{
	assert.deepEqual(shellParseArgv('a  "b c" \'d "e\' f\\ g "h\\$i\\j"'),['a','b c','d "e','f g','h$i\\j']);
	assert.deepEqual(shellParseArgv('a #comment\nb'),['a','b']);
	assert.deepEqual(shellParseArgv('a#b'),['a#b']);
	assert.throws(()=>shellParseArgv('"open'),ShellError);
	assert.throws(()=>shellParseArgv('   '),ShellError);
	assert.deepEqual(shellParseArgv(shellQuote('it\'s')),['it\'s']);
});

test('xfce_expand_desktop_entry_field_codes',()=>{
	const context={uriList:['file:///x%20y','https://h/'],icon:'ic',name:'N',uri:'file:///k',requiresTerminal:false,terminalOpener:'xfce-open'};
	// %F keeps the separator of a URI without a local path
	assert.equal(expandFieldCodes('a %f %F %u %U %i %c %k %% %z',context),'a \'/x y\' \'/x y\'  \'file:///x%20y\' \'file:///x%20y\' \'https://h/\' --icon \'ic\' \'N\' \'file:///k\' % ');
	assert.equal(expandFieldCodes('a %i',{...context,icon:'',requiresTerminal:true}),'xfce-open --launch TerminalEmulator a ');
	assert.equal(expandFieldCodes('a %',context),'a %');
});

test('launcher_plugin_uri_list_extract and supported_drop',()=>{
	assert.deepEqual(uriListExtract('text/uri-list','# c\r\nfile:///a\r\n\r\n  file:///b  \n'),['file:///a','file:///b']);
	assert.deepEqual(uriListExtract('text/plain','/tmp/a b\nnot a uri\nhttps://x/\r'),['file:///tmp/a%20b','https://x/']);
	assert.deepEqual(uriListExtract('text/plain',''),[]);
	assert.equal(supportedDrop(['Files','text/plain','text/uri-list'],false),'text/plain');
	assert.equal(supportedDrop(['text/uri-list'],true),undefined);
	assert.equal(supportedDrop(['text/html'],false),undefined);
});

test('item_exec batches and path URIs',()=>{
	assert.deepEqual(execBatches('a %f',['1','2']),[['1'],['2']]);
	assert.deepEqual(execBatches('a %U',['1','2']),[['1','2']]);
	assert.deepEqual(execBatches('a',[]),[[]]);
	assert.equal(uriFromPath('/a b/c+d@e#f'),'file:///a%20b/c+d@e%23f');
	assert.equal(itemMarkup('A&B','<c>'),'<b>A&amp;B</b>\n&lt;c&gt;');
});

test('add dialog search matches the escaped markup, remove question',()=>{
	assert.equal(addVisible('',''),true);
	assert.equal(addVisible('TERM','<b>Terminal</b>'),true);
	// the casefolded markup includes the escaped bold tags
	assert.equal(addVisible('lt;b','<b>X</b>'),true);
	assert.equal(addVisible('zz','<b>X</b>'),false);
	assert.equal(removeQuestion(['Term']),'Are you sure you want to remove "Term"?');
	assert.equal(removeQuestion(['']),'Are you sure you want to remove "Unnamed item"?');
	assert.equal(removeQuestion(['a','b']),'Are you sure that you want to remove these 2 items?');
	assert.equal(markupName('<b>A &amp; B</b>\nc'),'A & B');
});
