// GtkTreeView reorderable row drag and drop, tooltip-column and the cell
// "sensitive" attribute (gtktreeview.c, gtkliststore.c, gtktreestore.c
// 3.24), plus GtkIconView get_cursor/get_path_at_pos/get_item_at_pos, on
// the shared vgtk widgets under the treeViewDom shim.
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {installDom}=require('./treeViewDom.cjs');
const document=installDom();
// pangoMarkup parses with DOMParser, which the shim lacks: a minimal XML
// reader for elements, text and the five predefined entities.
Object.assign(globalThis.Node,{ELEMENT_NODE:1,TEXT_NODE:3});
globalThis.DOMParser=class{
	parseFromString(source){
		const decode=text=>text.replace(/&(lt|gt|amp|quot|apos);/g,(_,name)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:'\''})[name]);
		const element=name=>({nodeType:1,localName:name,childNodes:[],attributes:{},getAttribute(key){return this.attributes[key]??null;},hasAttribute(key){return key in this.attributes;}});
		const stack=[element('#document')];
		for(const [,close,name,text] of source.matchAll(/<(\/?)([a-zA-Z]+)[^>]*>|([^<]+)/g)){
			if(text!==undefined)stack.at(-1).childNodes.push({nodeType:3,textContent:decode(text)});
			else if(close)stack.pop();
			else{const node=element(name);stack.at(-1).childNodes.push(node);stack.push(node);}
		}
		return {documentElement:stack[0].childNodes[0],querySelector:()=>null};
	}
};
const {GtkTreeView,GtkTreeViewColumn,TREE_AUTO_EXPAND_TIMEOUT}=require('../../../.parity/vgtk-tests/widgets/treeView.js');
const {GtkTreeStore,GtkListStore}=require('../../../.parity/vgtk-tests/widgets/treeStore.js');
const {GtkIconView}=require('../../../.parity/vgtk-tests/widgets/iconView.js');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const rowsOf=tree=>tree.element.children[0].tBodies[0].rows;
// 300x400 widget at the origin, 20px header, 20px rows in display order.
function layout(tree){
	tree.element.setRect(0,0,300,400);
	const table=tree.element.children[0];
	table.setRect(0,0,300,20+rowsOf(tree).length*20);
	table.tHead.setRect(0,0,300,20);
	rowsOf(tree).forEach((row,i)=>row.setRect(0,20+i*20,300,20));
}
function transfer(){
	return {effectAllowed:'',dropEffect:'',data:new Map(),setData(type,value){this.data.set(type,value);},getData(type){return this.data.get(type)??'';}};
}
function drag(target,type,clientY,dataTransfer){
	const event=new MouseEvent(type,{bubbles:true,clientX:50,clientY,dataTransfer});
	target.dispatchEvent(event);
	return event;
}
function listFixture(properties={}){
	const store=new GtkListStore(['string']);
	for(const name of ['a','b','c','d'])store.append([name]);
	const tree=new GtkTreeView({visible:true,model:store,...properties});
	tree.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
	document.body.append(tree.element);
	return {store,tree};
}
const names=store=>store.getRows().map(iter=>store.get(iter,0));
const cleanup=tree=>{tree.destroy();for(const node of document.body.children)node.remove();};
function record(store){
	const log=[];
	for(const name of ['row-inserted','row-changed','row-deleted','rows-reordered'])
		store.connect(name,(_store,path,iter)=>log.push([name,path.join(':'),name==='row-deleted'?undefined:store.get(iter,0)]));
	return log;
}
// Starts a row drag on row index and returns the shared dataTransfer.
async function begin(tree,index){
	await tick();layout(tree);
	const data=transfer();
	drag(rowsOf(tree)[index],'dragstart',20+index*20+10,data);
	return data;
}

