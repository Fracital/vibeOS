const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarColumnModel,detailsNameRendererProperties}=require('../thunar-column-model.ts');
const {ThunarPreferences}=require('../thunar-preferences.ts');
const {columns}=require('../thunar-enum-types.ts');
const name='THUNAR_COLUMN_NAME', size='THUNAR_COLUMN_SIZE', deleted='THUNAR_COLUMN_DATE_DELETED';
function fixture(initial={}){
	const data=new Map(Object.entries(initial)),calls=[],handlers=new Map();
	let id=0;
	const channel={
		getCached(p){return data.get(p)},
		async getProperty(p){return data.get(p)},
		async hasProperty(p){return data.has(p)},
		async prefetch(){},
		async setProperty(p,v,s){data.set(p,v);calls.push([p,v,s]);for(const fn of handlers.values())fn(channel,p,v)},
		connect(_,fn){handlers.set(++id,fn);return id},
		disconnect(id){handlers.delete(id)}
	};
	const p=new ThunarPreferences(channel,{trash:false,metadata:false});
	return {p,calls,remote(path,value){data.set(path,value);for(const fn of handlers.values())fn(channel,path,value)}};
}
test('column visibility is immediate, idempotent, and special columns are not persisted',async()=>{
	const {p,calls}=fixture(),m=new ThunarColumnModel(p);
	assert.equal(m.getColumnWidth(columns[0]),50);
	let changes=0;m.connect('columns-changed',()=>changes++);
	await m.setColumnVisible(name,false);
	await m.setColumnVisible(size,true);
	assert.equal(changes,0);
	await m.setColumnVisible(deleted,true);
	await m.setColumnVisible(deleted,true);
	assert.equal(changes,2);assert.equal(calls.length,0);
	await m.setColumnVisible(size,false);
	assert.equal(changes,3);assert.equal(m.getColumnVisible(deleted),true);
	assert.equal(calls.length,1);assert.ok(!calls[0][1].includes(deleted));
	assert.equal(m.getColumnName(name),'Name');
	m.dispose();p.dispose();
});
test('move and reset preserve widths; shared leases release only the last model',async()=>{
	const {p,calls}=fixture(),a=ThunarColumnModel.acquire(p,assert.fail),b=ThunarColumnModel.acquire(p,assert.fail);
	assert.equal(a.model,b.model);
	await p.init();
	calls.length=0;
	const m=a.model,original=m.getColumnOrder();
	await m.move(0,3);
	const moved=[...original];moved.splice(3,0,moved.splice(0,1)[0]);
	assert.deepEqual(m.getColumnOrder(),moved);
	assert.equal(calls[0][1],moved.join(','));
	a.release();a.release();
	m.setColumnWidth(name,222);
	await m.reset();
	assert.deepEqual(m.getColumnOrder(),original);
	assert.equal(m.getColumnWidth(name),222);
	b.release();
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(calls.filter(c=>c[0].endsWith('column-widths')).length,1);
	const c=ThunarColumnModel.acquire(p,assert.fail);
	assert.notEqual(c.model,m);assert.equal(c.model.getColumnWidth(name),222);
	c.release();p.dispose();
});
test('width timer coalesces writes and remote widths do not emit columns-changed',async()=>{
	const {p,calls,remote}=fixture(),m=new ThunarColumnModel(p,assert.fail);
	await p.init();
	calls.length=0;
	let changes=0;m.connect('columns-changed',()=>changes++);
	remote('/last-details-view-column-widths',columns.map(c=>c===name?180:50).join(','));
	assert.equal(m.getColumnWidth(name),180);assert.equal(changes,0);
	m.setColumnWidth(name,210);m.setColumnWidth(name,220);m.setColumnWidth(size,83);
	assert.equal(calls.length,0);
	await new Promise(resolve=>setTimeout(resolve,1050));
	assert.deepEqual(calls,[['/last-details-view-column-widths',columns.map(c=>c===name?220:c===size?83:50).join(','),'s']]);
	m.dispose();p.dispose();
});

test('details name column keeps GTK default zero inter-renderer spacing',()=>{
	assert.deepEqual(detailsNameRendererProperties(columns.length),{iconColumn:columns.length,iconSize:24,iconXpad:1,iconYpad:1,spacing:0,ellipsize:'middle',widthChars:60});
});
