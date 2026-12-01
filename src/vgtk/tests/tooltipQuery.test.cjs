// GtkWidget tooltip-markup, has-tooltip and ::query-tooltip, and the
// GtkTooltip window (gtkwidget.c, gtktooltip.c, gtktooltipwindow.c 3.24),
// under the markupDom shim with node:test mock timers.
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {installMarkupDom,Rect}=require('./markupDom.cjs');
const document=installMarkupDom();
const {GtkButton}=require('../../../.parity/vgtk-tests/widgets/button.js');
const {GtkBox}=require('../../../.parity/vgtk-tests/widgets/box.js');
const {GtkTooltip}=require('../../../.parity/vgtk-tests/widgets/misc.js');
const {markupEscapeText}=require('../../../.parity/vgtk-tests/widgets/widget.js');

// the tooltip window measures 120x30; everything else uses its own rect
document.layout=element=>element.classList?.contains('g-tooltip')?new Rect(0,0,120,30):undefined;
const tooltipWindow=()=>document.querySelector('.g-tooltip');
const shown=()=>{const window=tooltipWindow();return Boolean(window&&!window.hidden);};
function pointer(type,widget,x,y){
	const event=new PointerEvent(type,{bubbles:true,clientX:x,clientY:y});
	widget.element.dispatchEvent(event);
}
function fixture(){
	const box=new GtkBox({visible:true});
	box.element.setRect(0,0,1024,768);
	document.body.append(box.element);
	return box;
}
// the browse mode timeout destroys the display tooltip after a hide
function settle(){pointer('pointerdown',fixture(),0,0);mock.timers.tick(1000);for(const node of [...document.body.children])node.remove();}

test('tooltip-markup sets has-tooltip and tooltip-text, and replaces the title tooltip',()=>{
	const button=new GtkButton({visible:true,'tooltip-markup':'<b>Run</b> &amp; go'});
	assert.equal(button.getProperty('has-tooltip'),true);
	assert.equal(button.getTooltipText(),'Run & go');
	assert.equal(button.element.hasAttribute('title'),false);
	button.setTooltipMarkup(null);
	assert.equal(button.getHasTooltip(),false);
	assert.equal(button.getTooltipText(),null);
	button.setTooltipText('plain <text>');
	assert.equal(button.element.title,'plain <text>');
	assert.equal(button.getTooltipMarkup(),markupEscapeText('plain <text>'));
	assert.equal(button.getHasTooltip(),false,'tooltip-text alone stays the browser title');
	button.setTooltipMarkup('<i>x</i>');
	assert.equal(button.element.hasAttribute('title'),false);
	button.setTooltipText('again');
	assert.equal(button.element.title,'again','tooltip-text switches back to the title');
});

test('has-tooltip without markup or a query-tooltip handler keeps the title (whisker category buttons)',()=>{
	const button=new GtkButton({visible:true,'tooltip-text':'Favorites'});
	button.setProperty('has-tooltip',true);
	assert.equal(button.tooltipMode(),'native');
	assert.equal(button.element.title,'Favorites');
});

test('query-tooltip shows markup and an icon after the hover timeout, a press hides it',()=>{
	mock.timers.enable({apis:['setTimeout']});
	try{
		const box=fixture();
		const button=new GtkButton({visible:true});
		button.element.setRect(100,10,40,24);
		box.add(button);
		const queries=[];
		button.setHasTooltip(true);
		button.connect('query-tooltip',(_w,x,y,keyboard,tooltip)=>{
			queries.push([x,y,keyboard]);
			tooltip.setMarkup('<b>Name</b>\nComment');
			tooltip.setIconFromGicon('icon.png','dnd');
			return true;
		});
		pointer('pointermove',button,110,20);
		assert.equal(shown(),false);
		mock.timers.tick(499);
		assert.equal(shown(),false,'HOVER_TIMEOUT is 500ms');
		mock.timers.tick(1);
		assert.equal(shown(),true);
		assert.deepEqual(queries.at(-1),[10,10,false]);
		const window=tooltipWindow();
		assert.ok(window.classList.contains('background')&&window.classList.contains('csd'));
		const bold=window.querySelector('.g-label').querySelectorAll('span').find(span=>span.style.fontWeight==='bold');
		assert.equal(bold?.textContent,'Name');
		const image=window.querySelector('.g-image');
		assert.equal(image.hidden,false);
		assert.equal(image.src,'icon.png');
		assert.equal(image.style.width,'32px','GTK_ICON_SIZE_DND');
		// below the widget allocation padded by 4px, centered on it
		assert.equal(window.style.top,(10+24+4)+'px');
		assert.equal(window.style.left,(100+20-60)+'px');
		pointer('pointerdown',button,110,20);
		assert.equal(shown(),false);
	}finally{settle();mock.timers.reset();}
});

