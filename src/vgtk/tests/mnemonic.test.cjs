const {test}=require('node:test');
const assert=require('node:assert/strict');
const m=require('../../../.parity/vgtk-tests/widgets/mnemonic.js');
const {GtkLabel}=require('../../../.parity/vgtk-tests/widgets/label.js');
const {GtkToggleButton}=require('../../../.parity/vgtk-tests/widgets/toggleButton.js');
const {GtkMenu,GtkMenuItem}=require('../../../.parity/vgtk-tests/widgets/menu.js');

const kv=c=>c.codePointAt(0);

test('separate_uline_pattern: text, pattern and first keyval',()=>{
	assert.deepEqual(m.separateUlinePattern('La_unch'),{text:'Launch',pattern:'  _   ',keyval:kv('u')});
	assert.deepEqual(m.separateUlinePattern('_Preferences'),{text:'Preferences',pattern:'_          ',keyval:kv('p')});
	// "__" is a literal "_" with no underline
	assert.deepEqual(m.separateUlinePattern('a__b'),{text:'a_b',pattern:'   ',keyval:m.GDK_KEY_VoidSymbol});
	// a trailing marker is dropped, unlike pango markup
	assert.deepEqual(m.separateUlinePattern('New_'),{text:'New',pattern:'   ',keyval:m.GDK_KEY_VoidSymbol});
	// every marked character is underlined, the first one is the key
	assert.deepEqual(m.separateUlinePattern('_A _B'),{text:'A B',pattern:'_ _',keyval:kv('a')});
	assert.equal(m.separateUlinePattern('Ite_m icon size:').text,'Item icon size:');
	assert.equal(m.separateUlinePattern('_Ölfilter').keyval,kv('ö'));
	// non-Latin-1 characters map to unicode keyvals
	assert.equal(m.separateUlinePattern('_Файл').keyval,0x01000000|kv('ф'));
	assert.equal(m.separateUlinePattern('').keyval,m.GDK_KEY_VoidSymbol);
});

test('pattern and markup mnemonics produce PANGO_UNDERLINE_LOW spans',()=>{
	assert.equal(m.ulinePatternMarkup('Launch','  _   '),'La<span underline="low">u</span>nch');
	assert.equal(m.ulinePatternMarkup('a<b','_ _'),'<span underline="low">a</span>&lt;<span underline="low">b</span>');
	assert.deepEqual(m.markupMnemonic('<b>_Bold</b> x',true),{markup:'<b><span underline="low">B</span>old</b> x',keyval:kv('b')});
	assert.deepEqual(m.markupMnemonic('<b>_Bold</b> x',false),{markup:'<b>Bold</b> x',keyval:kv('b')});
	// an entity is one accel character; "__" is a literal marker
	assert.deepEqual(m.markupMnemonic('Save &amp; _&amp;',true),{markup:'Save &amp; <span underline="low">&amp;</span>',keyval:kv('&')});
	assert.deepEqual(m.markupMnemonic('a__b',true),{markup:'a_b',keyval:m.GDK_KEY_VoidSymbol});
	// pango keeps a marker that ends a text chunk
	assert.deepEqual(m.markupMnemonic('New_',true),{markup:'New_',keyval:m.GDK_KEY_VoidSymbol});
	assert.deepEqual(m.markupMnemonic('x_<i>y</i>',true),{markup:'x_<i>y</i>',keyval:m.GDK_KEY_VoidSymbol});
	assert.equal(m.markupMnemonic("<span foreground_alpha='50%'>_Go</span>",false).markup,"<span foreground_alpha='50%'>Go</span>");
});

test('gtk_label_recalculate display: underlines only while shown',()=>{
	const d=m.labelMnemonicDisplay;
	assert.deepEqual(d('La_unch',false,true,false),{markup:false,text:'Launch',keyval:kv('u')});
	assert.deepEqual(d('La_unch',false,true,true),{markup:true,text:'La<span underline="low">u</span>nch',keyval:kv('u')});
	// shown, but nothing to underline: stays plain text
	assert.deepEqual(d('a__b <c>',false,true,true),{markup:false,text:'a_b <c>',keyval:m.GDK_KEY_VoidSymbol});
	// without use-underline the label is untouched and has no keyval
	assert.deepEqual(d('La_unch',false,false,true),{markup:false,text:'La_unch',keyval:m.GDK_KEY_VoidSymbol});
	assert.deepEqual(d('<b>x_y</b>',true,false,true),{markup:true,text:'<b>x_y</b>',keyval:m.GDK_KEY_VoidSymbol});
	assert.deepEqual(d('<b>_Go</b>',true,true,false),{markup:true,text:'<b>Go</b>',keyval:kv('g')});
});

