// GtkNotebook behavior from GTK 3.24 gtknotebook.c: tab-pos node order,
// signal order, reorder, tab DND between notebooks, create-window, action
// widgets and scroll arrows.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const dom=require('./vgtkMenuDom.cjs');
const document=dom.install();
const vgtk='../../../.parity/vgtk-tests/';
const {GtkNotebook,notebookTabDragPage}=require(vgtk+'widgets/notebook.js');
const {GtkLabel}=require(vgtk+'widgets/label.js');
const {GtkButton}=require(vgtk+'widgets/button.js');
const {GtkWidget}=require(vgtk+'widgets/widget.js');
const {dragDestSet}=require(vgtk+'widgets/drag.js');
const {pointer,key}=dom;

const page=name=>new GtkWidget({visible:true,name});
const header=nb=>nb.element.querySelector('.g-header');
const strip=nb=>nb.element.querySelector('.g-tabs');
const tabEls=nb=>strip(nb).children.filter(e=>e.classList.contains('g-tab'));
const names=nb=>nb.getChildren().map(c=>c.getProperty('name'));
// lays the notebook out at (x,y): a 30px header with 60px tabs, pages below
function layout(nb,x=0,y=0,width=400){
	nb.element.rect={left:x,top:y,width,height:300};
	header(nb).rect={left:x,top:y,width,height:30};
	strip(nb).rect={left:x,top:y,width,height:30};
	tabEls(nb).forEach((t,i)=>{t.rect={left:x+i*60,top:y,width:60,height:30};});
}
function make(group,count=3,x=0,y=0){
	const nb=new GtkNotebook({visible:true,'group-name':group});
	for(let i=0;i<count;i++){const p=page((group??'n')+i);nb.appendPage(p,'tab'+i);nb.setTabReorderable(p,true);nb.setTabDetachable(p,true);}
	document.body.append(nb.element);layout(nb,x,y);return nb;
}
const record=nb=>{const log=[];for(const s of ['switch-page','page-added','page-removed','page-reordered'])nb.connect(s,(_n,child,num)=>log.push([s,child.getProperty('name'),num]));return log;};

test('gtk_notebook_update_tab_pos: header class and CSS node order per tab-pos',()=>{
	const nb=make(undefined,2);
	const order=()=>nb.element.children.map(e=>e.classList.contains('g-header')?'header':'stack');
	assert.deepEqual(order(),['header','stack']);
	assert.ok(header(nb).classList.contains('top'));
	assert.equal(nb.element.style.flexDirection,'column');
	nb.setProperty('tab-pos','bottom');
	assert.deepEqual(order(),['stack','header']);
	assert.deepEqual(['left','right','top','bottom'].filter(c=>header(nb).classList.contains(c)),['bottom']);
	nb.setTabPos('left');
	assert.deepEqual(order(),['header','stack']);
	assert.equal(nb.element.style.flexDirection,'row');
	assert.equal(strip(nb).style.flexDirection,'column');
	nb.setProperty('tab-pos',1);
	assert.equal(nb.getTabPos(),'right','GtkPositionType numbers');
	assert.deepEqual(order(),['stack','header']);
	nb.destroy();
});

test('switch-page is RUN_LAST: handlers see the old page, after-handlers the new one',()=>{
	const nb=make(undefined,3);
	const seen=[];
	nb.connect('switch-page',(_n,child,num)=>seen.push(['before',nb.getCurrentPage(),num]));
	nb.connect('switch-page',()=>seen.push(['after',nb.getCurrentPage()]),{after:true});
	nb.setCurrentPage(2);
	assert.deepEqual(seen,[['before',0,2],['after',2]]);
	assert.equal(nb.getProperty('page'),2);
	nb.destroy();
});

test('gtk_notebook_insert_page and gtk_notebook_remove: page-added before the first switch, switch before page-removed',()=>{
	const nb=new GtkNotebook({visible:true});
	const log=record(nb);
	const a=page('a'),b=page('b'),c=page('c');
	nb.appendPage(a,'A');nb.appendPage(b,'B');nb.prependPage(c,'C');
	assert.deepEqual(log,[['page-added','a',0],['switch-page','a',0],['page-added','b',1],['page-added','c',0]]);
	assert.deepEqual(names(nb),['c','a','b']);
	log.length=0;
	nb.remove(a);
	assert.deepEqual(log,[['switch-page','b',1],['page-removed','a',1]]);
	nb.destroy();
});

