// terminal-search-dialog.c behavior of search-dialog.view.ts: the PCRE2
// flags and pattern of terminal_search_dialog_get_regex, the cached regex,
// button sensitivity and default response, Enter / Shift+Enter, the
// accel map accelerators and the opacity preference.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './dialogs.test-env.mjs';
installDom();
const m=await import('./search-dialog.view.ts');
const {pcre2Match,PCRE2_CASELESS}=await import('./vte/regex.ts');
// pcre2_match over the code points of text, as the screen search runs it
const matches=(regex,text)=>{const cp=Array.from(text,c=>c.codePointAt(0));return pcre2Match(regex,cp,cp.length,0,0).rc>0;};
const {TerminalPreferencesView}=await import('./preferences-dialog.view.ts');

function makeDialog(accels={}){
	const sent=[];
	const preferences=new TerminalPreferencesView((n,v)=>sent.push([n,v]));
	const dialog=m.terminalSearchDialogNew({preferences,accelFor:path=>accels[path]});
	const responses=[];dialog.connect('response',(_d,r)=>responses.push(r));
	return {dialog,preferences,sent,responses};
}
const key=(target,init)=>{const e={type:'keydown',key:'',shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,defaultPrevented:false,
	preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.propagationStopped=true;},...init};target.dispatchEvent(e);return e;};

test('search option mapping: escaping, CASELESS, the G_REGEX_MULTILINE value and word boundaries',()=>{
	const base=m.PCRE2_UTF|m.PCRE2_NO_UTF_CHECK|m.PCRE2_MULTILINE;
	assert.equal(m.terminalSearchPattern({text:'',matchCase:false,matchRegex:false,matchWord:false}),null);
	assert.deepEqual(m.terminalSearchPattern({text:'a.b(c)',matchCase:false,matchRegex:false,matchWord:false}),{pattern:'a\\.b\\(c\\)',flags:base|m.PCRE2_CASELESS});
	assert.deepEqual(m.terminalSearchPattern({text:'a.b',matchCase:true,matchRegex:true,matchWord:false}),{pattern:'a.b',flags:base|2});
	// G_REGEX_MULTILINE (1 << 1) ORed into PCRE2 flags is PCRE2_ALT_BSUX
	assert.equal(m.G_REGEX_MULTILINE,m.PCRE2_ALT_BSUX);
	assert.deepEqual(m.terminalSearchPattern({text:'x+',matchCase:true,matchRegex:false,matchWord:true}),{pattern:'\\bx\\+\\b',flags:base});
	assert.equal(m.gRegexEscapeString('\\|()[]{}^$*+?.-\0'),'\\\\\\|\\(\\)\\[\\]\\{\\}\\^\\$\\*\\+\\?\\.-\\0');
});

test('vte_regex_new_for_search compiles to the VteRegex the screen searches with, errors as GError text',()=>{
	const r=m.vteRegexNewForSearch('\\bfoo\\b',m.PCRE2_UTF|m.PCRE2_NO_UTF_CHECK|m.PCRE2_MULTILINE|m.PCRE2_CASELESS);
	assert.equal(r.purpose,'search');
	assert.ok(matches(r,'a FOO b'));assert.ok(!matches(r,'afoob'));
	assert.ok(r.hasCompileFlags(PCRE2_CASELESS));
	assert.throws(()=>m.vteRegexNewForSearch('(',m.PCRE2_UTF),/^Error: Failed to compile pattern to regex at offset/);
	assert.throws(()=>m.vteRegexNewForSearch('a\\Cb',m.PCRE2_UTF),/\\C is disabled/);
});

test('entry text drives Previous/Next sensitivity and the default response; the regex is cached until a toggle',()=>{
	const {dialog}=makeDialog();
	assert.equal(dialog.buttonPrev.getProperty('sensitive'),false);
	assert.equal(dialog.getProperty('default-response'),-7);
	assert.equal(dialog.getRegex(),null);
	dialog.entry.setText('needle');
	assert.equal(dialog.buttonNext.getProperty('sensitive'),true);
	assert.equal(dialog.getProperty('default-response'),m.TERMINAL_RESPONSE_SEARCH_PREV);
	const first=dialog.getRegex();
	assert.equal(dialog.getRegex(),first,'last_gregex is reused');
	assert.ok(first.flags&PCRE2_CASELESS,'case insensitive by default');
	assert.ok(matches(first,'a NEEDLE'));
	dialog.matchCase.setActive(true);
	const second=dialog.getRegex();
	assert.notEqual(second,first);assert.equal(second.flags&PCRE2_CASELESS,0);
	assert.ok(!matches(second,'a NEEDLE'));assert.ok(matches(second,'a needle'));
	assert.equal(dialog.getWrapAround(),true,'wrap around starts active');
	dialog.entry.emit('icon-release','secondary');
	assert.equal(dialog.entry.getText(),'');
	dialog.destroy();
});

test('Return searches backwards, Shift+Return forwards; window accelerators activate the buttons',()=>{
	const {dialog,responses}=makeDialog({'<Actions>/terminal-window/search-next':'<Primary><Shift>g','<Actions>/terminal-window/search-prev':'<Primary><Shift>h'});
	dialog.entry.setText('x');
	key(dialog.entry.element,{key:'Enter'});
	key(dialog.entry.element,{key:'Enter',shiftKey:true});
	key(dialog.element,{key:'G',ctrlKey:true,shiftKey:true});
	key(dialog.element,{key:'H',ctrlKey:true,shiftKey:true});
	assert.deepEqual(responses,[m.TERMINAL_RESPONSE_SEARCH_PREV,m.TERMINAL_RESPONSE_SEARCH_NEXT,m.TERMINAL_RESPONSE_SEARCH_NEXT,m.TERMINAL_RESPONSE_SEARCH_PREV]);
	dialog.entry.setText('');
	key(dialog.element,{key:'G',ctrlKey:true,shiftKey:true});
	assert.equal(responses.length,4,'insensitive buttons ignore the accelerator');
	assert.equal(m.acceleratorMatches('<Control>F3',{key:'F3',ctrlKey:true,shiftKey:false,altKey:false,metaKey:false}),true);
	dialog.destroy();
});

test('misc-search-dialog-opacity binds the scale both ways and fades the dialog',()=>{
	const {dialog,preferences,sent}=makeDialog();
	preferences.changed('misc-search-dialog-opacity',40);
	dialog.present();
	assert.equal(dialog.element.style.opacity,'0.4');
	const scale=dialog['opacityScale'];
	scale.setValue(75);
	assert.deepEqual(sent.at(-1),['misc-search-dialog-opacity',75]);
	assert.equal(dialog.element.style.opacity,'0.75');
	dialog.destroy();
});
