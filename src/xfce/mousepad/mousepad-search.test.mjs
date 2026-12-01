// Mousepad 0.7.0 e9b6bebf search (mousepad-document.c, mousepad-history.c,
// mousepad-search-bar.c label) over the GtkSourceView 4.8.4 search engine
// (gtksourcesearchcontext.c, gtk_text_iter_forward_search, GLib 2.86 GRegex
// replacement). Expected values follow the C sources and PCRE2 10.44 rules.
// Run: node --test src/xfce/mousepad/mousepad-search.test.mjs
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
// vgtk sources use extensionless imports and parameter properties
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.endsWith('.ts')||!url.includes('/src/'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {GtkSourceBuffer}=await import('./gtksourceview/gtksourcebuffer.ts');
const {GtkSourceSearchSettings}=await import('./gtksourceview/gtksourcesearchsettings.ts');
const {GtkSourceSearchContext}=await import('./gtksourceview/gtksourcesearchcontext.ts');
const {GRegex,GRegexError,gRegexEscapeString,gRegexCheckReplacement,gRegexExpandReplacement}=await import('./gtksourceview/gregex.ts');
const {gUtf8Casefold}=await import('./gtksourceview/gunicode.ts');
const {GtkTextSearch}=await import('./gtksourceview/gtktextsearch.ts');
const {MousepadDocumentSearch,MousepadSearchResults,MOUSEPAD_SEARCH_FLAGS:F,mousepadSearchHitsLabel,gStrcmp0}=await import('./mousepad-search.ts');
const {MousepadSearchSettings,MousepadSearchSettingsHost,SEARCH_SETTING}=await import('./mousepad-search-settings.ts');
const {mousepadHistorySearchInsertText,mousepadHistorySearchResize,mousepadHistorySearchInit}=await import('./mousepad-history-search.ts');

const fixture=(text,properties={})=>{
	const b=new GtkSourceBuffer({text});
	const s=new GtkSourceSearchSettings(properties);
	const c=new GtkSourceSearchContext(b,s);
	return {b,s,c,close(){c.dispose();b.dispose();s.dispose();}};
};
const flush=(b,c)=>c.updateHighlight(...b.getBounds(),true);
const all=(c,b)=>{flush(b,c);const out=[];let r=c.forward(b.getStartIter());const seen=new Set();while(r.found&&!seen.has(r.matchStart.getOffset())){seen.add(r.matchStart.getOffset());out.push([r.matchStart.getOffset(),r.matchEnd.getOffset()]);r=c.forward(r.matchEnd);if(r.hasWrappedAround)break;}return out;};
const matches=(pattern,subject,options={})=>{const r=new GRegex(pattern,options);const out=[];for(let at=0;;){const m=r.match(subject,at);if(!m)return out;out.push(subject.slice(m.start,m.end));at=m.end;}};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const settle=async(n=20)=>{for(let i=0;i<n;i++)await tick();};

test('literal search: case-insensitive by default, GLib case folding and NFD',()=>{
	const {b,s,c,close}=fixture('Foo foo FOO fOo');
	try{
		s.setSearchText('foo');
		assert.deepEqual(all(c,b),[[0,3],[4,7],[8,11],[12,15]]);
		s.setCaseSensitive(true);
		assert.deepEqual(all(c,b),[[4,7]]);
		s.setCaseSensitive(false);
		// g_utf8_casefold: U+00DF folds to "ss", U+1E9E too, the match spans the one character
		b.setText('Ma\u00dfe MASSE Ma\u1e9ee');s.setSearchText('ss');
		assert.deepEqual(all(c,b),[[2,3],[7,9],[13,14]]);
		// decomposed haystack: e + U+0301 matches U+00E9, never a bare prefix of a base and its mark
		b.setText('cafe\u0301 cafe caf\u00e9');s.setSearchText('caf\u00e9');
		assert.deepEqual(all(c,b),[[0,5],[11,15]]);
		s.setSearchText('cafe');
		assert.deepEqual(all(c,b),[[6,10]]);
	}finally{close();}
});
test('literal search across lines, as gtk_text_iter_forward_search splits the needle',()=>{
	const {b,s,c,close}=fixture('ab\ncd\nab\ncx\n',{'search-text':'b\nc'});
	try{
		assert.deepEqual(all(c,b),[[1,4],[7,10]]);
		s.setSearchText('b\ncd');
		assert.deepEqual(all(c,b),[[1,5]]);
		s.setSearchText('B\nC');
		assert.deepEqual(all(c,b),[[1,4],[7,10]]);
	}finally{close();}
});
test('match whole word for literals and regexes',()=>{
	const {b,s,c,close}=fixture('word words sword word_ word',{'search-text':'word','at-word-boundaries':true});
	try{
		assert.deepEqual(all(c,b),[[0,4],[23,27]]);
		s.setRegexEnabled(true);
		// \bword\b with the UCP \w: U+005F LOW LINE is a word character
		assert.deepEqual(all(c,b),[[0,4],[23,27]]);
		s.setAtWordBoundaries(false);
		assert.equal(all(c,b).length,5);
	}finally{close();}
});
test('wrap around forward and backward, without wrap no result past the end',()=>{
	const {b,s,c,close}=fixture('x a x a x',{'search-text':'x','wrap-around':true});
	try{
		flush(b,c);
		const at=b.getIterAtOffset(9);
		let r=c.forward(at);
		assert.deepEqual([r.matchStart.getOffset(),r.matchEnd.getOffset(),r.hasWrappedAround],[0,1,true]);
		r=c.backward(b.getStartIter());
		assert.deepEqual([r.matchStart.getOffset(),r.hasWrappedAround],[8,true]);
		s.setWrapAround(false);flush(b,c);
		assert.equal(c.forward(b.getIterAtOffset(9)).found,false);
		assert.equal(c.backward(b.getStartIter()).found,false);
		r=c.backward(b.getIterAtOffset(8));
		assert.deepEqual([r.matchStart.getOffset(),r.hasWrappedAround],[4,false]);
	}finally{close();}
});
test('occurrences count, notify only once a scan completes, invalid regex counts 0',async()=>{
	const {b,s,c,close}=fixture('a1 b22 c333',{'search-text':'\\d+','regex-enabled':true});
	try{
		const seen=[];
		c.connect('notify::occurrences-count',()=>seen.push(c.getOccurrencesCount()));
		assert.equal(c.getOccurrencesCount(),-1);
		await settle();
		assert.deepEqual(seen,[3]);
		s.setSearchText('[');
		assert.ok(c.getRegexError() instanceof GRegexError);
		await settle();
		assert.deepEqual(seen,[3,0]);
		s.setSearchText(null);
		await settle();
		assert.deepEqual(seen,[3,0,0]);
	}finally{close();}
});
test('replace and replace all, literal and regex with backreferences',()=>{
	const {b,s,c,close}=fixture('one two one two',{'search-text':'one'});
	try{
		assert.equal(c.replaceAll('1',-1),2);
		assert.equal(b.getText(),'1 two 1 two');
		b.setText('John Smith, Jane Doe');
		s.setRegexEnabled(true);s.setSearchText('(?<first>\\w+) (\\w+)');
		assert.equal(c.replaceAll('\\2 \\g<first> [\\0] \\g<1>',-1),2);
		assert.equal(b.getText(),'Smith John [John Smith] John, Doe Jane [Jane Doe] Jane');
		b.setText('abc def');s.setSearchText('(\\w)(\\w+)');
		assert.equal(c.replaceAll('\\u\\1\\U\\2\\E!',-1),2);
		assert.equal(b.getText(),'ABC! DEF!');
		// without references, replace all inserts the text as is (gtksourceview issue 172)
		b.setText('a-b');s.setSearchText('-');
		assert.equal(c.replaceAll('\\n',-1),1);
		assert.equal(b.getText(),'a\\nb');
		// a malformed replacement replaces nothing
		b.setText('a-b');
		assert.equal(c.replaceAll('\\q\\1',-1),0);
		assert.equal(b.getText(),'a-b');
		const start=b.getIterAtOffset(1),end=b.getIterAtOffset(2);
		flush(b,c);
		assert.equal(c.replace(start,end,'\\x{263a}'),true);
		assert.equal(b.getText(),'a\u263ab');
	}finally{close();}
});
test('GRegex translation keeps PCRE2 UCP, NEWLINE_ANY and NOTEMPTY semantics',()=>{
	assert.deepEqual(matches('\\w+','h\u00e9llo w\u00f6rld_x 12 a\u0301b'),['h\u00e9llo','w\u00f6rld_x','12','a\u0301b']);
	assert.deepEqual(matches('\\d','1\u0662x'),['1','\u0662']);
	assert.deepEqual(matches('a??','aaa'),['a','a','a']);
	assert.deepEqual(matches('x*|y','yxy'),['y','x','y']);
	assert.deepEqual(matches('^\\w','ab\ncd\rde\u2028f',{multiline:true}),['a','c','d','f']);
	assert.deepEqual(matches('\\w$','ab\ncd',{multiline:true}),['b','d']);
	assert.deepEqual(matches('.+','ab\rcd\u0085ef'),['ab','cd','ef']);
	assert.deepEqual(matches('\\R','a\r\nb\nc'),['\r\n','\n']);
	assert.deepEqual(matches('(?i)abc|x','ABC abc X'),['ABC','abc','X']);
	assert.deepEqual(matches('a(?i)b|c','aB C c'),['aB','C','c']);
	assert.deepEqual(matches('(?>a+)ab|a++b','aaab'),['aaab']);
	assert.deepEqual(matches('(?<y>\\d)-\\k<y>|(?P<z>x)(?P=z)','1-1 2-3 xx'),['1-1','xx']);
	assert.deepEqual(matches('(a)(b)\\g{-1}\\g2\\g{1}','abbba'),['abbba']);
	assert.deepEqual(matches('[[:alpha:]]+|[[:digit:]]','ab1d\u00e9f'),['ab','1','d\u00e9f']);
	assert.deepEqual(matches('\\p{Greek}+','abc \u03b1\u03b2\u03b3'),['\u03b1\u03b2\u03b3']);
	assert.deepEqual(matches('a{2,}|x{','a aa aaaa x{'),['aa','aaaa','x{']);
	assert.deepEqual(matches('\\Qa.b\\E.','a.bc axbc'),['a.bc']);
	assert.deepEqual(matches('(?x) a  b # comment','ab a b'),['ab']);
	assert.deepEqual(matches('[\\w-]+','a-b c'),['a-b','c']);
	assert.deepEqual(matches('\\x41\\x{42}\\103','ABC'),['ABC']);
	assert.throws(()=>new GRegex('a)'),GRegexError);
	assert.throws(()=>new GRegex('(?|a)'),GRegexError);
	assert.throws(()=>new GRegex('\\2(a)'),GRegexError);
	assert.equal(gRegexEscapeString('a.b*c\\(d)\0'),'a\\.b\\*c\\\\\\(d\\)\\0');
});
test('g_regex replacement syntax: references, escapes, case changes, errors',()=>{
	const m=new GRegex('(\\w+)#(?<two>\\w+)').match('aa#bb',0);
	assert.equal(gRegexExpandReplacement('\\2-\\1-\\g<two>-\\g<2>-\\0',m),'bb-aa-bb-bb-aa#bb');
	assert.equal(gRegexExpandReplacement('\\U\\1\\E-\\u\\1-\\L\\U\\2-\\l\\U',m),'AA-Aa-BB-');
	assert.equal(gRegexExpandReplacement('\\t\\n\\\\\\x41\\101\\07',m),'\t\n\\AA\x07');
	assert.equal(gRegexExpandReplacement('\\9\\g<missing>\\g<MousepadReservedName>x',m),'x');
	assert.deepEqual(gRegexCheckReplacement('a\\1'),{hasReferences:true});
	assert.deepEqual(gRegexCheckReplacement('a\\n'),{hasReferences:false});
	for(const bad of ['\\','\\q','\\g','\\g<','\\g<>','\\g<a-b>','\\xz'])assert.throws(()=>gRegexCheckReplacement(bad),GRegexError);
});
test('gtk_text_iter_forward_search caseless offsets and g_utf8_casefold table',()=>{
	assert.equal(gUtf8Casefold('A\u00df\u0130\u2160\uab70'),'ass'+'i\u0307\u2170\u13a0');
	const chars=Array.from('x STRASSE stra\u00dfe');
	const search=new GtkTextSearch(chars,'stra\u00dfe',true);
	assert.deepEqual(search.forward(0),[2,9]);
	assert.deepEqual(search.forward(9),[10,16]);
	assert.equal(search.forward(10,15),null);
});
test('search history: prepend, move to front, size limit, disabled',()=>{
	const h=['b','c'];
	assert.deepEqual(mousepadHistorySearchInsertText('b',h,3),{index:0,stored:null});
	assert.deepEqual(mousepadHistorySearchInsertText('c',h,3),{index:2,stored:['c','b']});
	assert.deepEqual(mousepadHistorySearchInsertText('a',h,3),{index:3,stored:['a','c','b']});
	assert.deepEqual(mousepadHistorySearchInsertText('d',h,3),{index:3,stored:['d','a','c']});
	assert.deepEqual(mousepadHistorySearchInsertText('',h,3),{index:0,stored:null});
	assert.deepEqual(mousepadHistorySearchInsertText('x',null,3),{index:0,stored:null});
	assert.deepEqual(mousepadHistorySearchResize(h,2),['d','a']);
	assert.equal(mousepadHistorySearchResize(h,5),null);
	assert.deepEqual(mousepadHistorySearchInit(['a','b','a']),['b','a']);
});
test('occurrence label text and g_strcmp0',()=>{
	assert.equal(mousepadSearchHitsLabel(0,0),'0 matches');
	assert.equal(mousepadSearchHitsLabel(0,1),'1 match');
	assert.equal(mousepadSearchHitsLabel(1,1),'1 of 1 match');
	assert.equal(mousepadSearchHitsLabel(2,5),'2 of 5 matches');
	assert.equal(gStrcmp0('',null),1);
	assert.equal(gStrcmp0(null,null),0);
});
test('multi-document results wait for every open document',()=>{
	const r=new MousepadSearchResults(),d1={},d2={};
	assert.equal(r.collect(d1,2,'x',0,[d1,d2]),null);
	assert.equal(r.collect(d1,2,'x',F.AREA_ALL_DOCUMENTS,[d1,d2]),null);
	assert.equal(r.collect(d2,3,'x',F.AREA_ALL_DOCUMENTS,[d1,d2]),5);
	assert.equal(r.collect(d1,1,'x',0,[d1,d2]),4);
	assert.equal(r.collect(d2,3,'x',0,[d2]),3);
});
const documentFixture=(text,values={})=>{
	const writes=[],inserts=[];
	const settings=new MousepadSearchSettings((key,value)=>writes.push([key,value]),insert=>inserts.push(insert));
	settings.update(values);
	const buffer=new GtkSourceBuffer({text});
	const doc=new MousepadDocumentSearch(buffer,settings,true);
	const events=[];
	doc.connect('search-completed',(_d,cur,n,string,flags)=>events.push([cur,n,string,flags]));
	return {settings,buffer,doc,events,writes,inserts,close(){doc.dispose();buffer.dispose();}};
};
test('mousepad_document_search: select, find previous with wrap, cur_match of N',async()=>{
	const {buffer,doc,events,close}=documentFixture('cat dog cat dog cat');
	try{
		doc.search('cat',null,F.ITER_SEL_END|F.DIR_FORWARD|F.WRAP_AROUND|F.ACTION_SELECT);
		await settle();
		assert.deepEqual(buffer.getSelectionBounds().map(i=>i.getOffset()),[0,3]);
		assert.deepEqual(events.at(-1).slice(0,3),[1,3,'cat']);
		doc.search('cat',null,F.ITER_SEL_END|F.DIR_FORWARD|F.WRAP_AROUND|F.ACTION_SELECT);
		await settle();
		assert.deepEqual(events.at(-1).slice(0,2),[2,3]);
		buffer.placeCursor(buffer.getStartIter());
		doc.search('cat',null,F.ITER_SEL_START|F.DIR_BACKWARD|F.WRAP_AROUND|F.ACTION_SELECT);
		await settle();
		assert.deepEqual(buffer.getSelectionBounds().map(i=>i.getOffset()),[16,19]);
		assert.deepEqual(events.at(-1).slice(0,2),[3,3]);
		// a silent search with no match resets the index, a failed explicit one deselects
		doc.search('cow',null,F.ACTION_NONE|F.WRAP_AROUND);
		await settle();
		assert.deepEqual(events.at(-1).slice(0,3),[0,0,'cow']);
		doc.search('cow',null,F.ITER_SEL_START|F.DIR_FORWARD|F.WRAP_AROUND|F.ACTION_SELECT);
		await settle();
		assert.equal(buffer.getHasSelection(),false);
	}finally{close();}
});
test('mousepad_document_search: replace one then select next, replace all in document and selection',async()=>{
	const {buffer,doc,settings,close}=documentFixture('a1 a2 a3 a4',{[SEARCH_SETTING.ENABLE_REGEX]:true});
	try{
		doc.search('a(\\d)',null,F.ACTION_NONE);await settle();
		buffer.placeCursor(buffer.getStartIter());
		doc.search('a(\\d)','<\\1>',F.ITER_SEL_START|F.DIR_FORWARD|F.ACTION_REPLACE);
		await settle();
		assert.equal(buffer.getText(),'<1> a2 a3 a4');
		assert.deepEqual(buffer.getSelectionBounds().map(i=>i.getOffset()),[4,6]);
		// replace all without references still parses escapes (MousepadReservedName)
		doc.search('a\\d','\\t',F.ITER_SEL_START|F.DIR_FORWARD|F.ACTION_REPLACE|F.ENTIRE_AREA);
		await settle();
		assert.equal(buffer.getText(),'<1> \t \t \t');
		settings.update({[SEARCH_SETTING.ENABLE_REGEX]:false});
		buffer.setText('x x x x');
		buffer.selectRange(buffer.getIterAtOffset(2),buffer.getIterAtOffset(5));
		doc.search('x','y',F.ITER_SEL_START|F.DIR_FORWARD|F.ACTION_REPLACE|F.ENTIRE_AREA|F.AREA_SELECTION);
		await settle();
		assert.equal(buffer.getText(),'x y y x');
	}finally{close();}
});
test('search settings: widgets bind both ways, regex only while a search widget is visible',async()=>{
	const {settings,doc,writes,close}=documentFixture('x',{[SEARCH_SETTING.MATCH_CASE]:true,[SEARCH_SETTING.ENABLE_REGEX]:true});
	try{
		const ss=doc.searchContext.getSettings();
		assert.equal(ss.getCaseSensitive(),true);
		assert.equal(ss.getRegexEnabled(),true);
		doc.searchWidgetVisible(false);
		assert.equal(ss.getRegexEnabled(),false);
		assert.equal(doc.searchContext.getHighlight(),false);
		settings.set(SEARCH_SETTING.MATCH_WHOLE_WORD,true);
		assert.equal(ss.getAtWordBoundaries(),true);
		assert.deepEqual(writes,[[SEARCH_SETTING.MATCH_WHOLE_WORD,true]]);
		settings.update({[SEARCH_SETTING.HIGHLIGHT_ALL]:true});
		doc.searchWidgetVisible(true);
		assert.equal(ss.getRegexEnabled(),true);
		// regex and highlight: highlight is off while scanning, on when a scan completes
		assert.equal(doc.searchContext.getHighlight(),true);
		doc.buffer.insert(doc.buffer.getEndIter(),'y');
		assert.equal(doc.searchContext.getHighlight(),false);
	}finally{close();}
});
test('process side: history insert and size changes write the settings',()=>{
	const store={'state.search.history-size':2,'state.search.search-history':['a'],'state.search.replace-history':[]};
	const listeners={};
	const access={
		getBoolean:k=>!!store[k],getUint:k=>store[k]??0,getStrv:k=>store[k]??[],
		setBoolean:(k,v)=>{store[k]=v;listeners[k]?.();return true;},setUint:(k,v)=>{store[k]=v;listeners[k]?.();return true;},
		setStrv:(k,v)=>{store[k]=[...v];listeners[k]?.();return true;},reset:k=>{store[k]=[];},
		connect:(k,f)=>{const prev=listeners[k];listeners[k]=()=>{prev?.();f();};return ()=>{};},
	};
	let broadcasts=0;
	const host=new MousepadSearchSettingsHost(access,()=>broadcasts++);
	host.insert({kind:'search',text:'b'});
	host.insert({kind:'search',text:'c'});
	assert.deepEqual(store['state.search.search-history'],['c','b']);
	host.set('state.search.history-size',1);
	assert.deepEqual(store['state.search.search-history'],['c']);
	host.set('state.search.history-size',0);
	assert.deepEqual(store['state.search.search-history'],[]);
	host.set('state.search.match-case','yes');
	assert.equal(store['state.search.match-case'],undefined);
	assert.ok(broadcasts>0);
	assert.equal(host.snapshot()['state.search.history-size'],0);
});
