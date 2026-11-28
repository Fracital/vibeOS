// gtk_tree_view_validate_row pushes the expander column padding into
// _gtk_tree_view_column_request_width for every row, children or not.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {installDom,Rect}=require('./treeViewDom.cjs');
const document=installDom();
const {GtkTreeView,GtkTreeViewColumn}=require('../../../.parity/vgtk-tests/widgets/treeView.js');
const {GtkTreeStore,GtkListStore}=require('../../../.parity/vgtk-tests/widgets/treeStore.js');

// Header buttons request 40px and each cell area's minimum is 100px;
// probe table cells report 0 so only the GTK padding formula can widen
// the column (as when the probe drops the indentation).
function requests(store,properties={},setup=()=>{}){
	const tree=new GtkTreeView({visible:true,model:store,...properties});
	tree.appendColumn(new GtkTreeViewColumn({title:'Task',textColumn:0}));
	tree.appendColumn(new GtkTreeViewColumn({title:'PID',textColumn:1}));
	setup(tree);
	document.body.append(tree.element);
	document.layout=element=>{
		if(element===tree.element)return new Rect(0,0,600,400);
		if(element.tagName==='TH')return new Rect(0,0,40,20);
		if(element.dataset.vgtkTreeCellContents!==undefined&&element.style.width==='min-content')return new Rect(0,0,100,20);
	};
	tree.getPreferredWidth();
	const result=[...tree.requests];
	document.layout=undefined;tree.destroy();
	return result;
}
const flat=(Store=GtkTreeStore)=>{const store=new Store(['string','string']);store.append(['bash','12']);store.append(['init','1']);return store;};

test('a flat tree store with show-expanders requests separator plus one expander for the expander column',()=>{
	// 100 + horizontal-separator 2 + depth 1 * (expander-size 14 + 2 / 2)
	assert.deepEqual(requests(flat()),[117,40]);
	assert.deepEqual(requests(flat(),{'show-expanders':false}),[102,40]);
});

test('expanded children add one expander and the level indentation per level',()=>{
	const store=flat(),child=store.append(['sh','13'],store.getIter([0]));store.append(['cat','14'],child);
	const expand=tree=>tree.expandAll();
	assert.deepEqual(requests(store,{},expand),[100+2+3*15,40]);
	assert.deepEqual(requests(store,{'level-indentation':10},expand),[100+2+2*10+3*15,40]);
	assert.deepEqual(requests(store),[117,40],'collapsed children are not validated');
});

test('the expander-column property moves the padding; list stores have none',()=>{
	assert.deepEqual(requests(flat(),{},tree=>tree.setExpanderColumn(tree.getColumns()[1])),[40,117]);
	assert.deepEqual(requests(flat(GtkListStore)),[40,40]);
});

test('fixed width and max-width still bound the expander column request',()=>{
	assert.deepEqual(requests(flat(),{},tree=>tree.getColumns()[0].setProperty('width',90)),[90,40]);
	assert.deepEqual(requests(flat(),{},tree=>tree.getColumns()[0].setProperty('maxWidth',110)),[110,40]);
});
