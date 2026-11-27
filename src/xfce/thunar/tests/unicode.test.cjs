const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {normalizeUnicode,casefoldUnicode,stripCombiningCharacters}=require('../thunar-unicode.ts');
const {utf8NormalizeForSearch,patternMatch}=require('../thunar-gobject-extensions.ts');
test('GLib search normalization preserves zero-class marks and folds complete Unicode mappings',()=>{
	assert.equal(utf8NormalizeForSearch('Straße Ａ résumé',true,true),'strasse a resume');
	assert.equal(utf8NormalizeForSearch('É',false,true),'é');
	assert.equal(utf8NormalizeForSearch('İ',true,true),'i');
	assert.equal(utf8NormalizeForSearch('İ',false,true),'i\u0307');
	assert.equal(utf8NormalizeForSearch('क\u093e\ufe0f',true,false),'क\u093e\ufe0f');
	assert.equal(utf8NormalizeForSearch('\ud800',true,true),null);
	assert.equal(casefoldUnicode('ᎠꭰΣςﬃ'), 'ᎠᎠσσffi');
	assert.equal(normalizeUnicode('각','NFC'),'각');
	assert.equal(normalizeUnicode('각','NFD'),'각');
	assert.equal(stripCombiningCharacters('x\u0301\u034f'),'x\u034f');
	assert.equal(normalizeUnicode('\u1e0a\u0323','NFC'),'\u1e0c\u0307');
});
test('GLib wildcard matching is Unicode-scalar and only recognizes star/question mark',()=>{
	for(const [pattern,text,expected] of [['a?b','a😀b',true],['a?b','a😀😀b',false],['*','',true],['*','*a',true],['*a','*a',true],['[ab]','a',false],['[ab]','[ab]',true],['a*b*c','axybzzc',true],['a*b*c','axybzz',false],['?','\n',true],['abc','xabc',false]])assert.equal(patternMatch(pattern,text),expected,pattern+' '+text);
});
const root=process.env.THU_UNICODE_UPSTREAM;
test('pinned GLib Unicode 16 full conformance fixtures',{skip:!root},()=>{
	const decode=s=>String.fromCodePoint(...s.trim().split(/\s+/).filter(Boolean).map(x=>parseInt(x,16)));
	let count=0;
	for(const line of fs.readFileSync(root+'/glib/tests/NormalizationTest.txt','utf8').split('\n')){
		const data=line.split('#')[0].trim();if(!data||data.startsWith('@'))continue;
		const columns=data.split(';').slice(0,5).map(decode);
		const [a,b,c,d,e]=columns;
		for(const source of [a,b,c]){assert.equal(normalizeUnicode(source,'NFC'),b,line);assert.equal(normalizeUnicode(source,'NFD'),c,line)}
		for(const source of [d,e]){assert.equal(normalizeUnicode(source,'NFC'),d,line);assert.equal(normalizeUnicode(source,'NFD'),e,line)}
		for(const source of columns){assert.equal(normalizeUnicode(source,'NFKC'),d,line);assert.equal(normalizeUnicode(source,'NFKD'),e,line)}
		count++;
	}
	assert.ok(count>19000);
	let folds=0;
	for(const line of fs.readFileSync(root+'/glib/tests/casefold.txt','utf8').split('\n')){
		if(!line||line.startsWith('#'))continue;
		const [input,expected]=line.split('\t');assert.equal(casefoldUnicode(input),expected,line);folds++;
	}
	assert.ok(folds>1500);
	console.log('Unicode normalization vectors:',count,'casefold vectors:',folds);
});
