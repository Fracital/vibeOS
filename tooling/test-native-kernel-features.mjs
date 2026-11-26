import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';

const source=readFileSync(new URL('../src/dom/nativeKernelFeatures.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {nativeKernelFeaturesWanted:wanted}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));

test('native kernel feature selection is opt-in and honors explicit disable',()=>{
	assert.equal(wanted(''),false);
	assert.equal(wanted('?kernel=c&native-taskmanager=0'),false);
	assert.equal(wanted('?native-kernel=1'),true);
	assert.equal(wanted('?native-all=1'),true);
	assert.equal(wanted('?native-mousepad=1'),true);
	assert.equal(wanted('?native-terminal=1'),true);
	assert.equal(wanted('?native-kernel=0&native-all=1'),false);
	assert.equal(wanted('?native-kernel=0&native-taskmanager=1'),false);
	assert.equal(wanted('?native-kernel=true'),false);
});