test('a FALSE handler passes the query to the parent, whose tooltip-markup answers',()=>{
	mock.timers.enable({apis:['setTimeout']});
	try{
		const box=fixture();
		box.setTooltipMarkup('<i>box</i>');
		const button=new GtkButton({visible:true,'has-tooltip':true});
		button.element.setRect(10,10,20,20);
		box.add(button);
		button.connect('query-tooltip',()=>false);
		pointer('pointermove',button,15,15);
		mock.timers.tick(500);
		assert.equal(shown(),true);
		assert.equal(tooltipWindow().querySelector('.g-label').textContent,'box');
	}finally{settle();mock.timers.reset();}
});

test('flips above the widget when it does not fit below, and slides into the screen',()=>{
	mock.timers.enable({apis:['setTimeout']});
	try{
		const box=fixture();
		const button=new GtkButton({visible:true,'tooltip-markup':'edge'});
		button.element.setRect(1000,740,20,24);
		box.add(button);
		pointer('pointermove',button,1010,750);
		mock.timers.tick(500);
		assert.equal(tooltipWindow().style.top,(740-4-30)+'px');
		assert.equal(tooltipWindow().style.left,(1024-120)+'px');
	}finally{settle();mock.timers.reset();}
});

test('browse mode: after a hide the next widget shows within BROWSE_TIMEOUT',()=>{
	mock.timers.enable({apis:['setTimeout']});
	try{
		const box=fixture();
		const a=new GtkButton({visible:true,'tooltip-markup':'a'}),b=new GtkButton({visible:true,'tooltip-markup':'b'});
		a.element.setRect(0,0,20,20);b.element.setRect(40,0,20,20);
		box.add(a);box.add(b);
		pointer('pointermove',a,5,5);
		mock.timers.tick(500);
		assert.equal(tooltipWindow().querySelector('.g-label').textContent,'a');
		pointer('pointermove',b,45,5);
		assert.equal(shown(),false,'another widget hides the tooltip');
		pointer('pointermove',b,46,5);
		mock.timers.tick(60);
		assert.equal(shown(),true);
		assert.equal(tooltipWindow().querySelector('.g-label').textContent,'b');
		b.hide();
		assert.equal(shown(),false,'hiding the tooltip widget hides its tooltip');
	}finally{settle();mock.timers.reset();}
});

test('GtkTooltip reset, text over markup, tip area and icon setters',()=>{
	const tooltip=new GtkTooltip();
	tooltip.setMarkup('<b>m</b>');tooltip.setIconFromIconName('folder','dialog','folder.png');tooltip.setTipArea({x:1,y:2,width:3,height:4});
	assert.equal(tooltip.getProperty('icon-size'),48);
	assert.deepEqual(tooltip.getTipArea(),{x:1,y:2,width:3,height:4});
	tooltip.setText('t');
	assert.equal(tooltip.getProperty('markup'),'');
	tooltip.reset();
	assert.equal(tooltip.getProperty('text'),'');
	assert.equal(tooltip.getProperty('icon-url'),'');
	assert.equal(tooltip.getTipArea(),undefined);
	tooltip.setIconFromIconName(null,'menu','x.png');
	assert.equal(tooltip.getProperty('icon-url'),'','a NULL icon name hides the image');
});
