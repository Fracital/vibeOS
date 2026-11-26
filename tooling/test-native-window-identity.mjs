import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=name=>readFileSync(new URL('../src/dom/'+name+'.ts',import.meta.url),'utf8');
const modules=new Map();
const sandbox={console,window:{addEventListener(){}},URL,TextEncoder,TextDecoder,Uint8Array,DataView};
const entries=new Map();
function load(name) {
	if(modules.has(name))return modules.get(name);
	const stubs={appRegistry:{applicationEntries:()=>entries},gtkWm:{},xfconf:{},nativeXsettings:{},nativeKernelFeatures:{}};
	if(Object.hasOwn(stubs,name))return stubs[name];
	if(name.endsWith('.css'))return {};
	const module={exports:{}};modules.set(name,module.exports);
	const js=ts.transpileModule(source(name),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
	vm.runInNewContext('(function(require,module,exports){'+js+'})',sandbox)(path=>load(path.replace(/^\.\//,'')),module,module.exports);
	return module.exports;
}
const {nativeGtkIcon}=load('nativeGtk');
const {nativeProgramIcon}=load('nativeSession');
const {resolveNativeWindowIdentity}=load('nativeWindowIdentity');
test('GTK demo without a desktop entry resolves the registered GTK program icon',async()=>{
	assert.equal(nativeProgramIcon('/usr/bin/gtk-client'),nativeGtkIcon);
	const result=await resolveNativeWindowIdentity({program:'/usr/bin/gtk-client'},null);
	assert.equal(result.icon,nativeGtkIcon);assert.equal(result.program,'/usr/bin/gtk-client');
	assert.equal(result.desktopId,undefined);
	assert.equal((await resolveNativeWindowIdentity({program:'unknown'},null)).icon,undefined);
});
test('explicit requested icon overrides registered icon; missing theme image retains it',async()=>{
	let calls=[];
	const session={xfconfQuery:async()=>({code:0,stdout:'Tango'}),windowIcon:async(theme,name)=>{calls.push([theme,name]);return null;}};
	const result=await resolveNativeWindowIdentity({program:'gtk-client',iconName:'gtk-demo'},session);
	assert.equal(result.icon,nativeGtkIcon);assert.deepEqual(calls,[['Tango','gtk-demo']]);
});

test('direct GTK demo keeps its registered icon despite its NoDisplay desktop entry',async()=>{
	entries.set('vibeos-gtk-client.desktop',{id:'vibeos-gtk-client.desktop',type:'Application',hidden:false,noDisplay:true,argv:['gtk-client'],icon:'gtk3-demo'});
	try {
		const session={xfconfQuery:async()=>{throw Error('must not request a hidden launcher icon');}};
		const result=await resolveNativeWindowIdentity({program:'gtk-client'},session);
		assert.equal(result.desktopId,'vibeos-gtk-client');assert.equal(result.icon,nativeGtkIcon);
	} finally { entries.clear(); }
});
