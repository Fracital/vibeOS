const {test}=require('node:test');
const assert=require('node:assert/strict');
const {completionSelection}=require('../thunar-path-completion.ts');
test('GTK completion cursor cycles through the unselected sentinel',()=>{
	let current=-1;
	for(const [key,want] of [['ArrowDown',0],['ArrowDown',1],['ArrowDown',2],['ArrowDown',-1],['ArrowUp',2],['ArrowUp',1],['ArrowUp',0],['ArrowUp',-1]]){
		current=completionSelection(current,3,key);assert.equal(current,want);
	}
	assert.equal(completionSelection(-1,0,'ArrowDown'),-1);
	assert.equal(completionSelection(0,30,'PageDown'),14);
	assert.equal(completionSelection(28,30,'PageDown'),29);
	assert.equal(completionSelection(29,30,'PageDown'),-1);
	assert.equal(completionSelection(-1,30,'PageUp'),29);
	assert.equal(completionSelection(3,30,'PageUp'),0);
});
