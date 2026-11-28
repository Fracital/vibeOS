// GtkTreeView interactive search, row tooltips, expand_row and cursor API
// (gtktreeview.c 3.24) on the shared vgtk tree, under the treeViewDom shim.
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {installDom}=require('./treeViewDom.cjs');
const document=installDom();
const {GtkTreeView,GtkTreeViewColumn,treeSearchEqual,TREE_SEARCH_DIALOG_TIMEOUT}=require('../../../.parity/vgtk-tests/widgets/treeView.js');
const {GtkTreeStore,GtkListStore}=require('../../../.parity/vgtk-tests/widgets/treeStore.js');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
// beta > (alpine > (alps)), alpha, gamma > (almond)
function fixture(properties={}){
	const store=new GtkTreeStore(['string']);
	const beta=store.append(['beta']),alpine=store.append(['alpine'],beta);store.append(['alps'],alpine);
	const alpha=store.append(['alpha']),gamma=store.append(['gamma']);store.append(['almond'],gamma);
	const tree=new GtkTreeView({visible:true,model:store,'search-column':0,...properties});
	tree.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
	document.body.append(tree.element);
	return {store,tree,beta,alpine,alpha,gamma};
}
// 300x400 widget, 20px header, 20px rows in display order.
function layout(tree){
	tree.element.setRect(0,0,300,400);
	const table=tree.element.children[0];
	table.tHead.setRect(0,0,300,20);
	table.tBodies[0].rows.forEach((row,i)=>row.setRect(0,20+i*20,300,20));
}
const surface=()=>document.querySelector('.vgtk-tree-search');
const searchInput=()=>surface().querySelector('input');
function key(target,init){
	const event=new KeyboardEvent('keydown',{bubbles:true,...init});
	target.dispatchEvent(event);
	return event;
}
function typeInto(text){
	const input=searchInput();
	input.value+=text;
	input.dispatchEvent(new Event('input',{bubbles:true}));
}
const names=(store,tree)=>tree.getSelectedPaths().map(path=>store.get(store.getIter(path),0));
const cursorName=(store,tree)=>{const cursor=tree.getCursor();return cursor&&store.get(store.getIter(cursor.path),0);};
const cleanup=tree=>{tree.destroy();for(const node of document.body.children)node.remove();document.activeElement=document.body;};

test('default equal func is a casefolded, normalized prefix test where TRUE means no match',()=>{
	const store=new GtkTreeStore(['string','int','object']);
	// Sharp s casefolds to ss; the fi ligature decomposes under NFKD.
	const row=store.append(['Stra\u00dfe',42,{}]),ligature=store.append(['\ufb01le']),empty=store.append([]);
	assert.equal(treeSearchEqual(store,0,'STRAS',row),false);
	assert.equal(treeSearchEqual(store,0,'stra',row),false);
	assert.equal(treeSearchEqual(store,0,'rasse',row),true);
	assert.equal(treeSearchEqual(store,1,'4',row),false);
	assert.equal(treeSearchEqual(store,2,'',row),true);
	assert.equal(treeSearchEqual(store,0,'fi',ligature),false);
	assert.equal(treeSearchEqual(store,0,'a',empty),true);
});

test('typing selects the first match in display order, descending into expanded rows only',async()=>{
	const {store,tree,beta}=fixture();
	await tick();
	tree.element.focus();
	const changed=[];tree.connect('cursor-changed',()=>changed.push(cursorName(store,tree)));
	let event=key(tree.element,{key:'a'});
	assert.equal(event.defaultPrevented,true);
	assert.equal(surface().hidden,false);
	assert.equal(document.activeElement,searchInput());
	assert.equal(searchInput().value,'a');
	assert.deepEqual(names(store,tree),['alpha']);
	assert.deepEqual(changed,['alpha']);
	key(searchInput(),{key:'Escape'});
	assert.equal(tree.expandRow(store.getPath(beta)),true);
	await tick();
	key(tree.element,{key:'A',shiftKey:true});
	assert.deepEqual(names(store,tree),['alpine']);
	assert.deepEqual(tree.getCursor().path,[0,0]);
	typeInto('lps');
	assert.deepEqual(names(store,tree),[],'alps is under the collapsed alpine');
	cleanup(tree);
});