test('keyval case folding and DOM key events',()=>{
	assert.equal(m.keyvalToLower(kv('A')),kv('a'));
	assert.equal(m.keyvalToLower(0xc4),0xe4);
	assert.equal(m.keyvalToLower(0xff0d),0xff0d);
	assert.equal(m.keyvalToUnicode(0x01000444),0x444);
	assert.deepEqual(m.keyEventKeyvals({key:'U',code:'KeyU'}),[kv('u')]);
	// macOS Option changes event.key; event.code gives the letter back
	assert.deepEqual(m.keyEventKeyvals({key:'¨',code:'KeyU'}),[0xa8,kv('u')]);
	assert.deepEqual(m.keyEventKeyvals({key:'Enter',code:'Enter'}),[]);
	assert.deepEqual(m.keyEventKeyvals({key:'1',code:'Digit1'}),[kv('1')]);
	const mods=e=>m.keyEventModifiers({shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,...e});
	assert.equal(mods({altKey:true}),m.GDK_MOD1_MASK);
	assert.equal(mods({altKey:true,shiftKey:true})&m.defaultModMask,m.GDK_MOD1_MASK|m.GDK_SHIFT_MASK);
	assert.equal(mods({ctrlKey:true,metaKey:true}),m.GDK_CONTROL_MASK|m.GDK_SUPER_MASK);
});

test('gtk_main_do_event Alt handling and the MNEMONICS_DELAY timeout',()=>{
	const e=(type,key,extra={})=>({type,key,shiftKey:false,ctrlKey:false,metaKey:false,...extra});
	assert.equal(m.altMnemonicsTransition(e('keydown','Alt')),'schedule');
	assert.equal(m.altMnemonicsTransition(e('keyup','Alt')),'hide');
	assert.equal(m.altMnemonicsTransition(e('keydown','Alt',{ctrlKey:true})),undefined);
	assert.equal(m.altMnemonicsTransition(e('keydown','a')),undefined);
	const pending=[];
	const timers={set:(callback,ms)=>{pending.push({callback,ms});return pending.length;},clear:id=>{pending[id-1].cleared=true;}};
	const timeout=new m.MnemonicsDisplayTimeout(timers);
	let shown=0;
	timeout.schedule(()=>shown++);
	// _gtk_window_schedule_mnemonics_visible keeps the first timeout
	timeout.schedule(()=>shown+=10);
	assert.equal(pending.length,1);assert.equal(pending[0].ms,300);assert.ok(timeout.pending);
	pending[0].callback();
	assert.equal(shown,1);assert.ok(!timeout.pending);
	timeout.schedule(()=>shown++);
	timeout.cancel();
	assert.ok(pending[1].cleared);assert.ok(!timeout.pending);
});

test('mnemonic hash: first usable target, overload flag and round robin',()=>{
	const hash=new m.MnemonicHash();
	const calls=[];
	const activate=(target,cycling)=>{calls.push([target,cycling]);return true;};
	const usable=new Set(['a','b','c']);
	hash.add(kv('x'),'a');hash.add(kv('x'),'b');hash.add(kv('x'),'a');
	assert.deepEqual(hash.lookup(kv('x')),['a','b']);
	assert.equal(hash.activate(kv('y'),t=>usable.has(t),activate),false);
	assert.ok(hash.activate(kv('x'),t=>usable.has(t),activate));
	assert.ok(hash.activate(kv('x'),t=>usable.has(t),activate));
	assert.ok(hash.activate(kv('x'),t=>usable.has(t),activate));
	assert.deepEqual(calls,[['a',true],['b',true],['a',true]]);
	// an unmapped or insensitive target neither wins nor overloads
	usable.delete('b');calls.length=0;
	hash.activate(kv('x'),t=>usable.has(t),activate);
	assert.deepEqual(calls,[['a',false]]);
	usable.clear();
	assert.equal(hash.activate(kv('x'),t=>usable.has(t),activate),false);
	hash.remove(kv('x'),'a');hash.remove(kv('x'),'b');
	assert.deepEqual(hash.keyvals(),[]);
});

test('label sync keeps cycling order and follows keyval changes',()=>{
	const hash=new m.MnemonicHash(),registered=new Map();
	m.syncMnemonicLabels(hash,registered,[{target:'one',keyval:1},{target:'two',keyval:1},{target:'three',keyval:2}]);
	hash.activate(1,()=>true,()=>true);
	assert.deepEqual(hash.lookup(1),['two','one']);
	m.syncMnemonicLabels(hash,registered,[{target:'one',keyval:1},{target:'two',keyval:3},{target:'four',keyval:1}]);
	assert.deepEqual(hash.lookup(1),['one','four']);
	assert.deepEqual(hash.lookup(2),[]);
	assert.deepEqual(hash.lookup(3),['two']);
	assert.deepEqual([...registered],[['one',1],['two',3],['four',1]]);
});

