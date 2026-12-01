// gtk_menu_reposition (gtkmenu.c 3.24) under the markupDom shim.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {installMarkupDom}=require('./markupDom.cjs');
const document=installMarkupDom();
const {GtkMenu,GtkMenuItem}=require('../../../.parity/vgtk-tests/widgets/menu.js');
const {GtkButton}=require('../../../.parity/vgtk-tests/widgets/button.js');

function anchorButton(x,y){
	const button=new GtkButton({visible:true});
	button.element.setRect(x,y,20,20);
	document.body.append(button.element);
	return button;
}
const cleanup=()=>{for(const node of [...document.body.children])node.remove();document.activeElement=document.body;};

test('reposition places an open menu again against its anchor; a closed menu is left alone',()=>{
	const menu=new GtkMenu();
	menu.append(new GtkMenuItem({visible:true,label:'one'}));
	const button=anchorButton(100,50);
	menu.popupAtWidget(button,'south-west','north-west');
	const surface=menu.element.parentElement;
	assert.equal(surface.style.left,'100px');
	assert.equal(surface.style.top,'70px');
	button.element.setRect(200,60,20,20);
	menu.append(new GtkMenuItem({visible:true,label:'two'}));
	menu.reposition();
	assert.equal(surface.style.left,'200px');
	assert.equal(surface.style.top,'80px');
	menu.popdown();
	button.element.setRect(300,60,20,20);
	menu.reposition();
	assert.equal(surface.style.left,'200px');
	const pointerMenu=new GtkMenu();
	pointerMenu.append(new GtkMenuItem({visible:true,label:'p'}));
	pointerMenu.popupAtPointer({clientX:40,clientY:30,target:button.element});
	pointerMenu.reposition();
	assert.equal(pointerMenu.element.parentElement.style.left,'41px');
	pointerMenu.popdown();
	cleanup();
});
