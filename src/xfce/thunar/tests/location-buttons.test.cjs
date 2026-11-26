const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarFileCache}=require('../thunar-file.ts');
const {ThunarLocationButtonsModel,allocateLocationButtons,scrollLocationButtons}=require('../thunar-location-buttons.ts');
test('location buttons retain visible descendants after navigating to an ancestor, fake root is actual home',async()=>{
	const files=new ThunarFileCache({async stat(){return {directory:true,size:0,mtime:1}}});
	try{
		const model=new ThunarLocationButtonsModel(files,'/home/user',async f=>'icon:'+f.path,'/home/user/Desk');
		const leaf=await files.getForUri('/home/user/Desk/sub');
		const rows=await model.setCurrentDirectory(leaf);
		assert.deepEqual(rows.map(r=>r.label),['sub','Desk','user','home','']);
		assert.deepEqual(rows.map(r=>r.iconUrl),['','icon:/home/user/Desk','icon:/home/user','','icon:/']);
		const desk=await files.getForUri('/home/user/Desk');
		const retained=await model.setCurrentDirectory(desk,new Set(rows.map(r=>r.uri)));
		assert.equal(retained.length,5);assert.equal(retained[1].active,true);
		const root=await files.getForUri('/');
		assert.equal((await model.setCurrentDirectory(root,new Set([desk.uri]))).length,1);
	}finally{files.dispose()}
});
test('GTK path allocation clips at fake root, scrolls to real root and keeps leaf visible',()=>{
	const widths=[60,60,60,60,60];
	let state=allocateLocationButtons(widths,200,{first:-1,last:-1,fakeRoot:2},0);
	assert.deepEqual(state,{first:2,last:0,fakeRoot:2,occupied:180,leftSensitive:true,rightSensitive:false});
	state=allocateLocationButtons(widths,200,scrollLocationButtons(state,widths.length,'left'),0);
	assert.deepEqual(state,{first:3,last:1,fakeRoot:null,occupied:180,leftSensitive:true,rightSensitive:true});
	state=allocateLocationButtons(widths,200,scrollLocationButtons(state,widths.length,'right'),0);
	assert.equal(state.last,0);assert.equal(state.first,2);
});
