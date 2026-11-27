const {test}=require('node:test');
const assert=require('node:assert/strict');
const u=require('../thunar-util.ts');
test('localized search prefix and exact prefix detection',()=>{
	assert.equal(u.getSearchPrefix(),'Search: ');
	assert.equal(u.isSearchQuery('Search: txt'),true);
	assert.equal(u.isSearchQuery('Search:txt'),false);
	assert.equal(u.isSearchQuery('search: txt'),false);
	assert.equal(u.isSearchQuery('Rechercher: fichier','Rechercher:'),true);
});
test('GLib UCP whitespace splitting preserves empty boundary terms, not BOM',()=>{
	assert.deepEqual(u.splitSearchQuery(' a\t\n\u0085b\u2003c '),['','a','b','c','']);
	assert.deepEqual(u.splitSearchQuery('a\ufeffb'),['a\ufeffb']);
	assert.equal(u.searchTermsMatch(['','猫','abc'],'abc猫'),true);
	assert.equal(u.searchTermsMatch(['abc','no'],'abc猫'),false);
	assert.equal(u.searchTermsMatch([],''),true);
});
test('list joining skips null/empty only, accel ID is final component',()=>{
	assert.equal(u.strjoinList([null,'','a',' ','b',undefined],'|'),'a| |b');
	assert.equal(u.strjoinList(['a','b'],null),'ab');
	assert.equal(u.accelPathToId('<Actions>/ThunarWindow/reload'),'reload');
	assert.equal(u.accelPathToId('abc/'),'');
	assert.equal(u.accelPathToId(null),null);
	assert.equal(u.accelPathToId('abc'),null);
});
