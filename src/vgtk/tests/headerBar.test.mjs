// widgets/headerBar.ts: GtkHeaderBar window buttons
// (gtkheaderbar.c _gtk_header_bar_update_window_buttons), custom title and
// the title-region requests to the toplevel frame (gtkwindow.c)
import {installDom} from './vgtk.test-env.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
installDom();
// the test DOM's dispatchEvent assigns event.target, which a Node Event
// keeps read-only
class TestEvent {
	constructor(type,init={}){this.type=type;this.bubbles=Boolean(init.bubbles);this.cancelable=Boolean(init.cancelable);this.defaultPrevented=false;this.timeStamp=0;}
	preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
	stopPropagation(){this.propagationStopped=true;}
}
globalThis.Event=TestEvent;
globalThis.CustomEvent=class extends TestEvent{constructor(type,init={}){super(type,init);this.detail=init.detail;}};
document.location={origin:'http://localhost'};document.baseURI='http://localhost/';
const {GtkHeaderBar,headerBarWindowButtons,headerBarPressClaimed,decorationLayout,defaultDecorationLayout}=await import('../widgets/headerBar.ts');
const {GtkSettings}=await import('../widgets/settings.ts');
const {GtkBox}=await import('../widgets/box.ts');
const {GtkLabel}=await import('../widgets/label.ts');

test('decoration layout tokens split into start and end boxes',()=>{
	assert.deepEqual(headerBarWindowButtons(':close'),{start:[],end:['close']});
	// "menu" needs an application menu (Thunar has none)
	assert.deepEqual(headerBarWindowButtons('menu:minimize,maximize,close'),{start:[],end:['minimize','maximize','close']});
	assert.deepEqual(headerBarWindowButtons('menu:minimize,maximize,close',{hasAppMenu:true}),{start:['menu'],end:['minimize','maximize','close']});
	assert.deepEqual(headerBarWindowButtons('close,maximize:'),{start:['close','maximize'],end:[]});
	// g_strsplit (layout, ":", 2): a second colon belongs to the end token
	assert.deepEqual(headerBarWindowButtons('close:minimize:maximize'),{start:['close'],end:[]});
	// no colon: everything is at the start
	assert.deepEqual(headerBarWindowButtons('minimize,close'),{start:['minimize','close'],end:[]});
	// unknown names and empty entries are skipped
	assert.deepEqual(headerBarWindowButtons('spacer,,close:shade'),{start:['close'],end:[]});
	// icon only with a window icon, and only for a sovereign window
	assert.deepEqual(headerBarWindowButtons('icon:close',{hasIcon:true}),{start:['icon'],end:['close']});
	assert.deepEqual(headerBarWindowButtons('icon:close',{hasIcon:true,transient:true}),{start:[],end:['close']});
});

test('modal, transient, type hint, resizable and deletable gate the buttons',()=>{
	const layout='menu:minimize,maximize,close';
	assert.deepEqual(headerBarWindowButtons(layout,{modal:true}),{start:[],end:['close']});
	assert.deepEqual(headerBarWindowButtons(layout,{transient:true}),{start:[],end:['close']});
	assert.deepEqual(headerBarWindowButtons(layout,{typeHint:'dialog'}),{start:[],end:['close']});
	assert.deepEqual(headerBarWindowButtons(layout,{resizable:false}),{start:[],end:['minimize','close']});
	assert.deepEqual(headerBarWindowButtons(layout,{deletable:false}),{start:[],end:['minimize','maximize']});
	assert.deepEqual(headerBarWindowButtons(layout,{modal:true,deletable:false}),{start:[],end:[]});
	assert.deepEqual(headerBarWindowButtons('close,maximize:',{resizable:false}),{start:['close'],end:[]});
});

test('the layout comes from GtkSettings gtk-decoration-layout',()=>{
	const settings=GtkSettings.getDefault();
	assert.equal(decorationLayout(),defaultDecorationLayout);
	settings.setProperty('gtk-decoration-layout','close,maximize:');
	try{
		assert.equal(decorationLayout(),'close,maximize:');
		const bar=new GtkHeaderBar({'show-close-button':true,visible:true});
		assert.equal(bar.element.dataset.vgtkWindowButtons,'close,maximize:');
		settings.setProperty('gtk-decoration-layout',':close');
		assert.equal(bar.element.dataset.vgtkWindowButtons,':close');
		bar.destroy();
	}finally{settings.setProperty('gtk-decoration-layout',undefined);}
});

