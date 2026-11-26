const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const ts=require('typescript');
registerHooks({resolve(specifier,context,next){
	try{return next(specifier,context)}catch(error){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw error}
},load(url,context,next){
	if(url.endsWith('/vgtk/widgets/treeStore.ts')){
		const source=ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
		return {format:'commonjs',source,shortCircuit:true};
	}
	return next(url,context);
}});
const {GtkListStore}=require('../../../vgtk/widgets/treeStore.ts');
const {syncFileRows}=require('../thunar-list-store.ts');
test('flat view changes keep stable row iterators, reorder signals and selection',()=>{
	const store=new GtkListStore(),selected=new Set();
	const view={
		getSelectedPaths:()=>[...selected].filter(iter=>store.has(iter)).map(iter=>store.getPath(iter)),
		selectPath:path=>selected.add(store.getIter(path)),
		unselectPath:path=>selected.delete(store.getIter(path)),
	};
	const calls=[];store.connect('rows-reordered',(_model,path,iter,order)=>calls.push(order));
	const sync=(rows,selection)=>syncFileRows(store,view,rows.map(([uri,label])=>({uri,label})),selection,1,row=>[row.label,row.uri]);
	sync([['a','Alpha'],['b','Beta'],['c','Charlie']],['b','c']);
	const [a,b,c]=store.getRows();
	sync([['c','Changed'],['b','Beta'],['d','Delta']],['b','d']);
	assert.equal(store.has(a),false);assert.equal(store.getRows()[0],c);assert.equal(store.getRows()[1],b);
	assert.equal(store.get(c,0),'Changed');assert.deepEqual(calls,[[1,0,2]]);
	assert.deepEqual(view.getSelectedPaths(),[[1],[2]]);
	sync([['c','Changed'],['b','Beta'],['d','Delta']],[]);
	assert.deepEqual(view.getSelectedPaths(),[]);assert.equal(calls.length,1);
	assert.equal(store.getRows()[0],c);store.dispose();
});

test('viewport requests wait for mapping and resolve reordered URI paths once',()=>{
	const {ThunarViewportSync}=require('../thunar-list-store.ts');
	const store=new GtkListStore();store.append(['Alpha','a']);store.append(['Beta','b']);
	let mapped=false,next=0;
	const frames=new Map(),actions=[],reports=[];
	const scheduler={request(fn){frames.set(++next,fn);return next},cancel(id){frames.delete(id)}};
	const flush=()=>{const pending=[...frames.values()];frames.clear();for(const fn of pending)fn()};
	const viewport=new ThunarViewportSync(store,1,{
		mapped:()=>mapped,
		getVisibleRange:()=>({start:[0],end:[1]}),
		setCursor(path,selection){actions.push(['cursor',path,selection]);return true},
		scrollToPath(path,request){actions.push(['scroll',path,request.serial]);return true},
	},(type,payload)=>reports.push([type,payload]),scheduler);
	const state={directory:'file:///home/user',viewType:'ThunarDetailsView',loading:false,selected:['b'],
		cursorRequest:{serial:1,uri:'b'},scrollRequest:{serial:2,uri:'a',useAlign:true,rowAlign:0,colAlign:0}};
	viewport.update(state);flush();assert.deepEqual(actions,[]);
	store.reorder([1,0]);mapped=true;viewport.queue();flush();
	assert.deepEqual(actions,[['cursor',[0],['b']],['scroll',[1],2]]);
	assert.deepEqual(reports,[['visible-range',{directory:state.directory,firstUri:'b',viewType:state.viewType}]]);
	viewport.update(state);flush();assert.equal(actions.length,2);assert.equal(reports.length,1);
	viewport.queue();viewport.dispose();assert.equal(frames.size,0);store.dispose();
});
