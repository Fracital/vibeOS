// Source-derived tests for the shared libxfce4ui editor. No stale .parity JS.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const Module=require('node:module');
const ts=require('typescript');

const source=(path,imports={})=>{
	const name=resolve(__dirname,path);
	const target=new Module(name,module);
	target.filename=name;
	target.require=id=>{
		if(Object.hasOwn(imports,id))return imports[id];
		throw Error('Unmocked source-derived dependency '+id+' in '+path);
	};
	target._compile(ts.transpileModule(readFileSync(name,'utf8'),{
		fileName:name,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
	}).outputText,name);
	return target.exports;
};

class Widget {
	constructor(props={}){this.props=props;this.children=[];this.callbacks=new Map();}
	packStart(w){this.children.push(w);}
	packEnd(w){this.children.push(w);}
	add(w){this.children.push(w);}
	attach(w){this.children.push(w);}
	show(){}
	getChildren(){return this.children;}
	setMarkup(text){this.props.markup=text;}
	setProperty(name,value){this.props[name]=value;}
	getProperty(name){return this.props[name];}
	addCssClass(name){this.props.cssClass=name;}
	setImage(w){this.children.push(w);}
	connect(name,callback){this.callbacks.set(name,callback);}
	click(){this.callbacks.get('clicked')?.();}
}
class GtkBox extends Widget {}
class GtkFrame extends Widget {}
class GtkScrolledWindow extends Widget {}
class GtkGrid extends Widget {}
class GtkLabel extends Widget {}
class GtkButton extends Widget {}
class GtkImage extends Widget {}

const keys=source('../../../vgtk/widgets/gdkKeysyms.ts');
const accel=source('../../../vgtk/widgets/gtkAccelerator.ts',{'./gdkKeysyms.ts':keys});
class XfceShortcutDialog {
	constructor(provider,action,command,options){this.options=options;}
	run(){return Promise.resolve(-6);}
	getShortcut(){return undefined;}
}
const editor=source('../xfce-shortcuts-editor.ts',{
	'../../vgtk/widgets/box':{GtkBox},
	'../../vgtk/widgets/misc':{GtkFrame},
	'../../vgtk/widgets/scrolledWindow':{GtkScrolledWindow},
	'../../vgtk/widgets/grid':{GtkGrid},
	'../../vgtk/widgets/label':{GtkLabel},
	'../../vgtk/widgets/mnemonic':{separateUlinePattern:label=>({text:label.replace(/(?<!_)_(?!_)/g,''),pattern:''})},
	'../../vgtk/widgets/button':{GtkButton},
	'../../vgtk/widgets/image':{GtkImage},
	'../../vgtk/widgets/gtkAccelerator':accel,
	'./xfce-shortcut-dialog.view':{XfceShortcutDialog},
	'./xfce-dialogs.view':{xfceMessageDialogNew(){throw Error('unexpected dialog');},runXfceMessageDialog(){throw Error('unexpected dialog');}},
	'./xfce-dialogs':{GTK_RESPONSE_OK:-5},
	'./xfce-shortcuts':{warningDialogSpec(){throw Error('unexpected warning');}},
});
const descendants=(root,type)=>{
	const found=[];
	const visit=w=>{if(w instanceof type)found.push(w);for(const child of w.getChildren())visit(child);};
	visit(root);return found;
};

const entries=[
	{accelPath:'<Actions>/test/open',menuItemLabelText:'Open _File',defaultAccelerator:'<Primary>o',hasCallback:true},
	{accelPath:'<Actions>/test/close',menuItemLabelText:'_Close',defaultAccelerator:'<Primary>w',hasCallback:true},
	{accelPath:'<Actions>/test/no-callback',menuItemLabelText:'Other',defaultAccelerator:'',hasCallback:false},
];