test('a list store row move is row-inserted and row-changed for the copy, then row-deleted for the source',async()=>{
	const {store,tree}=listFixture({reorderable:true});
	assert.equal(tree.getReorderable(),true);
	const data=await begin(tree,0);
	assert.equal(rowsOf(tree)[0].draggable,true);
	assert.equal(data.effectAllowed,'move');
	const log=record(store);
	// bottom fourth of c (y 60..80): AFTER c, the logical row is d
	const over=drag(tree.element,'dragover',78,data);
	assert.equal(over.defaultPrevented,true);
	assert.deepEqual(tree.getDragDestRow(),{path:[2],pos:'after'});
	const drop=drag(tree.element,'drop',78,data);
	assert.equal(drop.defaultPrevented,true);
	assert.deepEqual(names(store),['b','c','a','d']);
	assert.deepEqual(log,[['row-inserted','3',undefined],['row-changed','3','a'],['row-deleted','0',undefined]]);
	assert.deepEqual(tree.getDragDestRow().path,undefined,'drop removes the highlight');
	cleanup(tree);
});

test('the drop position follows the row quarters and the indicator is the drop(active) frame',async()=>{
	const {tree}=listFixture({reorderable:true});
	const data=await begin(tree,3);
	const indicator=tree.element.querySelector('[data-vgtk-tree-drop-indicator]');
	assert.equal(indicator.style.display,'none');
	const at=y=>{drag(tree.element,'dragover',y,data);return tree.getDragDestRow();};
	assert.deepEqual(at(41),{path:[1],pos:'before'});
	assert.equal(indicator.className,'g-treeview view drop-active before');
	assert.equal(indicator.style.top,'40px');
	assert.equal(indicator.style.height,'20px');
	assert.deepEqual(at(46),{path:[1],pos:'into-or-before'});
	assert.equal(indicator.className,'g-treeview view drop-active into');
	assert.deepEqual(at(51),{path:[1],pos:'into-or-after'});
	assert.deepEqual(at(56),{path:[1],pos:'after'});
	assert.equal(indicator.className,'g-treeview view drop-active after');
	// below the last row: AFTER the last top-level row
	assert.deepEqual(at(300),{path:[3],pos:'after'});
	// the column header is not a drop site
	const header=drag(tree.element,'dragover',10,data);
	assert.equal(header.defaultPrevented,false);
	assert.equal(tree.getDragDestRow().path,undefined);
	assert.equal(indicator.style.display,'none');
	drag(tree.element,'dragover',56,data);
	tree.element.dispatchEvent(new MouseEvent('dragleave',{bubbles:true,relatedTarget:null}));
	assert.equal(tree.getDragDestRow().path,undefined,'drag-leave unsets the highlight');
	cleanup(tree);
});

test('a list store drop INTO a row falls back to before it, and below the rows appends',async()=>{
	const {store,tree}=listFixture({reorderable:true});
	let data=await begin(tree,3);
	drag(tree.element,'dragover',51,data);
	drag(tree.element,'drop',51,data);
	assert.deepEqual(names(store),['a','d','b','c'],'into-or-after b drops before b');
	data=await begin(tree,0);
	drag(tree.element,'dragover',300,data);
	drag(tree.element,'drop',300,data);
	assert.deepEqual(names(store),['d','b','c','a'],'empty space appends');
	cleanup(tree);
});

test('a tree store row and its children are copied into a row, which expands after AUTO_EXPAND_TIMEOUT',async t=>{
	t.mock.timers.enable({apis:['setInterval']});
	const store=new GtkTreeStore(['string']);
	const a=store.append(['a']);store.append(['a1'],a);
	const b=store.append(['b']);store.append(['b1'],b);
	store.append(['c']);
	const tree=new GtkTreeView({visible:true,model:store});
	tree.setReorderable(true);
	tree.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
	document.body.append(tree.element);
	const expanded=[];tree.connect('row-expanded',(_tree,iter)=>expanded.push(store.get(iter,0)));
	const data=await begin(tree,2);
	const log=record(store);
	// into-or-before b (rows: a 20..40, b 40..60, c 60..80)
	drag(tree.element,'dragover',46,data);
	assert.deepEqual(tree.getDragDestRow(),{path:[1],pos:'into-or-before'});
	t.mock.timers.tick(TREE_AUTO_EXPAND_TIMEOUT);
	assert.deepEqual(expanded,['b']);
	await tick();layout(tree);
	// rows now: a, b, b1, c; into-or-after a (20..40)
	const source=store.getIter([2]);
	assert.equal(store.get(source,0),'c');
	drag(tree.element,'dragover',31,data);
	drag(tree.element,'drop',31,data);
	assert.deepEqual(store.getRows(a).map(iter=>store.get(iter,0)),['c','a1'],'path_down_mode prepends as the first child');
	assert.equal(store.has(source),false);
	assert.deepEqual(log.map(([name])=>name),['row-inserted','row-changed','row-deleted']);
	cleanup(tree);
});

