// GTK 3.24 GtkMenuBar behavior against the canonical Appfinder GtkMenu and
// mnemonic.ts. Source-derived CommonJS emission, no stale widget fixtures.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const dom=require('./vgtkMenuDom.cjs');
const document=dom.install();
const vgtk='../../../.parity/vgtk-tests/';
const {GtkMenuBar,parseMenuBarAccel,menuBarAccelMatches}=require(vgtk+'widgets/menuBar.js');
const {GtkMenu,GtkMenuItem,GtkSeparatorMenuItem}=require(vgtk+'widgets/menu.js');
const {GtkSettings}=require(vgtk+'widgets/settings.js');
const {key,pointer}=dom;

const build=()=>{
 const bar=new GtkMenuBar({visible:true});
 const menus={};
 for(const [title,children] of [['_File',['_New Tab','_Close']],['_Edit',['_Copy','_Paste']],['_View',['_Fullscreen']]]){
  const item=new GtkMenuItem({label:title,'use-underline':true,visible:true});
  const menu=new GtkMenu({visible:false});
  for(const label of children)menu.append(new GtkMenuItem({label,'use-underline':true,visible:true}));
  item.setSubmenu(menu);bar.append(item);menus[title.replace('_','')]={item,menu};
 }
 document.body.append(bar.element);
 return {bar,menus};
};
const close=bar=>{bar.dispose();bar.element.remove();};

