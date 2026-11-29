// GtkLabel attributes (gtk_label_set_attributes, PangoAttrList) and
// mnemonics (use-underline, mnemonic-widget, Alt handling), from GTK 3.24
// gtklabel.c, gtkmnemonichash.c and Pango 1.56.4 pango-attributes.c.
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./dialogsDom.cjs');
const vgtk='../../../.parity/vgtk-tests/';
const L=require(vgtk+'widgets/label.js');
const {GtkLabel,PangoAttrList,pangoAttrForegroundNew,pangoAttrWeightNew,pangoAttrStyleNew,pangoAttrUnderlineNew,PANGO_STYLE_ITALIC,PANGO_WEIGHT_BOLD,separateUlinePattern}=L;
const {GtkDialog}=require(vgtk+'widgets/window.js');
const {GtkBox}=require(vgtk+'widgets/box.js');
const {GtkButton}=require(vgtk+'widgets/button.js');
const {GtkEntry}=require(vgtk+'widgets/entry.js');
const {GtkSettings}=require(vgtk+'widgets/settings.js');

const spans=label=>label.element.querySelectorAll('span').filter(s=>s.childNodes.length===1&&s.firstChild.nodeType===3);
const styled=(label,prop)=>spans(label).map(s=>{let v='';for(let n=s;n&&n!==label.element;n=n.parentNode)if(!v&&n.style?.[prop])v=n.style[prop];return [s.textContent,v];});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const key=(target,type,init)=>target.dispatchEvent(new KeyboardEvent(type,{bubbles:true,...init}));

test('a label without attributes or underline keeps its plain text DOM',()=>{
	const label=new GtkLabel({label:'Terminal',visible:true});
	const content=label.element.firstChild;
	assert.equal(content.childNodes.length,1);
	assert.equal(content.firstChild.nodeType,3,'gtk_label_set_text leaves a single text node');
	assert.equal(label.getAttributes(),null);
	assert.equal(label.getMnemonicKeyval(),0xffffff,'canonical Appfinder GDK VoidSymbol');
});

test('terminal_screen_set_tab_label_color: a foreground attribute over the whole text',()=>{
	const label=new GtkLabel({label:'bash',visible:true});
	const attrs=new PangoAttrList();
	// pango_attr_foreground_new ((guint16) (color->red * 65535), ...)
	attrs.insert(pangoAttrForegroundNew(Math.trunc(0.8*65535),0,Math.trunc(0.2*65535)));
	label.setAttributes(attrs);
	assert.equal(label.getAttributes(),attrs);
	assert.deepEqual(styled(label,'color'),[['bash','#cc0033']]);
	assert.equal(label.getText(),'bash');
	label.setAttributes(null);
	assert.equal(label.element.firstChild.firstChild.nodeType,3,'NULL removes the attributes');
	assert.equal(label.element.firstChild.textContent,'bash');
});

test('attribute ranges are UTF-8 byte indices; weight and style apply per range',()=>{
	const label=new GtkLabel({label:'h\u00e9llo world',visible:true});
	const attrs=new PangoAttrList();
	const bold=pangoAttrWeightNew(PANGO_WEIGHT_BOLD);bold.startIndex=0;bold.endIndex=6;
	const italic=pangoAttrStyleNew(PANGO_STYLE_ITALIC);italic.startIndex=7;italic.endIndex=12;
	attrs.insert(bold);attrs.insert(italic);
	label.setAttributes(attrs);
	// the unattributed space between the ranges stays a bare text node
	assert.deepEqual(styled(label,'fontWeight'),[['h\u00e9llo','700'],['world','']]);
	assert.deepEqual(styled(label,'fontStyle'),[['h\u00e9llo',''],['world','italic']]);
	assert.equal(label.element.textContent,'h\u00e9llo world');
	// gtk_label_set_attributes with the same list relayouts it
	const red=pangoAttrForegroundNew(65535,0,0);red.startIndex=1;red.endIndex=3;
	attrs.insert(red);
	label.setAttributes(attrs);
	assert.deepEqual(styled(label,'color').filter(([,c])=>c).map(([t])=>t),['\u00e9']);
});

test('the latest started attribute of a type wins, and attributes override markup',()=>{
	const label=new GtkLabel({visible:true});
	label.setMarkup('<span foreground="#0000ff">ab</span>c');
	const attrs=new PangoAttrList();
	const green=pangoAttrForegroundNew(0,65535,0);green.startIndex=1;green.endIndex=3;
	attrs.insert(green);
	label.setAttributes(attrs);
	assert.deepEqual(styled(label,'color'),[['a','#0000ff'],['b','#00ff00'],['c','#00ff00']]);
	assert.equal(label.getText(),'abc');
});

test('pango_attr_list_insert keeps start order, insert_before goes first',()=>{
	const list=new PangoAttrList();
	const a=pangoAttrWeightNew(700);a.startIndex=5;
	const b=pangoAttrWeightNew(400);b.startIndex=0;
	const c=pangoAttrStyleNew(2);c.startIndex=0;
	list.insert(a);list.insert(b);list.insertBefore(c);
	assert.deepEqual(list.getAttributes().map(x=>[x.type,x.startIndex]),[['style',0],['weight',0],['weight',5]]);
});

test('pango_attr_list_change splits, merges and replaces attributes of the same type',()=>{
	const list=new PangoAttrList();
	const base=pangoAttrWeightNew(700);base.startIndex=0;base.endIndex=10;
	list.insert(base);
	const mid=pangoAttrWeightNew(400);mid.startIndex=3;mid.endIndex=6;
	list.change(mid);
	assert.deepEqual(list.getAttributes().map(x=>[x.value,x.startIndex,x.endIndex]),[[700,0,3],[400,3,6],[700,6,10]]);
	const same=pangoAttrWeightNew(700);same.startIndex=2;same.endIndex=8;
	list.change(same);
	assert.deepEqual(list.getAttributes().map(x=>[x.value,x.startIndex,x.endIndex]),[[700,0,10]]);
	const empty=pangoAttrUnderlineNew(1);empty.startIndex=4;empty.endIndex=4;
	list.change(empty);
	assert.equal(list.getAttributes().length,1,'an empty range is dropped');
});


test('Pango attributes retain Appfinder canonical mnemonic text and keyval',()=>{
	const label=new GtkLabel({label:'_Run',visible:true,'use-underline':true});
	const attrs=new PangoAttrList();
	attrs.insert(pangoAttrForegroundNew(65535,0,0));
	label.setAttributes(attrs);
	assert.equal(label.getText(),'Run');
	assert.equal(label.getMnemonicKeyval(),0x72);
	assert.deepEqual(styled(label,'color'),[['Run','#ff0000']]);
	label.applyMnemonicsVisible(true);
	assert.equal(label.getText(),'Run');
	assert.equal(label.getMnemonicKeyval(),0x72);
	label.setAttributes(null);
	assert.equal(label.getText(),'Run');
	assert.equal(label.getMnemonicKeyval(),0x72);
});
