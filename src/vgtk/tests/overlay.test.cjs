// GtkOverlay from GTK 3.24 gtkoverlay.c: get-child-position and its class
// handler, margins outside the child window, edge style classes,
// pass-through, index and reorder_overlay. terminal-screen.c places the
// relaunch infobar with halign FILL and valign START.
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./dialogsDom.cjs');
const vgtk='../../../.parity/vgtk-tests/';
const {GtkOverlay}=require(vgtk+'widgets/overlay.js');
const {GtkBox}=require(vgtk+'widgets/box.js');
const {GtkButton}=require(vgtk+'widgets/button.js');
const {GtkLabel}=require(vgtk+'widgets/label.js');

// gtk_widget_get_preferred_width/height of an overlay child, without margins
function sized(widget,[minW,natW],[minH,natH]){
	widget.getPreferredWidth=()=>({minimum:minW,natural:natW});
	widget.getPreferredHeight=()=>({minimum:minH,natural:natH});
	return widget;
}
function overlay(width=400,height=300){
	const o=new GtkOverlay({visible:true});
	o.element.rect={left:0,top:0,width,height};
	const main=new GtkBox({visible:true});
	o.add(main);
	return {o,main};
}

test('the relaunch infobar: halign FILL, valign START spans the width at its natural height',()=>{
	const {o}=overlay();
	const bar=sized(new GtkBox({visible:true,halign:'fill',valign:'start'}),[100,250],[20,36]);
	o.addOverlay(bar);
	assert.deepEqual(o.getChildPosition(bar),{x:0,y:0,width:400,height:36});
	o.allocateChildren();
	assert.deepEqual([bar.element.style.position,bar.element.style.left,bar.element.style.top,bar.element.style.width,bar.element.style.height],['absolute','0px','0px','400px','36px']);
	assert.ok(bar.element.classList.contains('top'),'.top: aligned to the main widget top edge');
	assert.ok(!bar.element.classList.contains('left'),'FILL is not START');
});

test('gtk_overlay_get_child_position clamps natural size to the main allocation and aligns',()=>{
	const {o}=overlay(400,300);
	const child=sized(new GtkLabel({visible:true}),[50,120],[10,30]);
	o.addOverlay(child);
	const at=(halign,valign)=>{child.setProperty('halign',halign);child.setProperty('valign',valign);return o.getChildPosition(child);};
	assert.deepEqual(at('start','start'),{x:0,y:0,width:120,height:30});
	assert.deepEqual(at('end','end'),{x:280,y:270,width:120,height:30});
	// main_alloc.width / 2 - alloc->width / 2 in integer arithmetic
	sized(child,[50,121],[10,31]);
	assert.deepEqual(at('center','center'),{x:140,y:135,width:121,height:31});
	sized(child,[450,900],[10,31]);
	assert.deepEqual(at('start','start').width,450,'MAX (min, MIN (main, natural))');
	sized(child,[50,900],[10,31]);
	assert.deepEqual(at('start','start').width,400);
});

test('margins are part of the request and lie outside the child window',()=>{
	const {o}=overlay(400,300);
	const child=sized(new GtkLabel({visible:true,halign:'end',valign:'end','margin-start':6,'margin-end':6,'margin-top':4,'margin-bottom':4}),[50,100],[10,20]);
	o.addOverlay(child);
	assert.deepEqual(o.getChildPosition(child),{x:288,y:272,width:112,height:28});
	assert.deepEqual(o.computeChildAllocation(child),{x:294,y:276,width:100,height:20});
	o.allocateChildren();
	assert.equal(child.element.style.left,'288px','CSS margin-left adds the 6px');
	assert.equal(child.element.style.width,'100px');
	assert.ok(!child.element.classList.contains('right'),'a margin keeps it off the edge');
	child.setProperty('margin-end',0);child.setProperty('margin-bottom',0);
	o.allocateChildren();
	assert.ok(child.element.classList.contains('right'));
	assert.ok(child.element.classList.contains('bottom'));
});

test('a get-child-position handler that returns TRUE replaces the class handler',()=>{
	const {o}=overlay();
	const child=sized(new GtkLabel({visible:true}),[1,1],[1,1]);
	o.addOverlay(child);
	o.connect('get-child-position',(_o,widget,alloc)=>{
		if(widget!==child)return false;
		Object.assign(alloc,{x:10,y:20,width:30,height:40});
		return true;
	});
	assert.deepEqual(o.getChildPosition(child),{x:10,y:20,width:30,height:40});
});

