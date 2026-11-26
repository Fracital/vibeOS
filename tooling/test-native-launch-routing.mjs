import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const module={exports:{}};
const source=readFileSync(new URL('../src/dom/nativeLaunchRouting.ts',import.meta.url),'utf8');
vm.runInNewContext('(function(module,exports){'+ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText+'})')(module,module.exports);
const {dispatchSessionAction,launchPreferredApplication}=module.exports;
const normalize=x=>JSON.parse(JSON.stringify(x));
test('session actions route CLI to actual kernel spawn and never to singleton GUI launch',async()=>{
 const calls=[],argv=Object.freeze(['xfce4-session-logout','--logout']);
 await dispatchSessionAction(argv,()=> 'cli',args=>{calls.push(['spawn',args]);return {pid:42};},async()=>assert.fail('GUI launch'));
 assert.deepEqual(normalize(calls),[['spawn',['xfce4-session-logout','--logout']]]);
});
test('session action GUI fallback preserves success, failure and rejected spawn',async()=>{
 const argv=['xfce4-session-logout'],calls=[];
 await dispatchSessionAction(argv,()=> 'gui',()=>assert.fail('spawn'),async args=>{calls.push(args);return true;});
 assert.deepEqual(normalize(calls),[argv]);
 await assert.rejects(dispatchSessionAction(argv,()=> 'gui',()=>assert.fail('spawn'),async()=>false),/dispatch failed/);
 await assert.rejects(dispatchSessionAction(argv,()=> 'cli',()=>{throw Error('spawn failed');},async()=>assert.fail('GUI launch')),/spawn failed/);
});
test('preferred terminal respects native port and working directory without spawning wasm',async()=>{
 const argv=['xfce4-terminal','--working-directory','/home/user/project'],calls=[];
 const session={replacesNative:name=>name==='xfce4-terminal',launchNative:async(args,env)=>{calls.push([args,env]);return true;},spawn:()=>assert.fail('fallback spawn')};
 await launchPreferredApplication(session,argv,'/home/user/project');
 assert.deepEqual(normalize(calls),[[argv,{PWD:'/home/user/project'}]]);
});
test('preferred app falls back only when native route absent or declines',async()=>{
 const calls=[],argv=['thunar','/tmp'];
 const spawn=(args,options)=>{calls.push([args,options]);return {pid:7};};
 await launchPreferredApplication({spawn},argv,'/tmp');
 await launchPreferredApplication({spawn,replacesNative:()=>true,launchNative:async()=>false},argv,'/tmp');
 assert.deepEqual(normalize(calls),[[argv,{cwd:'/tmp',nativeOnly:true}],[argv,{cwd:'/tmp',nativeOnly:true}]]);
 await assert.rejects(launchPreferredApplication({spawn:()=>assert.fail('fallback'),replacesNative:()=>true,launchNative:async()=>{throw Error('native failed');}},argv,'/tmp'),/native failed/);
});