test('a custom equal func replaces the default and TRUE rejects the row',async()=>{
	const {store,tree}=fixture();
	await tick();
	const calls=[];
	// xfce4-taskmanager search_func: substring of the command, TRUE when absent.
	tree.setSearchEqualFunc((model,column,keyText,iter)=>{calls.push(column);return !String(model.get(iter,column)).includes(keyText);});
	tree.element.focus();
	key(tree.element,{key:'m'});
	assert.deepEqual(names(store,tree),['gamma']);
	assert.ok(calls.length&&calls.every(column=>column===0));
	key(searchInput(),{key:'Escape'});
	tree.setSearchEqualFunc();
	key(tree.element,{key:'m'});
	assert.deepEqual(names(store,tree),[]);
	cleanup(tree);
});

test('Up/Down and Ctrl+G/Ctrl+Shift+G move between matches without wrapping',async()=>{
	const {store,tree,beta,gamma}=fixture();
	tree.expandRow(store.getPath(beta));tree.expandRow(store.getPath(gamma));
	await tick();
	tree.element.focus();
	key(tree.element,{key:'a'});
	assert.deepEqual(names(store,tree),['alpine']);
	let event=key(searchInput(),{key:'ArrowDown'});
	assert.equal(event.defaultPrevented,true);
	assert.deepEqual(names(store,tree),['alpha']);
	key(searchInput(),{key:'g',ctrlKey:true});
	assert.deepEqual(names(store,tree),['almond']);
	key(searchInput(),{key:'ArrowDown'});
	assert.deepEqual(names(store,tree),['almond'],'last match stays selected');
	key(searchInput(),{key:'G',ctrlKey:true,shiftKey:true});
	assert.deepEqual(names(store,tree),['alpha']);
	key(searchInput(),{key:'ArrowUp'});
	key(searchInput(),{key:'ArrowUp'});
	assert.deepEqual(names(store,tree),['alpine'],'first match stays selected');
	assert.equal(surface().hidden,false);
	cleanup(tree);
});

test('Escape and focus-out close the popup and keep the found row; Enter activates it',async()=>{
	const {store,tree}=fixture();
	await tick();
	const activated=[];tree.connect('row-activated',(_tree,path)=>activated.push(path));
	tree.element.focus();
	key(tree.element,{key:'g'});
	key(searchInput(),{key:'Escape'});
	assert.equal(surface().hidden,true);
	assert.equal(document.activeElement,tree.element);
	assert.equal(searchInput().value,'');
	assert.deepEqual(names(store,tree),['gamma']);
	key(tree.element,{key:'b'});
	document.body.focus();
	assert.equal(surface().hidden,true);
	assert.deepEqual(names(store,tree),['beta']);
	tree.element.focus();
	key(tree.element,{key:'a'});
	key(searchInput(),{key:'Enter'});
	assert.equal(surface().hidden,true);
	assert.deepEqual(activated,[[1]]);
	key(tree.element,{key:'z'});
	key(searchInput(),{key:'Enter'});
	assert.equal(activated.length,1,'a search without a match leaves nothing selected to activate');
	cleanup(tree);
});

test('the popup closes after GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT, renewed by typing and moving',async()=>{
	const {tree}=fixture();
	await tick();
	mock.timers.enable({apis:['setTimeout']});
	try{
		tree.element.focus();
		key(tree.element,{key:'a'});
		mock.timers.tick(TREE_SEARCH_DIALOG_TIMEOUT-1);
		typeInto('l');
		mock.timers.tick(TREE_SEARCH_DIALOG_TIMEOUT-1);
		key(searchInput(),{key:'ArrowDown'});
		mock.timers.tick(TREE_SEARCH_DIALOG_TIMEOUT-1);
		assert.equal(surface().hidden,false);
		mock.timers.tick(1);
		assert.equal(surface().hidden,true);
		assert.equal(document.activeElement,tree.element);
	}finally{mock.timers.reset();}
	cleanup(tree);
});

test('keys consumed by the application or by tree handlers never start a search',async()=>{
	const {tree}=fixture();
	await tick();
	const content=document.createElement('div');document.body.append(content);content.append(tree.element);
	// xtm_process_window_key_pressed: Ctrl+F focuses the filter entry.
	const consume=event=>{if(event.ctrlKey&&event.key==='f'||event.key==='q')event.preventDefault();if(event.key==='x')event.stopPropagation();};
	content.addEventListener('keydown',consume);
	tree.element.focus();
	assert.equal(key(tree.element,{key:'f',ctrlKey:true}).defaultPrevented,true);
	key(tree.element,{key:'q'});
	key(tree.element,{key:'x'});
	assert.equal(surface(),null);
	const id=tree.connect('key-press-event',(_tree,event)=>event.key==='y');
	key(tree.element,{key:'y'});
	assert.equal(surface(),null);
	tree.disconnect(id);
	content.removeEventListener('keydown',consume);
	key(tree.element,{key:' '});
	key(tree.element,{key:'a',altKey:true});
	assert.equal(surface(),null);
	key(tree.element,{key:'f',ctrlKey:true});
	assert.equal(surface().hidden,false);
	assert.equal(searchInput().value,'','the binding starts with an empty entry');
	cleanup(tree);
});