test('gtk_notebook_stop_reorder: a tab drag emits page-reordered once, at release',()=>{
	const nb=make(undefined,3);
	const log=record(nb);
	const [t0]=tabEls(nb);
	pointer(t0,'pointerdown',10,10);
	pointer(t0,'pointermove',30,10);
	pointer(t0,'pointermove',100,12);
	pointer(t0,'pointermove',170,12);
	assert.deepEqual(names(nb),['n1','n2','n0'],'tabs move while dragging');
	assert.deepEqual(log.filter(e=>e[0]==='page-reordered'),[]);
	pointer(t0,'pointerup',170,12);
	assert.deepEqual(log.filter(e=>e[0]==='page-reordered'),[['page-reordered','n0',2]]);
	assert.deepEqual(tabEls(nb).map(t=>t.textContent),['tab1','tab2','tab0']);
	assert.equal(nb.getCurrentPage(),2);
	nb.reorderChild(nb.getNthPage(2),0);
	assert.deepEqual(log.at(-1),['page-reordered','n0',0]);
	nb.destroy();
});

test('do_detach_tab: dropping a detachable tab on a notebook of the same group moves the page',()=>{
	const from=make('terminal',3,0,0),to=make('terminal',2,0,400);
	const fromLog=record(from),toLog=record(to);
	const moving=from.getNthPage(1),label=from.getTabLabel(moving);
	let created=0;from.connect('create-window',()=>{created++;return null;});
	const tab=tabEls(from)[1];
	pointer(tab,'pointerdown',70,10);
	pointer(tab,'pointermove',70,80);
	assert.ok(document.querySelector('.vgtk-notebook-dnd'),'32px outside the header begins the DND');
	assert.equal(label.element.parentNode.classList.contains('vgtk-notebook-dnd'),true,'the tab label is the drag icon');
	pointer(tab,'pointermove',65,410);
	pointer(tab,'pointerup',65,410);
	assert.equal(created,0);
	assert.equal(from.pageNum(moving),-1);
	assert.equal(to.pageNum(moving),1,'get_drop_position: before the first tab whose middle is past the pointer');
	assert.equal(to.getTabLabel(moving),label);
	assert.equal(label.element.parentNode.classList.contains('g-tab'),true);
	assert.equal(to.getCurrentPage(),1);
	assert.equal(to.getTabDetachable(moving),true);assert.equal(to.getTabReorderable(moving),true);
	assert.deepEqual(fromLog.filter(e=>e[0]==='page-removed'),[['page-removed','terminal1',1]]);
	assert.deepEqual(toLog.filter(e=>e[0]==='page-added'),[['page-added','terminal1',1]]);
	assert.equal(document.querySelector('.vgtk-notebook-dnd'),null);
	from.destroy();to.destroy();
});

test('gtk_notebook_drag_failed: a drop on no target emits create-window with the page and pointer position',()=>{
	const from=make('terminal',2),dest=new GtkNotebook({visible:true,'group-name':'terminal'});
	document.body.append(dest.element);dest.element.rect={left:500,top:500,width:100,height:100};
	const calls=[];
	from.connect('create-window',(_n,child,x,y)=>{calls.push([child.getProperty('name'),x,y]);return calls.length===2?dest:null;});
	const tab=()=>tabEls(from)[0];
	let t=tab();pointer(t,'pointerdown',10,10);pointer(t,'pointermove',10,200);pointer(t,'pointerup',450,350);
	assert.deepEqual(calls,[['terminal0',450,350]]);
	assert.equal(from.getNPages(),2,'a NULL notebook leaves the page');
	assert.equal(from.getCurrentPage(),0);
	t=tab();pointer(t,'pointerdown',10,10);pointer(t,'pointermove',10,200);pointer(t,'pointerup',450,350);
	assert.equal(calls.length,2);
	assert.equal(dest.getNPages(),1,'a returned notebook receives the page');
	assert.equal(from.getNPages(),1);
	// a notebook of another group does not accept the tab
	const other=make('other',1,0,600);
	t=tab();pointer(t,'pointerdown',10,10);pointer(t,'pointermove',10,200);pointer(t,'pointerup',20,610);
	assert.equal(calls.length,3);
	assert.equal(other.getNPages(),1);
	from.destroy();dest.destroy();other.destroy();
});

test('Escape during a tab drag is a user cancel: no create-window',()=>{
	const nb=make('terminal',2);
	let created=0;nb.connect('create-window',()=>{created++;return null;});
	const tab=tabEls(nb)[0];
	pointer(tab,'pointerdown',10,10);pointer(tab,'pointermove',10,200);
	key(document.body,'Escape');
	assert.equal(document.querySelector('.vgtk-notebook-dnd'),null);
	pointer(tab,'pointerup',10,200);
	assert.equal(created,0);
	assert.equal(nb.getNPages(),2);
	nb.destroy();
});