const buttons=bar=>[...bar.element.querySelectorAll('button')].map(b=>b.dataset.vgtkTitlebutton);
test('window buttons are titlebutton GtkButtons with symbolic icons',()=>{
	const bar=new GtkHeaderBar({visible:true});
	assert.equal(bar.element.classList.contains('g-headerbar'),true);
	assert.deepEqual(buttons(bar),[]);
	bar.setShowCloseButton(true);
	assert.deepEqual(buttons(bar),['minimize','maximize','close']);
	const close=bar.element.querySelector('button');
	assert.equal(close.classList.contains('titlebutton'),true);
	const byName=name=>[...bar.element.querySelectorAll('button')].find(b=>b.dataset.vgtkTitlebutton===name);
	assert.equal(byName('minimize').classList.contains('minimize'),true);
	const icon=name=>byName(name).querySelectorAll('img')[0].dataset.iconName;
	assert.equal(icon('minimize'),'window-minimize-symbolic');
	assert.equal(icon('maximize'),'window-maximize-symbolic');
	assert.equal(icon('close'),'window-close-symbolic');
	assert.equal(byName('maximize').getAttribute('aria-label'),'Maximize');
	bar.setToplevelState({maximized:true});
	assert.equal(icon('maximize'),'window-restore-symbolic');
	assert.equal(byName('maximize').getAttribute('aria-label'),'Restore');
	bar.setWindowIcons({close:'blob:close'});
	assert.equal(byName('close').querySelectorAll('img')[0].getAttribute('src')??byName('close').querySelectorAll('img')[0].src,'blob:close');
	bar.setToplevelState({modal:true});
	assert.deepEqual(buttons(bar),['close']);
	bar.setDecorationLayout('close:');
	assert.equal(bar.element.dataset.vgtkWindowButtons,'close:');
	const start=bar.element.children[0];
	assert.equal(start.querySelectorAll('button').length,1);
	assert.equal(start.children[0].classList.contains('left'),true);
	bar.destroy();
});

test('button clicks and title double clicks request window actions',async()=>{
	const parent=document.createElement('div');document.body.append(parent);
	const bar=new GtkHeaderBar({'show-close-button':true,visible:true});
	parent.append(bar.element);
	const actions=[];
	parent.addEventListener('vgtk:window-action',event=>{actions.push(event.detail.action);event.preventDefault();});
	for(const button of bar.element.querySelectorAll('button'))button.click();
	assert.deepEqual(actions,['minimize','toggle-maximize','close']);
	actions.length=0;
	// the deny mark lives for the dispatch only (the frame's move binding
	// reads it from the same pointerdown)
	const press=async(target,timeStamp,button=0)=>{
		const event=new Event('pointerdown');
		Object.assign(event,{timeStamp,button,clientX:10,clientY:5});
		target.dispatchEvent(event);const denied=target.hasAttribute('data-no-window-drag');
		await new Promise(resolve=>setTimeout(resolve,0));
		assert.equal(target.hasAttribute('data-no-window-drag'),false);
		return denied;
	};
	const title=bar.element.children[1];
	assert.equal(await press(title,1000),false);
	assert.equal(await press(title,1200),true);
	assert.deepEqual(actions,['toggle-maximize']);
	// a third press is no double click and still no drag
	assert.equal(await press(title,1300),true);
	assert.deepEqual(actions,['toggle-maximize']);
	// too slow for gtk-double-click-time
	assert.equal(await press(title,5000),false);
	assert.equal(await press(title,5600),false);
	assert.deepEqual(actions,['toggle-maximize']);
	// a middle press resets the count (a right press pops up the window menu)
	await press(title,7000);await press(title,7050,1);
	assert.equal(await press(title,7100),false);
	// no maximize for a window that cannot be resized
	bar.setToplevelState({resizable:false});
	await press(title,9000);assert.equal(await press(title,9100),true);
	assert.deepEqual(actions,['toggle-maximize']);
	parent.remove();bar.destroy();
});

