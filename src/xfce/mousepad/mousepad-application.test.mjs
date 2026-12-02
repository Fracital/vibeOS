// Regression for Mousepad e9b6bebf + 231192f, action_quit.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
// vgtk sources use extensionless imports and parameter properties
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.endsWith('.ts')||!url.includes('/src/'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {MousepadApplication}=await import('./mousepad-application.ts');
const {port}=await import('./port.ts');
const {NativePortRegistry}=await import('../../vgtk/platform/nativePorts.ts');
test('quit retains close action across destruction of the last window',async()=>{
	const app=new MousepadApplication();
	const win=app.createWindow(async()=>true);
	win.addDocument(app.createDocument());
	const close=win.lookupCloseAction();
	assert.equal(await app.actionQuit(),true);
	assert.equal(win.lookupCloseAction(),null);
	assert.equal(close.getState(),true);
	assert.equal(app.windows.length,0);
});
test('quit aborts on cancellation and restores session handler',async()=>{
	let saves=0,allow=false;
	const app=new MousepadApplication(()=>saves++);
	const first=app.createWindow(async()=>true);
	first.addDocument(app.createDocument());
	const second=app.createWindow(async()=>allow);
	second.addDocument(app.createDocument());
	const third=app.createWindow(async()=>true);
	third.addDocument(app.createDocument());
	// windows are kept most recently created or focused first
	assert.equal(await app.actionQuit(),false);
	assert.equal(third.lookupCloseAction(),null);
	assert.equal(second.lookupCloseAction().getState(),false);
	assert.deepEqual(app.windows,[second,first]);
	assert.equal(app.quitting,false);assert.equal(saves,1);
	allow=true;
	assert.equal(await app.actionQuit(),true);
	assert.equal(app.windows.length,0);
});
test('mousepad execs are kernel CLI processes, on by default since train 6',()=>{
	const registry=new NativePortRegistry([port]);
	assert.equal(registry.route('',['mousepad']),'cli');
	assert.equal(registry.route('?native-mousepad=0',['mousepad']),'wasm');
	assert.equal(registry.route('?native-mousepad=1',['/usr/bin/mousepad','a.txt']),'cli');
	assert.deepEqual(registry.metadata('?native-mousepad=1')[0].cliNames,['mousepad']);
});