// Widgets without a DOM: the dispatch only reads properties, the parent
// chain, element.tabIndex and the CSS node name.
class Fake{
	constructor(node,props={},parent){
		this.element={tabIndex:-1,classList:{contains:name=>name==='g-'+node}};
		this.props={sensitive:true,visible:true,...props};this.parent=parent;this.log=[];this.handlers=[];
	}
	getProperty(name){return this.props[name];}
	emit(name,...args){let result;for(const h of this.handlers)if(h.name===name)result=h.callback(this,...args);return result;}
	connect(name,callback){this.handlers.push({name,callback});}
	grabFocus(){this.log.push('focus');}
}
class FakeEntry extends Fake{grabFocus(){this.log.push('entry-focus');}}
class FakeButton extends Fake{
	constructor(...args){super(...args);this.element.tabIndex=0;}
	activate(){this.log.push('activate');}
}

test('gtk_widget_mnemonic_activate and the real handler',()=>{
	const button=new FakeButton('button');
	assert.ok(m.widgetMnemonicActivate(button,false));
	assert.ok(m.widgetMnemonicActivate(button,true));
	assert.deepEqual(button.log,['activate','focus']);
	// an inner focus node (a grabFocus override) makes the widget focusable
	const entry=new FakeEntry('entry');
	assert.ok(m.widgetCanFocus(entry));
	m.widgetMnemonicActivate(entry,false);
	assert.deepEqual(entry.log,['entry-focus']);
	assert.ok(!m.widgetCanFocus(new Fake('box')));
	assert.ok(!m.widgetCanFocus(new FakeEntry('entry',{'can-focus':false})));
	// insensitive (here through an ancestor) swallows the key
	const off=new FakeButton('button',{},new Fake('box',{sensitive:false}));
	assert.ok(m.widgetMnemonicActivate(off,false));
	assert.deepEqual(off.log,[]);
	// a mnemonic-activate handler returning true skips the class handler
	const tab=new FakeButton('button');
	tab.connect('mnemonic-activate',(_,cycling)=>{tab.log.push('switch '+cycling);return true;});
	m.widgetMnemonicActivate(tab,false);
	assert.deepEqual(tab.log,['switch false']);
	// a class override wins over the real handler
	const own=new FakeButton('button');own.mnemonicActivate=cycling=>{own.log.push('own '+cycling);return true;};
	m.widgetMnemonicActivate(own,true);
	assert.deepEqual(own.log,['own true']);
});

test('gtk_label_mnemonic_activate finds the target',()=>{
	const activate=GtkLabel.prototype.mnemonicActivate;
	const label=(parent,target)=>({parent,getMnemonicWidget:()=>target});
	// mnemonic-widget first
	const entry=new FakeEntry('entry');
	assert.ok(activate.call(label(new Fake('grid'),entry),false));
	assert.deepEqual(entry.log,['entry-focus']);
	// otherwise the first focusable or activatable ancestor
	const button=new FakeButton('button');
	activate.call(label(new Fake('box',{},button)),false);
	assert.deepEqual(button.log,['activate']);
	// a menu item through its content box
	const item=new Fake('menuitem');item.mnemonicActivate=cycling=>{item.log.push('item '+cycling);return true;};
	activate.call(label(new Fake('box',{},item)),true);
	assert.deepEqual(item.log,['item true']);
	// a notebook page child takes it; a tab label (parent notebook) does not
	const notebook=new Fake('notebook');
	const page=new Fake('box',{},notebook);
	activate.call(label(new Fake('grid',{},page)),false);
	assert.deepEqual(page.log,[]);
	assert.equal(activate.call(label(notebook),false),false);
	assert.equal(activate.call(label(new Fake('box')),false),false);
});

test('toggle and menu item mnemonic_activate overrides',()=>{
	const toggle=new FakeButton('button');
	GtkToggleButton.prototype.mnemonicActivate.call(toggle,false);
	GtkToggleButton.prototype.mnemonicActivate.call(toggle,true);
	assert.deepEqual(toggle.log,['focus','activate','focus']);
	const menu=Object.create(GtkMenu.prototype);
	const selected=[];
	menu.getProperty=name=>name==='visible';
	menu.selectItem=item=>selected.push(item);
	const item={parent:menu,log:[],activate(){this.log.push('activate');},openSubmenu(keyboard){this.log.push('submenu '+keyboard);}};
	GtkMenuItem.prototype.mnemonicActivate.call(item,true);
	assert.deepEqual(selected,[item]);
	assert.ok(menu.getKeyboardMode());
	GtkMenuItem.prototype.mnemonicActivate.call(item,false);
	assert.deepEqual(item.log,['activate']);
	item.submenu={};
	GtkMenuItem.prototype.mnemonicActivate.call(item,false);
	assert.deepEqual(item.log,['activate','submenu true']);
});
