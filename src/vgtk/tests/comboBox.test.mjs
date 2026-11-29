// widgets/comboBox.ts: GtkComboBox over GtkListStore / GtkTreeStore
// (gtkcombobox.c active row, id column, move-active; gtktreemenu.c menus)
import {installDom} from './vgtk.test-env.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
installDom();
const {GtkComboBox}=await import('../widgets/comboBox.ts');
const {GtkTreeStore,GtkListStore}=await import('../widgets/treeStore.ts');
const {GtkMenuItem,GtkSeparatorMenuItem}=await import('../widgets/menu.ts');
const {GtkComboBoxText}=await import('../widgets/misc.ts');

// terminal_encoding_model_new: title, is-charset, value
function encodingModel(){
	const store=new GtkTreeStore(['string','boolean','string']);
	const def=store.insert(0,['Default (UTF-8)',true,null]);
	const western=store.insert(1,['Western European',false,null]);
	store.insert(0,['ISO-8859-1',false,'ISO-8859-1'],western);
	const cp=store.insert(1,['CP1252',false,'CP1252'],western);
	const uni=store.insert(2,['Unicode',false,null]);
	store.insert(0,['UTF-8',false,'UTF-8'],uni);
	return {store,def,western,cp,uni};
}
const changes=combo=>{const log=[];combo.connect('changed',()=>log.push(combo.getActive()));return log;};

test('gtk_combo_box_set_active_iter: changed and notify::active once per new row, never for the same row',()=>{
	const {store,cp,def}=encodingModel();
	const combo=new GtkComboBox({'text-column':0});combo.setModel(store);
	const log=changes(combo),notes=[];combo.connect('notify::active',()=>notes.push(1));
	combo.setActiveIter(cp);combo.setActiveIter(cp);
	assert.equal(combo.getActiveIter(),cp);
	// gtk_combo_box_get_active is the top level index of a nested row
	assert.equal(combo.getActive(),1);
	combo.setActiveIter(def);
	assert.deepEqual(log,[1,0]);assert.equal(notes.length,2);
	combo.setActive(-1);combo.setActive(-1);
	assert.deepEqual(log,[1,0,-1]);
});
test('gtk_combo_box_set_active before a model applies when the model is set',()=>{
	const list=new GtkListStore(['string']);for(const t of ['a','b','c'])list.append([t]);
	const combo=new GtkComboBox({'text-column':0});
	combo.setActive(2);assert.equal(combo.getActive(),-1);
	combo.setModel(list);assert.equal(combo.getActive(),2);
});
test('deleting the active row unsets it and emits changed',()=>{
	const list=new GtkListStore(['string']);const rows=['a','b','c'].map(t=>list.append([t]));
	const combo=new GtkComboBox({'text-column':0,model:list});combo.setActiveIter(rows[1]);
	const log=changes(combo);
	list.remove(rows[0]);assert.deepEqual(log,[]);assert.equal(combo.getActive(),0);
	list.remove(rows[1]);assert.deepEqual(log,[-1]);assert.equal(combo.getActiveIter(),null);
});
test('gtk_combo_box_get/set_active_id follow id-column, top level rows only, string columns only',()=>{
	const list=new GtkListStore(['string','string']);
	for(const [t,id] of [['One','1'],['Two','2']])list.append([t,id]);
	const combo=new GtkComboBox({'text-column':0,'id-column':1,model:list});
	assert.equal(combo.setActiveId('2'),true);assert.equal(combo.getActiveId(),'2');assert.equal(combo.getActive(),1);
	assert.equal(combo.setActiveId('9'),false);assert.equal(combo.getActive(),1);
	assert.equal(combo.setActiveId(null),true);assert.equal(combo.getActive(),-1);
	// ComboBoxText's id column 1 over the encoding model is boolean: no id
	const {store,cp}=encodingModel();
	const enc=new GtkComboBox({'text-column':0,'id-column':1,model:store});enc.setActiveIter(cp);
	assert.equal(enc.getActiveId(),null);
});
test('gtktreemenu.c: a row with children gets a submenu and does not activate; leaves set the active iter',()=>{
	const {store,cp}=encodingModel();
	const combo=new GtkComboBox({'text-column':0,model:store});
	const menu=combo.buildMenu();
	const items=menu.getChildren();
	assert.equal(items.length,3);
	assert.equal(items[0].getSubmenu(),undefined);
	const sub=items[1].getSubmenu();
	assert.deepEqual(sub.getChildren().map(i=>i.getProperty('label')),['ISO-8859-1','CP1252']);
	sub.getChildren()[1].emit('activate');
	assert.equal(combo.getActiveIter(),cp);
	const log=changes(combo);items[1].emit('activate');assert.deepEqual(log,[]);
});
test('gtk_combo_box_set_row_separator_func makes separator items, skipped by move-active',()=>{
	const list=new GtkListStore(['string']);for(const t of ['a','-','b'])list.append([t]);
	const combo=new GtkComboBox({'text-column':0,model:list});
	combo.setRowSeparatorFunc((m,i)=>m.get(i,0)==='-');
	const items=combo.buildMenu().getChildren();
	assert.ok(items[1] instanceof GtkSeparatorMenuItem);assert.ok(!(items[0] instanceof GtkSeparatorMenuItem));
	combo.moveActive('step-down');assert.equal(combo.getActive(),0);
	combo.moveActive('step-down');assert.equal(combo.getActive(),2);
	combo.moveActive('step-down');assert.equal(combo.getActive(),2);
	combo.moveActive('step-up');assert.equal(combo.getActive(),0);
	combo.moveActive('end');assert.equal(combo.getActive(),2);
});
test('move-active walks the tree depth first, parents included (gtk_tree_model_foreach)',()=>{
	const {store,def,western,cp,uni}=encodingModel();
	const combo=new GtkComboBox({'text-column':0,model:store});
	combo.setActiveIter(def);combo.moveActive('step-down');assert.equal(combo.getActiveIter(),western);
	combo.setActiveIter(cp);combo.moveActive('step-down');assert.equal(combo.getActiveIter(),uni);
});
test('GTK_SENSITIVITY_AUTO: the button is insensitive with an empty model',()=>{
	const list=new GtkListStore(['string']);
	const combo=new GtkComboBox({'text-column':0,model:list});
	const button=combo.element.querySelector('button');
	assert.equal(button.disabled,true);
	list.append(['x']);assert.equal(button.disabled,false);
});
test('GtkComboBoxText keeps its append/active API',()=>{
	const text=new GtkComboBoxText();text.append('a','A');text.appendText('B');
	text.setProperty('active',1);assert.equal(text.getActiveText(),'B');
	assert.ok(GtkMenuItem);
});