test('a tree store refuses a drop into the dragged row itself and keeps nested rows on a copy',()=>{
	const store=new GtkTreeStore(['string']);
	const a=store.append(['a']);const a1=store.append(['a1'],a);store.append(['a2'],a1);
	store.append(['b']);
	const data=store.dragDataGet([0]);
	assert.deepEqual(data.path,[0]);
	assert.equal(store.rowDropPossible([0,0],data),false,'cannot drop into ourself');
	assert.equal(store.rowDropPossible([0],data),true);
	assert.equal(store.rowDropPossible([5,0],data),false,'the parent must exist');
	assert.equal(store.dragDataReceived([2],data),true);
	const copy=store.getIter([2]);
	assert.equal(store.get(copy,0),'a');
	assert.equal(store.get(store.getRows(store.getRows(copy)[0])[0],0),'a2');
	assert.equal(store.dragDataDelete([0]),true);
	assert.deepEqual(store.getRows().map(iter=>store.get(iter,0)),['b','a']);
	const list=new GtkListStore(['string']);list.append(['x']);
	const listData=list.dragDataGet([0]);
	assert.equal(list.rowDropPossible([0,0],listData),false);
	assert.equal(list.rowDropPossible([1],listData),true);
	assert.equal(list.rowDropPossible([2],listData),false);
	assert.equal(list.rowDropPossible([0],{model:store,path:[0]}),false,'only rows of the same model');
});

test('a model that moves rows itself and returns FALSE gets no drag-data-delete',async()=>{
	// XfceItemListModel: drag_data_received moves and reports no insert
	class MovingStore extends GtkListStore{
		dragDataReceived(dest,data){
			const source=data.path[0];let target=dest[0];
			if(target>source)target--;
			const order=this.getRows().map((_,i)=>i);order.splice(source,1);order.splice(target,0,source);
			this.reorder(order);
			return false;
		}
		dragDataDelete(){throw Error('not called');}
	}
	const store=new MovingStore(['string']);
	for(const name of ['a','b','c'])store.append([name]);
	const tree=new GtkTreeView({visible:true,model:store,reorderable:true});
	tree.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
	document.body.append(tree.element);
	const data=await begin(tree,0);
	drag(tree.element,'dragover',78,data);
	drag(tree.element,'drop',78,data);
	assert.deepEqual(names(store),['b','c','a']);
	cleanup(tree);
});

test('a view that is not reorderable is no drag source or drop site; row_draggable FALSE cancels',async()=>{
	const {store,tree}=listFixture();
	await tick();layout(tree);
	assert.equal(rowsOf(tree)[0].draggable,false);
	const data=transfer();
	drag(rowsOf(tree)[0],'dragstart',30,data);
	assert.equal(drag(tree.element,'dragover',78,data).defaultPrevented,false);
	tree.setReorderable(true);
	store.rowDraggable=path=>path[0]!==1;
	await tick();layout(tree);
	const refused=drag(rowsOf(tree)[1],'dragstart',50,transfer());
	assert.equal(refused.defaultPrevented,true);
	const ends=[];tree.connect('drag-end',()=>ends.push('end'));
	drag(rowsOf(tree)[0],'dragstart',30,transfer());
	rowsOf(tree)[0].dispatchEvent(new MouseEvent('dragend',{bubbles:true}));
	assert.deepEqual(ends,['end']);
	assert.equal(drag(tree.element,'dragover',78,transfer()).defaultPrevented,false,'the drag ended');
	cleanup(tree);
});