test('search-column -1 disables search; enable-search false keeps only the Ctrl+F binding',async()=>{
	let {tree}=fixture({'search-column':-1});
	await tick();
	tree.element.focus();
	key(tree.element,{key:'a'});key(tree.element,{key:'f',ctrlKey:true});
	assert.equal(surface(),null);
	cleanup(tree);
	({tree}=fixture({'enable-search':false}));
	await tick();
	tree.element.focus();
	key(tree.element,{key:'a'});
	assert.equal(surface(),null);
	key(tree.element,{key:'f',ctrlKey:true});
	assert.equal(surface().hidden,false);
	cleanup(tree);
});

test('getTooltipContext finds the row under a point, none outside rows, cursor row for keyboard tips',async()=>{
	const {store,tree,alpha}=fixture();
	await tick();layout(tree);
	const context=tree.getTooltipContext(10,45,false);
	assert.equal(context.model,store);
	assert.deepEqual(context.path,[1]);
	assert.equal(context.iter,alpha);
	assert.equal(tree.getTooltipContext(10,10,false),undefined,'column header');
	assert.equal(tree.getTooltipContext(10,200,false),undefined,'below the last row');
	assert.equal(tree.getTooltipContext(0,0,true),undefined,'no cursor');
	tree.setCursor([2]);
	assert.deepEqual(tree.getTooltipContext(0,0,true).path,[2]);
	cleanup(tree);
});

test('query-tooltip shows per-row text, setTooltipRow limits the area, FALSE hides it',async()=>{
	const {store,tree}=fixture();
	await tick();layout(tree);
	const queries=[];
	tree.connect('query-tooltip',(_tree,x,y,keyboard,tooltip)=>{
		queries.push([x,y,keyboard]);
		const context=tree.getTooltipContext(x,y,keyboard);
		if(!context||store.get(context.iter,0)==='gamma')return false;
		tooltip.setText('cmd '+store.get(context.iter,0));
		tree.setTooltipRow(tooltip,context.path);
		return true;
	});
	const rows=tree.element.children[0].tBodies[0].rows;
	const move=(x,y)=>tree.element.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:x,clientY:y}));
	move(10,25);
	assert.equal(queries.length,0,'has-tooltip is off');
	tree.setProperty('has-tooltip',true);
	move(10,25);
	assert.deepEqual(queries,[[10,25,false]]);
	assert.equal(rows[0].title,'cmd beta');
	move(50,30);
	assert.equal(queries.length,1,'motion inside the tooltip row does not query again');
	move(50,45);
	assert.equal(rows[0].hasAttribute('title'),false);
	assert.equal(rows[1].title,'cmd alpha');
	move(50,65);
	assert.equal(queries.length,3);
	assert.equal(rows[1].hasAttribute('title'),false);
	assert.equal(rows[2].hasAttribute('title'),false);
	move(50,45);
	tree.element.dispatchEvent(new PointerEvent('pointerleave',{clientX:400,clientY:400}));
	assert.equal(rows[1].hasAttribute('title'),false);
	cleanup(tree);
});

