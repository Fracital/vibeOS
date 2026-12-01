// GtkComboBoxText has-entry (gtk_combo_box_entry_contents_changed and
// gtk_combo_box_entry_active_changed) and gtk_combo_box_set_row_separator_func.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {installChoosersDom}=require('./choosersDom.cjs');
const document=installChoosersDom();
const {GtkComboBoxText}=require('../../../.parity/vgtk-tests/widgets/misc.js');
const {GtkEntry}=require('../../../.parity/vgtk-tests/widgets/entry.js');

function sizes(properties){
	const combo=new GtkComboBoxText({visible:true,...properties});
	for(const size of ['16','24','32','48','64','96','128'])combo.appendText(size);
	document.body.append(combo.element);
	return combo;
}

test('has-entry gives the combo a GtkEntry child that follows the active row',()=>{
	const combo=sizes({'has-entry':true});
	const entry=combo.getChild();
	assert.ok(entry instanceof GtkEntry);
	assert.ok(entry.element.classList.contains('combo'));
	assert.equal(combo.element.querySelector('.linked').children[0],entry.element);
	const seen=[];
	combo.connect('changed',()=>seen.push([combo.getProperty('active'),entry.getText()]));
	combo.setProperty('active',2);
	// the entry text is set before the "changed" handlers run, without
	// its own change resetting the row
	assert.deepEqual(seen,[[2,'32']]);
	assert.equal(combo.getActiveText(),'32');
	assert.equal(combo.getProperty('active-id'),'32');
});

test('typing in the entry unsets the row, or emits changed when already unset',()=>{
	const combo=sizes({'has-entry':true});
	combo.setProperty('active',3);
	const seen=[];
	combo.connect('changed',()=>seen.push(combo.getProperty('active')));
	combo.getChild().setText('40');
	assert.deepEqual(seen,[-1]);
	assert.equal(combo.getActiveText(),'40');
	combo.getChild().setText('41');
	assert.deepEqual(seen,[-1,-1]);
	assert.equal(combo.getProperty('active-id'),undefined);
});

test('without has-entry nothing changes',()=>{
	const combo=sizes({});
	assert.equal(combo.getChild(),undefined);
	combo.setProperty('active',1);
	assert.equal(combo.getActiveText(),'24');
	assert.equal(combo.getProperty('has-entry'),false);
});

test('a separator row is insensitive, skipped by the keyboard and drawn as a separator',()=>{
	const combo=new GtkComboBoxText({visible:true});
	for(const text of ['a','#','b','c'])combo.appendText(text);
	document.body.append(combo.element);
	combo.select.options[3].disabled=true;
	combo.setRowSeparatorFunc((box,index)=>box.getRowText(index)==='#');
	assert.equal(combo.select.options[1].disabled,true);
	combo.setProperty('active',0);
	const button=combo.element.querySelector('button');
	button.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
	assert.equal(combo.getProperty('active'),2);
	combo.setRowSeparatorFunc((box,index)=>index===3);
	// row 1 is sensitive again; row 3 kept its own disabled state
	assert.equal(combo.select.options[1].disabled,false);
	combo.setRowSeparatorFunc(undefined);
	assert.equal(combo.select.options[3].disabled,true);
	assert.equal(combo.getRowId(2),'b');
});
