// terminal-encoding-action.c behavior of encoding-action.view.ts: the
// charset table against the upstream source, the rebuilt radio menu, the
// tree model of the preferences combo, g_get_charset of the wasm process
// and what the no-ICU VTE does with a selected charset.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDom} from './dialogs.test-env.mjs';
installDom();
const m=await import('./encoding-action.view.ts');
const {GtkMenu,GtkRadioMenuItem}=await import('../../vgtk/widgets/menu.ts');

const C=readFileSync('/home/dev/src/vibeos/.claude/upstream-src/xfce4-terminal-bcc92696/terminal/terminal-encoding-action.c','utf8');

test('group names and charsets match terminal_encodings_names / terminal_encodings_charsets',()=>{
	const names=[...C.slice(C.indexOf('terminal_encodings_names[]'),C.indexOf('};',C.indexOf('terminal_encodings_names[]'))).matchAll(/N_ \("([^"]+)"\)/g)].map(x=>x[1]);
	assert.deepEqual(m.terminalEncodingsNames,names);
	const block=C.slice(C.indexOf('terminal_encodings_charsets[][8]'),C.indexOf('};',C.indexOf('terminal_encodings_charsets[][8]')));
	const rows=[...block.matchAll(/\{([^}]*)\}/g)].map(x=>[...x[1].matchAll(/"([^"]+)"/g)].map(y=>y[1]));
	assert.deepEqual(m.terminalEncodingsCharsets,rows);
	assert.equal(rows.length,names.length);
	assert.ok(rows.every(r=>r.length<8),'every row fits the [8] array with its NULL');
});

test('g_get_charset in the wasm process: musl C.UTF-8 default, C and POSIX are ASCII, CHARSET overrides',()=>{
	assert.equal(m.gGetCharset({}).charset,'UTF-8');
	assert.equal(m.gGetCharset({LANG:'C'}).charset,'ASCII');
	assert.equal(m.gGetCharset({LANG:'POSIX'}).charset,'ASCII');
	assert.equal(m.gGetCharset({LC_ALL:'C',LANG:'de_DE.UTF-8'}).charset,'ASCII');
	assert.equal(m.gGetCharset({LANG:'de_DE.ISO-8859-1'}).charset,'UTF-8','unknown names get the C.UTF-8 map');
	assert.equal(m.gGetCharset({LANG:'C/x'}).charset,'UTF-8','a slash falls back to C.UTF-8');
	assert.deepEqual(m.gGetCharset({CHARSET:'ISO-8859-15',LANG:'C'}),{charset:'ISO-8859-15',isUtf8:false});
});

test('the wasm VTE accepts only UTF-8: other charsets warn and the encoding stays UTF-8',()=>{
	assert.deepEqual(m.vteTerminalSetEncodingNoIcu(null),{ok:true});
	assert.deepEqual(m.vteTerminalSetEncodingNoIcu('utf-8'),{ok:true});
	assert.deepEqual(m.vteTerminalSetEncodingNoIcu('ISO-8859-1'),{ok:false,error:'ICU support not available'});
	assert.deepEqual(m.terminalScreenSetEncodingWasm('KOI8-R','UTF-8'),{encoding:'UTF-8',warning:'Failed to set encoding KOI8-R'});
	assert.deepEqual(m.terminalScreenSetEncodingWasm(null,'UTF-8'),{encoding:'UTF-8'});
	assert.deepEqual(m.terminalScreenSetEncodingWasm('','ASCII'),{encoding:'UTF-8',warning:'Failed to set encoding ASCII'},'empty is g_get_charset');
});

test('menu model: Default is active for the default charset, otherwise the charset and its group are marked',()=>{
	let model=m.terminalEncodingMenuModel('UTF-8','UTF-8');
	assert.equal(model.defaultItem.label,'Default (UTF-8)');assert.equal(model.defaultItem.active,true);
	assert.ok(model.groups.every(g=>!g.bold&&g.items.every(i=>!i.active)));
	model=m.terminalEncodingMenuModel('UTF-8','ASCII');
	assert.equal(model.defaultItem.active,false);
	const unicode=model.groups.find(g=>g.label==='Unicode');assert.equal(unicode.bold,true);assert.equal(unicode.items[0].active,true);
	// ISO-8859-16 is in two groups: the first one wins
	model=m.terminalEncodingMenuModel('ISO-8859-16','UTF-8');
	assert.equal(model.groups.filter(g=>g.bold).map(g=>g.label).join(),'South-Eastern Europe');
	model=m.terminalEncodingMenuModel('X-UNKNOWN','UTF-8');
	const other=model.groups.at(-1);assert.equal(other.bold,true);assert.deepEqual(other.items.at(-1),{label:'X-UNKNOWN',charset:'X-UNKNOWN',active:true});
});

test('the action menu is rebuilt on show and emits encoding-changed with the charset or null',()=>{
	const action=m.terminalEncodingActionNew('set-encoding','Set _Encoding','UTF-8');
	m.terminalEncodingActionSetCharset(action,'UTF-8');
	const item=action.createMenuItem();
	assert.equal(item.getProperty('label'),'Set Encoding');
	const menu=new GtkMenu();
	action.menuShown(menu);
	const children=menu.getChildren();
	assert.equal(children.length,1+m.terminalEncodingsNames.length);
	assert.ok(children[0] instanceof GtkRadioMenuItem);assert.equal(children[0].getActive(),true);
	const got=[];action.connect('encoding-changed',(_a,charset)=>got.push(charset));
	// a second show drops and rebuilds the children
	action.menuShown(menu);
	assert.equal(menu.getChildren().length,children.length);
	const items=[];
	for(const child of menu.getChildren().slice(1)){const s=child['submenu'];if(s)items.push(...s.getChildren());}
	const iso=items.find(i=>i.getProperty('label')==='ISO-8859-15');
	assert.ok(iso,'charset radio items exist in the submenus');
	iso.activate();
	menu.getChildren()[0].activate();
	assert.deepEqual(got,['ISO-8859-15',null]);
});

test('terminal_encoding_model_new: default row, group rows, a custom charset appended to Other',()=>{
	let {rows,current}=m.terminalEncodingModelNew(null,'UTF-8');
	assert.equal(rows.length,1+22);assert.equal(current,rows[0]);
	assert.deepEqual([rows[0].value,rows[0].isCharset],[null,true]);
	assert.deepEqual([rows[1].title,rows[1].value,rows[1].isCharset],['Western European',null,false]);
	({rows,current}=m.terminalEncodingModelNew('GBK','UTF-8'));
	assert.equal(current.title,'GBK');assert.equal(current.parent.title,'Chinese Simplified');
	({rows,current}=m.terminalEncodingModelNew('CUSTOM','UTF-8'));
	assert.equal(current.parent,rows.at(-1));assert.equal(current.isCharset,true);assert.equal(current.value,'CUSTOM');
	({current}=m.terminalEncodingModelNew('','UTF-8'));
	assert.equal(current.value,null,'IS_STRING: empty is the default');
});

test('Set Encoding selection updates active radio checkmark, category bolding, and VTE decoder',async()=>{
	const {Terminal}=await import('./vte/vte.ts');
	const action=m.terminalEncodingActionNew('set-encoding','Set _Encoding','UTF-8');
	const term=new Terminal(20,3,10);
	action.connect('encoding-changed',(_a,charset)=>{
		const effective=charset!=null&&charset!==''?charset:'UTF-8';
		term.setEncoding(effective);
		action.setCharset(term.getEncoding());
	});
	const menu=new GtkMenu();
	action.menuShown(menu);
	// Find WINDOWS-1252 in Western European and activate it
	const western=menu.getChildren().slice(1).find(i=>i.getProperty('label')==='Western European');
	const win1252=western['submenu'].getChildren().find(i=>i.getProperty('label')==='WINDOWS-1252');
	assert.ok(win1252);
	win1252.activate();
	assert.equal(term.getEncoding(),'WINDOWS-1252');
	assert.equal(action.getCurrent(),'WINDOWS-1252');
	// Byte 0x80 in WINDOWS-1252 is U+20AC (€)
	term.feed(new Uint8Array([0x80,0x35]));
	assert.equal(term.getText(0,0,0,5,false,false).trim(),'€5');
	// Re-opening the menu marks WINDOWS-1252 active and Default inactive
	action.menuShown(menu);
	assert.equal(menu.getChildren()[0].getActive(),false);
	const western2=menu.getChildren().slice(1).find(i=>i.getProperty('label')==='Western European');
	const win1252_2=western2['submenu'].getChildren().find(i=>i.getProperty('label')==='WINDOWS-1252');
	assert.equal(win1252_2.getActive(),true);
	// Selecting Default resets to UTF-8
	menu.getChildren()[0].activate();
	assert.equal(term.getEncoding(),'UTF-8');
	assert.equal(action.getCurrent(),'UTF-8');
});