test('GTK_NOTEBOOK_TAB reaches a dragDestSet target, which gets the page through the selection data',()=>{
	const nb=make('terminal',2);
	const target=new GtkWidget({visible:true});document.body.append(target.element);
	target.element.rect={left:600,top:0,width:100,height:100};
	const drops=[];
	dragDestSet(target,['GTK_NOTEBOOK_TAB'],drop=>{drops.push([drop.data.type,notebookTabDragPage(drop.data.value)?.getProperty('name'),drop.x,drop.y]);return true;});
	let created=0;nb.connect('create-window',()=>{created++;return null;});
	const tab=tabEls(nb)[1];
	pointer(tab,'pointerdown',70,10);pointer(tab,'pointermove',650,50);
	assert.ok(target.element.classList.contains('drop-active'));
	pointer(tab,'pointerup',650,50);
	assert.deepEqual(drops,[['GTK_NOTEBOOK_TAB','terminal1',50,50]]);
	assert.equal(created,0);
	assert.equal(target.element.classList.contains('drop-active'),false);
	assert.equal(nb.getCurrentPage(),1,'gtk_notebook_drag_end switches to the dragged page');
	nb.destroy();target.destroy();
});

test('gtk_notebook_set_action_widget: start before the tabs, end after, in a box header',()=>{
	const nb=make(undefined,1);
	const keep=new GtkButton({label:'keep',visible:true}),prefs=new GtkButton({label:'prefs',visible:true});
	nb.setActionWidget(prefs,'end');nb.setActionWidget(keep,'start');
	assert.deepEqual(header(nb).children,[keep.element,strip(nb),prefs.element]);
	assert.equal(nb.getActionWidget('start'),keep);assert.equal(nb.getActionWidget('end'),prefs);
	assert.equal(header(nb).style.display,'flex');
	assert.ok(!nb.getChildren().includes(keep),'action widgets are not pages');
	nb.setTabPos('left');
	assert.equal(header(nb).style.flexDirection,'column');
	nb.setActionWidget(undefined,'start');
	assert.equal(keep.parent,undefined);
	assert.deepEqual(header(nb).children,[strip(nb),prefs.element]);
	nb.destroy();
	assert.equal(prefs.element.isConnected,false);
});

test('scrollable: steppers appear when the tabs overflow and step the current page',()=>{
	const nb=new GtkNotebook({visible:true,scrollable:true});
	for(let i=0;i<6;i++)nb.appendPage(page('p'+i),'t'+i);
	document.body.append(nb.element);layout(nb,0,0,200);
	nb.setCurrentPage(0);
	assert.equal(strip(nb).querySelector('.g-arrow'),null);
	nb.setProperty('show-tabs',false);nb.setProperty('show-tabs',true);
	const arrows=strip(nb).children.filter(e=>e.classList.contains('g-arrow'));
	assert.deepEqual(arrows.map(a=>a.className),['g-arrow down','g-arrow up']);
	assert.equal(strip(nb).firstChild,arrows[0]);assert.equal(strip(nb).lastChild,arrows[1]);
	arrows.forEach(a=>{a.rect={left:0,top:0,width:16,height:16};});
	nb.setCurrentPage(0);
	assert.equal(arrows[0].getAttribute('aria-disabled'),'true');
	pointer(arrows[1],'pointerdown');pointer(arrows[1],'pointerup');
	assert.equal(nb.getCurrentPage(),1);
	nb.setCurrentPage(5);
	const shown=tabEls(nb).map(t=>t.style.display!=='none');
	assert.equal(shown[5],true,'the current tab is shown');
	assert.equal(shown[0],false,'tabs that do not fit are hidden');
	assert.equal(arrows[1].getAttribute('aria-disabled'),'true');
	nb.setScrollable(false);
	assert.equal(strip(nb).querySelector('.g-arrow'),null);
	assert.ok(tabEls(nb).every(t=>t.style.display!=='none'));
	nb.destroy();
});

test('gtk_notebook_drag_motion accepts the source notebook too: a drop on its pages re-inserts the tab there',()=>{
	const nb=make('terminal',3);
	const log=record(nb);
	let created=0;nb.connect('create-window',()=>{created++;return null;});
	const moving=nb.getNthPage(0),tab=tabEls(nb)[0];
	pointer(tab,'pointerdown',10,10);pointer(tab,'pointermove',10,200);pointer(tab,'pointerup',150,200);
	assert.equal(created,0);
	assert.deepEqual(log.filter(e=>e[0]!=='switch-page'),[['page-removed','terminal0',0],['page-added','terminal0',2]]);
	assert.equal(nb.pageNum(moving),2);
	nb.destroy();
});

test('gtk_notebook_real_switch_page moves focus held on the old page to the new page',()=>{
	const nb=new GtkNotebook({visible:true});
	const a=new GtkButton({label:'a',visible:true}),b=new GtkButton({label:'b',visible:true});
	nb.appendPage(a,new GtkLabel({label:'A',visible:true}));nb.appendPage(b,new GtkLabel({label:'B',visible:true}));
	document.body.append(nb.element);
	const focusA=a.element.querySelector('button')??a.element;
	focusA.focus();
	nb.setCurrentPage(1);
	const active=document.activeElement;
	assert.ok(active&&b.element.contains(active),'focus is on the new page');
	nb.dispose();nb.element.remove();
});
