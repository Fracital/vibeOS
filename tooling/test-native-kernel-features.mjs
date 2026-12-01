import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';

const module=(path,replace=s=>s)=>{
	const source=replace(readFileSync(new URL(path,import.meta.url),'utf8'));
	return 'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64');
};
// A data: module cannot resolve relative imports; inline the defaults list.
const defaults=module('../src/vgtk/platform/nativeDefaults.ts');
const {nativeKernelFeaturesWanted:wanted}=await import(module('../src/dom/nativeKernelFeatures.ts',s=>s.replace("'../vgtk/platform/nativeDefaults'",JSON.stringify(defaults))));

test('native kernel features follow selected ports and honor explicit disable',()=>{
	// about, xfconf-query, taskmanager, terminal and panel need the kernel features and
	// are on by default (.handoff/js-ports-default-on.md).
	assert.equal(wanted(''),true);
	assert.equal(wanted('?native-all=0'),false);
	assert.equal(wanted('?native-about=0&native-xfconf-query=0&native-taskmanager=0&native-terminal=0&native-panel=0'),false);
	assert.equal(wanted('?native-about=0&native-xfconf-query=0&native-taskmanager=0&native-terminal=0'),true);
	assert.equal(wanted('?native-about=0&native-xfconf-query=0'),true);
	assert.equal(wanted('?native-about=0'),true);
	assert.equal(wanted('?kernel=c&native-taskmanager=0&native-all=0'),false);
	assert.equal(wanted('?native-kernel=1'),true);
	assert.equal(wanted('?native-all=1'),true);
	assert.equal(wanted('?native-mousepad=1'),true);
	assert.equal(wanted('?native-terminal=1'),true);
	assert.equal(wanted('?native-kernel=0&native-all=1'),false);
	assert.equal(wanted('?native-kernel=0'),false);
	assert.equal(wanted('?native-kernel=0&native-taskmanager=1'),false);
	assert.equal(wanted('?native-kernel=true&native-all=0'),false);
});