test('tooltip-column sets has-tooltip and shows the column as row markup; -1 removes it',async()=>{
	const store=new GtkListStore(['string','string','boolean']);
	store.append(['a','tip &amp; <b>a</b>',true]);store.append(['b','',false]);store.append(['c',null,false]);
	const tree=new GtkTreeView({visible:true,model:store,'tooltip-column':1});
	tree.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
	document.body.append(tree.element);
	assert.equal(tree.getTooltipColumn(),1);
	assert.equal(tree.getProperty('has-tooltip'),true);
	await tick();layout(tree);
	const move=y=>tree.element.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:10,clientY:y}));
	move(25);
	assert.equal(rowsOf(tree)[0].title,'tip & a');
	move(45);
	assert.equal(rowsOf(tree)[0].hasAttribute('title'),false);
	assert.equal(rowsOf(tree)[1].hasAttribute('title'),false,'an empty string is no tooltip');
	move(65);
	assert.equal(rowsOf(tree)[2].hasAttribute('title'),false,'a NULL string is no tooltip');
	tree.setTooltipColumn(2);
	move(45);
	assert.equal(rowsOf(tree)[1].title,'FALSE','g_value_transform of a boolean');
	tree.setTooltipColumn(-1);
	assert.equal(tree.getProperty('has-tooltip'),false);
	let queried=0;tree.connect('query-tooltip',()=>{queried++;return false;});
	tree.setProperty('has-tooltip',true);
	move(25);
	assert.equal(queried,1);
	assert.equal(rowsOf(tree)[0].hasAttribute('title'),false,'the tooltip-column handler is gone');
	cleanup(tree);
});

test('the sensitive attribute marks a row\'s renderers insensitive and blocks activation and editing',async()=>{
	const store=new GtkListStore(['string','boolean','boolean']);
	store.append(['on',true,true]);store.append(['off',false,true]);
	const tree=new GtkTreeView({visible:true,model:store});
	const text=new GtkTreeViewColumn({title:'Name',textColumn:0,sensitiveColumn:1,editable:true});
	const toggle=new GtkTreeViewColumn({title:'Active',toggleColumn:2,textColumn:-1,sensitiveColumn:1});
	const packed=new GtkTreeViewColumn({title:'Packed'});
	packed.packStart({kind:'text',textColumn:0,sensitiveColumn:1,activatable:true});
	tree.appendColumn(text);tree.appendColumn(toggle);tree.appendColumn(packed);
	document.body.append(tree.element);
	await tick();
	const [on,off]=rowsOf(tree);
	assert.equal(on.cells[0].querySelector('[data-vgtk-cell-insensitive]'),null);
	const label=off.cells[0].querySelector('[data-vgtk-cell-insensitive]');
	assert.equal(label.getAttribute('aria-disabled'),'true');
	assert.equal(label.style.color,'var(--vgtk-color-insensitive_fg_color, currentColor)');
	assert.equal(on.cells[1].querySelector('button').disabled,false);
	assert.equal(off.cells[1].querySelector('button').disabled,true);
	assert.equal(tree.startEditing([1],text),false);
	assert.equal(tree.startEditing([0],text),true);
	await tick();
	const activated=[];packed.connect('renderer-activated',(_c,_r,path)=>activated.push(path.join(':')));
	const cells=()=>rowsOf(tree).map(row=>row.cells[2].querySelector('[data-vgtk-renderer-slot]'));
	cells()[1].dispatchEvent(new MouseEvent('click',{bubbles:true}));
	cells()[0].dispatchEvent(new MouseEvent('click',{bubbles:true}));
	assert.deepEqual(activated,['0']);
	assert.equal(cells()[1].hasAttribute('data-vgtk-cell-insensitive'),true);
	cleanup(tree);
});

test('icon view get_cursor follows set_cursor and drops a removed row',async()=>{
	const store=new GtkListStore(['string','string']);
	store.append(['a','icon.png']);store.append(['b','icon.png']);
	const view=new GtkIconView({visible:true,model:store,'text-column':0,'pixbuf-column':1});
	document.body.append(view.element);
	await tick();
	assert.equal(view.getCursor(),undefined);
	view.setCursor([1]);
	assert.deepEqual(view.getCursor(),[1]);
	store.remove(store.getIter([1]));
	await tick();
	assert.equal(view.getCursor(),undefined,'the cursor item went with its row');
	view.destroy();for(const node of document.body.children)node.remove();
});
