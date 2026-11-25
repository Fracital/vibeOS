const assert=require('node:assert/strict');
const {test}=require('node:test');
const {XfconfClient}=require('../../../../.parity/settings-tests/vgtk/platform/xfconfChannel.js');
const {PropertyTree,SettingsEditorBox,typeName}=require('../../../../.parity/settings-tests/xfce/settings/editor/xfce-settings-editor-box.js');
const {propertyValue,propertyValidationError}=require('../../../../.parity/settings-tests/xfce/settings/editor/xfce-settings-prop-dialog.js');
test('editor preserves unsigned and 64-bit types, rejects invalid names and overflow',()=>{
	assert.deepEqual(propertyValue('t','18446744073709551615'),{signature:'t',value:18446744073709551615n});
	assert.deepEqual(propertyValue('x','-9223372036854775808'),{signature:'x',value:-9223372036854775808n});
	assert.deepEqual(propertyValue('u','4294967295'),{signature:'u',value:4294967295});
	assert.deepEqual(propertyValue('d','1.0'),{signature:'d',value:1});
	assert.throws(()=>propertyValue('t','18446744073709551616'),RangeError);
	assert.throws(()=>propertyValue('i','2147483648'),RangeError);
	assert.throws(()=>propertyValue('d','nan'));
	assert.equal(propertyValidationError('/commands/custom/<Alt>F2'),undefined);
	assert.ok(propertyValidationError('/a//b'));assert.ok(propertyValidationError('/a/'));assert.ok(propertyValidationError('/a b'));
});
test('hierarchical tree clears value-bearing parent without removing descendants, prunes empty ancestors and filters descendants',()=>{
	const tree=new PropertyTree();
	tree.load('/a/b',{signature:'u',value:3},false);
	tree.load('/a',{signature:'s',value:'Parent'},true);
	tree.load('/a/b/c',{signature:'s',value:'Straße'},false);
	assert.equal(typeName(tree.get('/a/b').value),'Integer');
	assert.equal(tree.filter('STRASSE')[0].children[0].children[0].path,'/a/b/c');
	tree.remove('/a');assert.equal(tree.get('/a').value,undefined);assert.ok(tree.get('/a/b'));
	tree.remove('/a/b/c');assert.ok(tree.get('/a/b'));tree.remove('/a/b');assert.equal(tree.roots.length,0);
});
test('editor loads daemon channels, exact variants and locks, respects reset confirmations and external removal',async()=>{
	const data=new Map([['test:/parent',{signature:'u',value:1}],['test:/parent/child',{signature:'av',value:[{signature:'d',value:1},{signature:'t',value:18446744073709551615n}]}],['test:/locked',{signature:'b',value:true}]]);
	const calls=[],events=[];let notify;
	const transport={
		async listChannels(){return ['test','other'];},
		async isPropertyLocked(c,p){return p==='/locked';},
		async get(c,p){return data.get(c+':'+p);},
		async getAll(c,p){return Object.fromEntries([...data].filter(([k])=>k.startsWith(c+':')).map(([k,v])=>[k.slice(c.length+1),v]));},
		async set(c,p,v){calls.push(['set',p,v]);data.set(c+':'+p,v);notify(c,p,v);},
		async reset(c,p,r){calls.push(['reset',p,r]);data.delete(c+':'+p);notify(c,p,undefined);},
		subscribe(fn){notify=fn;return()=>{};}
	};
	const xfconf=new XfconfClient(transport),model=new SettingsEditorBox({xfconf},(type,payload)=>events.push([type,payload]));
	await model.loadChannels();await model.selectChannel('test');
	const snapshot=events.filter(([t])=>t==='properties').at(-1)[1];
	assert.equal(snapshot.rows.find(r=>r.path==='/locked').locked,true);
	assert.deepEqual(snapshot.rows.find(r=>r.path==='/parent').children[0].value,data.get('test:/parent/child').value);
	await assert.rejects(model.setProperty('/locked',{signature:'b',value:false}),/locked/);
	await model.setProperty('/parent',{signature:'u',value:42});
	await model.resetProperty('/parent',false);
	assert.deepEqual(calls,[['set','/parent',{signature:'u',value:42}]]);
	await model.resetProperty('/parent',true);
	await new Promise(resolve=>setImmediate(resolve));
	const after=events.filter(([t])=>t==='properties').at(-1)[1];
	assert.equal(after.rows.find(r=>r.path==='/parent').type,'Empty');
	assert.ok(after.rows.find(r=>r.path==='/parent').children.length);
	model.startMonitor(7,'test');
	await model.selectChannel('other');
	notify('test','/monitored',{signature:'s',value:'changed'});
	assert.ok(events.some(([t,p])=>t==='monitor-line'&&p.id===7&&p.text.includes('/monitored')));
	model.stopMonitor(7);
	const count=events.filter(([t])=>t==='monitor-line').length;
	notify('test','/monitored',{signature:'s',value:'again'});
	assert.equal(events.filter(([t])=>t==='monitor-line').length,count);
	model.dispose();
});