test('expandRow expands only that row; collapsed rows stay collapsed',async()=>{
	const {store,tree,beta,alpine,gamma}=fixture();
	const expanded=[];tree.connect('row-expanded',(_tree,iter)=>expanded.push(store.get(iter,0)));
	assert.equal(tree.expandRow([0]),true);
	assert.equal(tree.expandRow([0]),false,'already expanded');
	assert.equal(tree.rowExpanded([0]),true);
	assert.equal(tree.rowExpanded([0,0]),false);
	assert.equal(tree.rowExpanded([2]),false,'sibling stays collapsed');
	assert.equal(tree.expandRow([1]),false,'no children');
	assert.equal(tree.collapseRow([0]),true);
	assert.equal(tree.expandRow([0,0]),false,'hidden by its collapsed parent');
	// Upstream expand_row on row-has-child-toggled: a new child elsewhere
	// does not reopen the collapsed beta.
	store.connect('row-has-child-toggled',(_store,path)=>tree.expandRow(path,false));
	const alpha=store.getIter([1]);store.append(['alpha-child'],alpha);
	assert.equal(tree.rowExpanded([1]),true);
	assert.equal(tree.rowExpanded([0]),false);
	assert.equal(tree.rowExpanded([2]),false);
	const veto=tree.connect('test-expand-row',()=>true);
	assert.equal(tree.expandRow([2]),false);
	tree.disconnect(veto);
	assert.equal(tree.expandRow(store.getPath(beta),true),true);
	assert.equal(tree.rowExpanded(store.getPath(alpine)),true,'openAll opens descendants');
	assert.deepEqual(expanded,['beta','alpha','beta','alpine']);
	await tick();
	assert.equal(tree.element.children[0].tBodies[0].rows.length,6);
	assert.equal(tree.rowExpanded(store.getPath(gamma)),false);
	cleanup(tree);
});

test('a user-collapsed row stays collapsed and drops descendant expansion, cursor and selection',async()=>{
	const {store,tree,beta,alpine}=fixture();
	tree.expandRow([0],true);
	await tick();
	tree.setCursor(store.getPath(alpine));
	const signals=[];for(const name of ['cursor-changed','selection-changed','row-collapsed'])tree.connect(name,()=>signals.push(name));
	const expander=tree.element.children[0].tBodies[0].rows[0].querySelector('.g-expander');
	expander.dispatchEvent(new MouseEvent('click',{bubbles:true}));
	assert.equal(tree.rowExpanded([0]),false);
	assert.deepEqual(tree.getCursor().path,[0]);
	assert.deepEqual(names(store,tree),['beta']);
	assert.deepEqual(signals,['cursor-changed','selection-changed','row-collapsed']);
	store.append(['gamma-child-2'],store.getIter([2]));
	tree.expandRow([2]);
	assert.equal(tree.rowExpanded([0]),false);
	tree.expandRow(store.getPath(beta));
	assert.equal(tree.rowExpanded(store.getPath(alpine)),false,'collapse freed the child rbtree');
	cleanup(tree);
});

test('GtkTreeStore emits row-has-child-toggled when a row gains its first or loses its last child',()=>{
	const store=new GtkTreeStore(['string']),toggled=[];
	store.connect('row-has-child-toggled',(_store,path,iter)=>toggled.push([path,store.getRows(iter).length]));
	const parent=store.append(['p']);
	const first=store.append(['a'],parent);store.append(['b'],parent);
	assert.deepEqual(toggled,[[[0],1]]);
	store.remove(first);
	assert.equal(toggled.length,1);
	store.remove(store.getRows(parent)[0]);
	assert.deepEqual(toggled,[[[0],1],[[0],0]]);
	const child=store.append(['c'],parent);store.append(['d'],child);
	store.remove(parent);
	assert.equal(toggled.length,4,'removing a subtree does not toggle its own rows');
	const list=new GtkListStore(['string']);let listToggled=0;list.connect('row-has-child-toggled',()=>listToggled++);
	list.append(['x']);list.clear();
	assert.equal(listToggled,0);
});

test('a row that loses its last child forgets its expansion, as GTK frees the child rbtree',async()=>{
	const {store,tree,gamma}=fixture();
	tree.expandRow(store.getPath(gamma));
	store.remove(store.getRows(gamma)[0]);
	store.append(['new'],gamma);
	assert.equal(tree.rowExpanded(store.getPath(gamma)),false);
	cleanup(tree);
});

test('getCursor and cursor-changed follow setCursor, clicks and keyboard navigation',async()=>{
	const {store,tree}=fixture();
	await tick();
	assert.equal(tree.getCursor(),undefined);
	const changed=[];tree.connect('cursor-changed',()=>changed.push(tree.getCursor()?.path));
	const column=tree.getColumns()[0];
	tree.setCursor([1],column);
	assert.deepEqual(tree.getCursor(),{path:[1],column});
	const cell=tree.element.children[0].tBodies[0].rows[2].cells[0];
	cell.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
	assert.deepEqual(tree.getCursor().path,[2]);
	tree.element.focus();
	key(tree.element,{key:'ArrowUp'});
	assert.deepEqual(tree.getCursor().path,[1]);
	assert.deepEqual(changed,[[1],[2],[1]]);
	store.remove(store.getIter([1]));
	assert.equal(tree.getCursor(),undefined);
	cleanup(tree);
});