test('source-derived simpleAccelMap preserves GtkAccelMap change and callback semantics',()=>{
	const changed=[];
	const map=editor.simpleAccelMap([{path:'a',accel:'<Primary>o'},{path:'a',accel:'F11'}],(path,name)=>changed.push([path,name]));
	assert.deepEqual(map.lookupEntry('a'),{key:0x6f,mods:4});
	assert.equal(map.changeEntry('a',0x6f,4,true),false);
	assert.equal(map.entries.get('a').changed,true);
	assert.equal(map.changeEntry('a',0,0,true),true);
	assert.deepEqual(changed,[['a','']]);
	assert.equal(map.changeEntry('b',0xffc8,0,true),true);
	assert.deepEqual(changed.at(-1),['b','F11']);
	const rows=[];map.foreachUnfiltered((...r)=>rows.push(r));
	assert.deepEqual(rows,[['a',0,0,true],['b',0xffc8,0,true]]);
});

test('source-derived editor renders only actionable rows and clears and resets shortcuts',async()=>{
	const map=editor.simpleAccelMap(entries.map(e=>({path:e.accelPath,accel:e.defaultAccelerator})));
	const view=new editor.XfceShortcutsEditor([{sectionName:'Main',entries}],map);
	const labels=descendants(view,GtkLabel);
	assert.ok(labels.some(l=>l.getProperty('markup')==='<b>Main</b>'));
	assert.ok(labels.some(l=>l.getProperty('tooltip-text')==='Open File'));
	assert.ok(!labels.some(l=>l.getProperty('label')==='Other'));
	const buttons=descendants(view,GtkButton);
	assert.equal(buttons.filter(b=>b.getProperty('tooltip-text')==='The current shortcut. Click to edit...').length,2);
	const clear=buttons.find(b=>b.getProperty('tooltip-text')==='Clear the shortcut');
	const current=buttons.find(b=>b.getProperty('tooltip-text')==='The current shortcut. Click to edit...');
	assert.equal(current.getProperty('label'),'Ctrl+O');
	clear.click();
	assert.equal(current.getProperty('label'),'...');
	assert.deepEqual(map.lookupEntry(entries[0].accelPath),{key:0,mods:0});
	const restore=buttons.find(b=>b.getProperty('tooltip-text')==='Restore the default shortcut');
	restore.click();
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(current.getProperty('label'),'Ctrl+O');
	assert.deepEqual(map.lookupEntry(entries[0].accelPath),{key:0x6f,mods:4});
});

test('source-derived editor awaits an accel map that answers asynchronously (a worker-side GtkAccelMap)',async()=>{
	const inner=editor.simpleAccelMap(entries.map(e=>({path:e.accelPath,accel:e.defaultAccelerator})));
	const calls=[];
	const later=value=>new Promise(resolve=>setImmediate(()=>resolve(value)));
	const map={
		lookupEntry:path=>inner.lookupEntry(path),
		foreachUnfiltered:async func=>{calls.push('foreach');await later();inner.foreachUnfiltered(func);},
		changeEntry:async(...args)=>{calls.push('change');return later(inner.changeEntry(...args));},
	};
	const icons=[];
	const view=new editor.XfceShortcutsEditor([{sectionName:'Main',entries}],map,{iconSource:(name,size)=>{icons.push([name,size]);return 'url:'+name;}});
	assert.deepEqual(icons.slice(0,2),[['edit-clear',16],['edit-undo',16]]);
	assert.equal(descendants(view,GtkImage)[0].getProperty('src'),'url:edit-clear');
	const buttons=descendants(view,GtkButton);
	const current=buttons.find(b=>b.getProperty('tooltip-text')==='The current shortcut. Click to edit...');
	buttons.find(b=>b.getProperty('tooltip-text')==='Clear the shortcut').click();
	assert.equal(current.getProperty('label'),'Ctrl+O');
	await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(current.getProperty('label'),'...');
	buttons.find(b=>b.getProperty('tooltip-text')==='Restore the default shortcut').click();
	await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(current.getProperty('label'),'Ctrl+O');
	assert.deepEqual(calls,['change','foreach','change']);
});
