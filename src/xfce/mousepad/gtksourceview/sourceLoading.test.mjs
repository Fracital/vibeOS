// GtkSourceView 4.8.4 testsuite/test-language.c, test-languagemanager.c,
// test-stylescheme.c, test-styleschememanager.c.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
const base='../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/';
const {GtkSourceLanguageManager}=require(base+'gtksourcelanguagemanager.js');
const {GtkSourceStyleSchemeManager}=require(base+'gtksourcestyleschememanager.js');
const {GtkSourceLanguage}=require(base+'gtksourcelanguage.js');
const {GtkSourceStyleScheme}=require(base+'gtksourcestylescheme.js');
const {parseSourceXml,content}=require(base+'sourceXml.js');
// Explicit read-only test adapter, production manager consumes guest FS.
const upstream=process.env.GTKSOURCEVIEW_SRC??'/home/dev/src/vibeos/.claude/upstream-src/gtksourceview-4.8.4';
const fs={readFile,readDir:readdir};
const languages=join(upstream,'data/language-specs'),styles=join(upstream,'data/styles');
const testLanguages=join(upstream,'testsuite/language-specs'),testStyles=join(upstream,'testsuite/styles');
test('all pinned language files load unchanged',async()=>{
	const names=(await readdir(languages)).filter(name=>name.endsWith('.lang'));
	const warnings=[];
	const manager=new GtkSourceLanguageManager(fs,[languages],undefined,undefined,s=>warnings.push(s));
	const ids=await manager.getLanguageIds();
	assert.deepEqual(warnings,[]);
	assert.equal(ids.length,names.length);
	for(const id of ids){
		const lang=await manager.getLanguage(id);
		assert.equal(lang.getId(),id);assert.equal(await manager.getLanguage(id),lang);
	}
});
test('upstream language properties',async()=>{
	const manager=new GtkSourceLanguageManager(fs,[languages,testLanguages]);
	const full=await manager.getLanguage('test-full'),empty=await manager.getLanguage('test-empty');
	assert.deepEqual([full.getName(),full.getSection(),full.getHidden(),full.getMetadata('extra-meta')],['Test Full','Sources',false,'extra']);
	assert.deepEqual(full.getMimeTypes().sort(),['application/x-test','text/x-test']);
	assert.deepEqual(full.getGlobs().sort(),['*.test','*.tst']);
	assert.deepEqual(full.getStyleIds().sort(),['test-full:keyword','test-full:string']);
	assert.equal(full.getStyleName('test-full:string'),'String');
	assert.deepEqual([empty.getName(),empty.getSection(),empty.getHidden(),empty.getMetadata('extra-meta'),empty.getMimeTypes(),empty.getGlobs(),empty.getStyleIds()],['Test Empty','Others',true,null,null,null,null]);
});
test('upstream guess language vectors',async()=>{
	const types={isA:(a,b)=>a===b||a==='application/xslt+xml'&&['application/xml','text/xml'].includes(b),equals:(a,b)=>a===b,fromMime:m=>m};
	const manager=new GtkSourceLanguageManager(fs,[languages],types);
	for(const [filename,mime,id] of [
		['foo.abcdef',null,null],['foo.abcdef','',null],[null,'image/png',null],['','image/png',null],
		['foo.c',null,'c'],['foo.c','','c'],[null,'text/x-csrc','c'],['','text/x-csrc','c'],
		['foo.c','text/x-csrc','c'],['foo.mo','text/x-modelica','modelica'],['foo.mo','','modelica'],
		['foo.c','text/x-fortran','c'],['foo.xml','application/xslt+xml','xslt'],
	])assert.equal((await manager.guessLanguage(filename,mime))?.getId()??null,id,JSON.stringify([filename,mime]));
	for(const [filename,mime] of [[null,null],['',null],[null,''],['','']])await assert.rejects(manager.guessLanguage(filename,mime));
});
test('all pinned style files load unchanged, test metadata and alpha',async()=>{
	const names=(await readdir(styles)).filter(name=>name.endsWith('.xml'));
	const warnings=[];
	const manager=new GtkSourceStyleSchemeManager(fs,[styles,testStyles],undefined,s=>warnings.push(s));
	const ids=await manager.getSchemeIds();
	assert.equal(ids.length,names.length+1);
	const scheme=await manager.getScheme('test');
	assert.deepEqual([scheme.getId(),scheme.getName(),scheme.getDescription(),scheme.getAuthors()],['test','Test','Test color scheme',['Paolo Borelli','John Doe']]);
	assert.equal(scheme.getStyle('def:comment').foreground,'#FF0000');
	assert.equal(scheme.getStyle('def:net-address').background,'#FFFFFF');
	assert.deepEqual(scheme.getCurrentLineColor(),[100/255,0,0,0.5]);
	assert.deepEqual(scheme.getCurrentLineColor(),scheme.getBackgroundPatternColor());
	assert.deepEqual(warnings,[]);
	manager.prependSearchPath(testStyles);
	assert.equal((await manager.getScheme('classic')).getFilename(),join(testStyles,'classic.xml'));
});
test('scheme inheritance, cache, unknown parent and cycle removal',async()=>{
	const mk=(id,parent,extra='')=>'<style-scheme version="1.0" id="'+id+'" name="'+id+'"'+(parent?' parent-scheme="'+parent+'"':'')+'>'+extra+'</style-scheme>';
	const entries={
		'base.xml':mk('base',null,'<color name="ink" value="#123456"/><style name="text" foreground="ink"/>'),
		'child.xml':mk('child','base','<style name="line-numbers" foreground="ink"/>'),
		'bad.xml':mk('bad','missing'),'a.xml':mk('a','b'),'b.xml':mk('b','a'),
	};
	const fs={readDir:async()=>Object.keys(entries),readFile:async p=>new TextEncoder().encode(entries[p.split('/').at(-1)])};
	const warnings=[],manager=new GtkSourceStyleSchemeManager(fs,['/styles'],undefined,s=>warnings.push(s));
	assert.deepEqual(await manager.getSchemeIds(),['base','child']);
	const child=await manager.getScheme('child');
	assert.equal(child.getStyle('text').foreground,'#123456');
	assert.equal(child.getStyle('line-numbers').foreground,'#123456');
	assert.equal(await manager.getScheme('bad'),null);
	assert.ok(warnings.some(s=>s.includes('Reference cycle')));
});
test('XML decoding, invalid files and no external entity loading',()=>{
	assert.equal(content(parseSourceXml('<a>&lt;&amp;&#x1f600;<![CDATA[&]]></a>')),'<&\u{1f600}&');
	for(const invalid of ['<a></b>','<a attr="x" attr="y"/>','<a>&secret;</a>','<!DOCTYPE a SYSTEM "file:///secret"><a/>'])assert.throws(()=>parseSourceXml(invalid));
	assert.throws(()=>GtkSourceLanguage.parse('broken.lang','<language name="X" version="3.0"/>'));
	assert.throws(()=>GtkSourceStyleScheme.parse('broken.xml','<style-scheme id="x" name="X" version="1.0"><style name="x" use-style="unknown"/></style-scheme>'));
});