test('the scrolled window main child: overlays align to its viewport, not the scrollbars',()=>{
	const o=new GtkOverlay({visible:true});
	o.element.rect={left:0,top:0,width:400,height:300};
	const scrolled=new GtkBox({visible:true});
	scrolled.element.classList.add('g-scrolledwindow');
	const view=new GtkBox({visible:true});
	scrolled.getChild=()=>view;
	scrolled.element.rect={left:0,top:0,width:400,height:300};
	view.element.rect={left:0,top:0,width:386,height:300};
	o.add(scrolled);
	const child=sized(new GtkLabel({visible:true,halign:'end',valign:'start'}),[10,50],[10,20]);
	o.addOverlay(child);
	assert.deepEqual(o.getMainWidgetAllocation(),{x:0,y:0,width:386,height:300});
	assert.equal(o.getChildPosition(child).x,336);
});

test('children order: main first in forall and in the DOM, overlays above in add order',()=>{
	const o=new GtkOverlay({visible:true});
	const a=new GtkLabel({visible:true}),b=new GtkLabel({visible:true}),c=new GtkLabel({visible:true});
	o.addOverlay(a);o.addOverlay(b);
	const main=new GtkBox({visible:true});
	o.add(main);
	assert.deepEqual(o.getChildren(),[main,a,b]);
	assert.deepEqual(o.element.children,[main.element,a.element,b.element],'the main child paints below');
	assert.equal(o.getChild(),main);
	const notes=[];
	for(const [n,w] of [['a',a],['b',b],['c',c]])w.connect('child-notify::index',()=>notes.push(n));
	o.addOverlay(c);
	assert.deepEqual(o.childGetProperty(c,'index'),2);
	notes.length=0;
	o.reorderOverlay(c,0);
	assert.deepEqual(o.getOverlayChildren(),[c,a,b]);
	assert.deepEqual(o.element.children,[main.element,c.element,a.element,b.element]);
	assert.deepEqual(notes.sort(),['a','b','c']);
	o.reorderOverlay(c,-1);
	assert.deepEqual(o.getOverlayChildren(),[a,b,c],'a negative index is the end');
	assert.equal(o.childGetProperty(main,'index'),-1,'the main child has index -1');
	notes.length=0;
	o.remove(a);
	assert.deepEqual(o.getOverlayChildren(),[b,c]);
	assert.equal(a.parent,undefined);
	assert.deepEqual(notes.sort(),['b','c'],'later overlays renumber');
	o.destroy();
	assert.equal(b.element.isConnected,false);
});

test('pass-through: the overlay child takes no pointer input, its buttons still do',()=>{
	const {o}=overlay();
	const bar=new GtkBox({visible:true});
	const button=new GtkButton({label:'Relaunch',visible:true});
	bar.packStart(button,false,false);
	o.addOverlay(bar);
	assert.equal(o.getOverlayPassThrough(bar),false);
	const notes=[];
	bar.connect('child-notify::pass-through',()=>notes.push('pass-through'));
	o.setOverlayPassThrough(bar,true);
	assert.equal(o.getOverlayPassThrough(bar),true);
	assert.ok(bar.element.hasAttribute('data-vgtk-overlay-pass-through'));
	const sheet=document.head.querySelectorAll('style').map(s=>s.textContent).join('');
	assert.match(sheet,/\[data-vgtk-overlay-pass-through\] \{ pointer-events: none; \}/);
	assert.match(sheet,/\[data-vgtk-overlay-pass-through\] :is\(button,/);
	o.setOverlayPassThrough(bar,false);
	assert.ok(!bar.element.hasAttribute('data-vgtk-overlay-pass-through'));
	assert.deepEqual(notes,['pass-through','pass-through']);
});

test('showAll reaches overlay children; hidden overlays are not allocated',()=>{
	const {o}=overlay();
	const child=sized(new GtkLabel({}),[1,10],[1,10]);
	o.addOverlay(child);
	o.allocateChildren();
	assert.equal(child.element.style.left,undefined,'not visible, not allocated');
	o.showAll();
	assert.equal(child.getProperty('visible'),true);
	o.allocateChildren();
	assert.equal(child.element.style.left,'0px');
});