test('GtkMenuBar is one horizontal menubar using canonical GtkMenuItem children',()=>{
 const {bar,menus}=build();
 assert.equal(bar.element.getAttribute('role'),'menubar');
 assert.equal(bar.element.style.flexDirection,'row');
 assert.equal(bar.element.children.length,3);
 assert.equal(bar.getSelectedItem(),undefined);
 assert.equal(menus.File.item.parent,bar);
 close(bar);
});
test('prepend and indexed insert use GTK g_list_insert order',()=>{
 const bar=new GtkMenuBar({visible:true});
 const a=new GtkMenuItem({label:'A',visible:true}),b=new GtkMenuItem({label:'B',visible:true}),c=new GtkMenuItem({label:'C',visible:true});
 bar.append(a);bar.prepend(c);bar.insert(b,1);
 assert.deepEqual(bar.getChildren(),[c,b,a]);
 assert.deepEqual(bar.element.children,[c.element,b.element,a.element]);
 close(bar);
});
test('gtk-menu-bar-accel parser and modifier matching preserve GTK keynames',()=>{
 assert.deepEqual(parseMenuBarAccel('F10'),{key:'F10',mods:0});
 assert.deepEqual(parseMenuBarAccel('<Primary><Shift>F10'),{key:'F10',mods:5});
 assert.equal(parseMenuBarAccel('<Invalid>F10'),undefined);
 assert.equal(menuBarAccelMatches({key:'F10'},parseMenuBarAccel('F10')),true);
 assert.equal(menuBarAccelMatches({key:'F10',ctrlKey:true},parseMenuBarAccel('F10')),false);
 assert.equal(menuBarAccelMatches({key:'F10',ctrlKey:true,shiftKey:true},parseMenuBarAccel('<Primary><Shift>F10')),true);
});
test('F10 activates menubar first item, keyboard Right walks, Escape closes',()=>{
 const {bar,menus}=build();
 assert.equal(bar.windowActivateMenubar({key:'F10'}),true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 assert.equal(bar.getKeyboardMode(),true);
 assert.equal(menus.File.menu.getProperty('visible'),true);
 const next=key(bar.element,'ArrowRight');
 assert.equal(next.defaultPrevented,true);
 assert.equal(bar.getSelectedItem(),menus.Edit.item);
 assert.equal(menus.File.menu.getProperty('visible'),false);
 assert.equal(menus.Edit.menu.getProperty('visible'),true);
 const esc=key(bar.element,'Escape');
 assert.equal(esc.defaultPrevented,true);
 assert.equal(bar.getSelectedItem(),undefined);
 assert.equal(menus.Edit.menu.getProperty('visible'),false);
 close(bar);
});
test('disabled menu accelerator cannot activate, configured accelerator can',()=>{
 const {bar,menus}=build(),settings=GtkSettings.getDefault();
 settings.setProperty('gtk-menu-bar-accel','');
 assert.equal(bar.windowActivateMenubar({key:'F10'}),false);
 settings.setProperty('gtk-menu-bar-accel','<Primary>F9');
 assert.equal(bar.windowActivateMenubar({key:'F9',ctrlKey:true}),true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 assert.equal(bar.windowActivateMenubar({key:'F9'}),false);
 bar.deactivate();settings.setProperty('gtk-menu-bar-accel','F10');close(bar);
});
test('Alt+letter uses canonical Appfinder mnemonic labels and opens submenu',()=>{
 const {bar,menus}=build();
 assert.equal(bar.windowMnemonicActivate({key:'f',code:'KeyF',altKey:true}),true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 assert.equal(menus.File.menu.getProperty('visible'),true);
 assert.equal(bar.windowMnemonicActivate({key:'f',altKey:true,ctrlKey:true}),false);
 assert.equal(bar.windowMnemonicActivate({key:'z',altKey:true}),false);
 close(bar);
});
test('pointerdown selects a top-level item and a second press closes',()=>{
 const {bar,menus}=build();
 pointer(menus.File.item.element,'pointerdown');
 assert.equal(bar.getSelectedItem(),menus.File.item);
 pointer(menus.File.item.element,'pointerdown');
 assert.equal(bar.getSelectedItem(),undefined);
 close(bar);
});
test('separator menu item is never selectable',()=>{
 const separator=new GtkSeparatorMenuItem({visible:true});
 assert.equal(separator.element.getAttribute('role'),'separator');
 assert.equal(separator.isSelectable(),false);
 separator.dispose();
});

test('submenus of top-level menubar items do not paint nested-menu arrows',()=>{
 const {bar,menus}=build();
 for(const {item} of Object.values(menus)){
  const arrow=item.element.querySelector('.vgtk-menu-arrow');
  assert.ok(arrow);
  assert.equal(arrow.style.display,'none');
 }
 close(bar);
});
test('overloaded Alt mnemonics cycle between top-level menu items',()=>{
 const {bar,menus}=build();
 menus.Edit.item.setLabel('_Find');
 assert.equal(bar.windowMnemonicActivate({key:'f',altKey:true}),true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 assert.equal(bar.windowMnemonicActivate({key:'f',altKey:true}),true);
 assert.equal(bar.getSelectedItem(),menus.Edit.item);
 assert.equal(bar.windowMnemonicActivate({key:'f',altKey:true}),true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 close(bar);
});
test('Alt-only delays underlines and Alt release or blur hides them',async()=>{
 const {bar,menus}=build();
 assert.equal(bar.getMnemonicsVisible(),false);
 bar.windowKeyEvent({type:'keydown',key:'Alt',altKey:true});
 assert.equal(bar.getMnemonicsVisible(),false);
 await new Promise(resolve=>setTimeout(resolve,320));
 assert.equal(bar.getMnemonicsVisible(),true);
 bar.windowKeyEvent({type:'keyup',key:'Alt'});
 assert.equal(bar.getMnemonicsVisible(),false);
 bar.windowKeyEvent({type:'keydown',key:'Alt',altKey:true});
 bar.windowKeyEvent({type:'focusout',key:'Alt'});
 await new Promise(resolve=>setTimeout(resolve,320));
 assert.equal(bar.getMnemonicsVisible(),false);
 close(bar);
});
test('Alt+letter in the toplevel GtkWindow selects the menubar item and pops up its submenu',()=>{
 const {GtkWindow}=require(vgtk+'widgets/window.js');
 const {bar,menus}=build();
 const win=new GtkWindow({visible:true});
 bar.element.remove();win.add(bar);document.body.append(win.element);
 // the shim lays nothing out: give the mapped labels a client rect
 for(const label of require(vgtk+'widgets/mnemonic.js').mnemonicLabelsIn(win.element))label.element.getClientRects=()=>[{width:1,height:1}];
 const e=key(menus.File.item.element,'f',{code:'KeyF',altKey:true});
 assert.equal(e.defaultPrevented,true);
 assert.equal(bar.getSelectedItem(),menus.File.item);
 assert.equal(bar.getKeyboardMode(),true);
 assert.equal(menus.File.menu.getProperty('visible'),true);
 bar.deactivate();win.element.remove();
});
test('gtk_menu_shell_select_first skips insensitive items and GtkMenu prepend/insert keep g_list order',()=>{
 const {bar,menus}=build();
 menus.File.item.setProperty('sensitive',false);
 bar.selectFirst(true);
 assert.equal(bar.getSelectedItem(),menus.Edit.item);
 bar.deactivate();close(bar);
 const menu=new GtkMenu({visible:false});
 const a=new GtkMenuItem({label:'A',visible:true}),b=new GtkMenuItem({label:'B',visible:true}),c=new GtkMenuItem({label:'C',visible:true});
 menu.append(a);menu.prepend(c);menu.insert(b,1);
 assert.deepEqual(menu.getChildren(),[c,b,a]);
 assert.deepEqual([...menu.element.children],[c.element,b.element,a.element]);
 menu.dispose();
});
test('gtk_menu_shell_activate_item takes the menu and the menu bar down before the item activates',()=>{
 const {bar,menus}=build();
 assert.equal(bar.windowActivateMenubar({key:'F10'}),true);
 const item=menus.File.menu.getChildren()[0];
 let state;
 item.connect('activate',()=>{state={menu:menus.File.menu.getProperty('visible'),selected:bar.getSelectedItem()};});
 item.activate();
 assert.deepEqual(state,{menu:false,selected:undefined});
 close(bar);
});