test('a press on a widget that handles it is not the title region',()=>{
	const bar=document.createElement('div'),item=document.createElement('div'),label=document.createElement('span'),empty=document.createElement('div');
	item.className='g-menuitem';item.append(label);bar.append(item,empty);
	// the test DOM has no selector engine
	for(const node of [bar,item,label,empty])node.matches=selector=>selector.split(',').some(part=>part.startsWith('.')&&node.classList.contains(part.slice(1)));
	assert.equal(headerBarPressClaimed(label,bar),true);
	assert.equal(headerBarPressClaimed(empty,bar),false);
	assert.equal(headerBarPressClaimed(bar,bar),false);
});

test('bindToplevelFrame hands the bar to the frame and takes its state',()=>{
	const parent=document.createElement('div');document.body.append(parent);
	const bar=new GtkHeaderBar({'show-close-button':true,visible:true});
	parent.append(bar.element);
	assert.equal(bar.bindToplevelFrame(),false);
	let released=0,report;
	parent.addEventListener('vgtk:client-titlebar',event=>{
		assert.equal(event.detail.handle,bar.element);
		report=event.detail.state;
		event.detail.state({transient:true,maximized:false});
		event.detail.release=()=>released++;
	});
	const states=[];bar.connect('toplevel-state',(_bar,state)=>states.push(state.maximized));
	assert.equal(bar.bindToplevelFrame(),true);
	assert.equal(bar.element.classList.contains('titlebar'),true);
	assert.deepEqual(buttons(bar),['close']);
	report({maximized:true});
	assert.deepEqual(states,[false,true]);
	bar.destroy();
	assert.equal(released,1);
	parent.remove();
});

test('custom title replaces the title label box and its expansion picks the tracks',()=>{
	const bar=new GtkHeaderBar({title:'Files',visible:true});
	const title=bar.element.children[1];
	assert.equal(title.querySelectorAll('span').some(span=>span.classList.contains('title')&&span.textContent.includes('Files')),true);
	assert.equal(bar.element.dataset.vgtkTitleExpands,'false');
	const custom=new GtkBox({hexpand:true,visible:true});
	bar.setCustomTitle(custom);
	assert.equal(bar.getCustomTitle(),custom);
	assert.equal(custom.parent,bar);
	assert.deepEqual(title.children,[custom.element]);
	assert.equal(bar.element.dataset.vgtkTitleExpands,'true');
	bar.setCustomTitle(null);
	assert.equal(custom.parent,undefined);
	assert.equal(bar.element.dataset.vgtkTitleExpands,'false');
	assert.equal(title.children.length,1);
	// packed children sit beside the window buttons
	const start=new GtkLabel({label:'s',visible:true}),end=new GtkLabel({label:'e',visible:true});
	bar.packStart(start);bar.packEnd(end);
	assert.equal(bar.element.children[0].children.at(-1),start.element);
	assert.equal(bar.element.children[2].children[0],end.element);
	bar.remove(start);
	assert.equal(start.parent,undefined);
	bar.destroy();
});

test('the title region window menu follows gtk_window_do_popup_fallback',async()=>{
	const {windowMenuItems}=await import('../widgets/headerBar.ts');
	const view=items=>items.map(i=>i.kind==='separator'?'-':(i.sensitive?'':'!')+i.label+(i.kind==='check'?(i.active?'[x]':'[ ]'):''));
	assert.deepEqual(view(windowMenuItems()),['!Restore','Move','Resize','Minimize','Maximize','-','Always on Top[ ]','-','Close']);
	assert.deepEqual(view(windowMenuItems({maximized:true})),['Restore','!Move','!Resize','Minimize','!Maximize','-','!Always on Top[ ]','-','Close']);
	assert.deepEqual(view(windowMenuItems({resizable:false,deletable:false,keepAbove:true})),['!Restore','Move','!Resize','Minimize','!Maximize','-','Always on Top[x]','-','!Close']);
	assert.deepEqual(view(windowMenuItems({typeHint:'dialog'})),['!Restore','Move','Resize','!Minimize','!Maximize','-','Always on Top[ ]','-','Close']);
	assert.equal(windowMenuItems({keepAbove:true})[6].action,'keep-below-not-above');
});
