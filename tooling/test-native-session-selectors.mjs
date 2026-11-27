import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const js=ts.transpileModule(read('../src/dom/nativeSessionSelectors.ts'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {forwardGlobalNativeSelectors:forward}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
test('global vgtk-text selector is forwarded without enabling any native port',()=>{
 for(const [page,expected] of [['','wm=1'],['?vgtk-text=js','wm=1&vgtk-text=js'],['?vgtk-text=wasm','wm=1&vgtk-text=wasm'],['?vgtk-text=bad&other=1','wm=1'],['?native-terminal=1&vgtk-text=js','wm=1&vgtk-text=js'],['?guest-local-time=1','wm=1&guest-local-time=1'],['?guest-local-time=0','wm=1'],['?guest-local-time=yes','wm=1'],['?native-all=1','wm=1']]){
  const query=new URLSearchParams('wm=1');
  forward(new URLSearchParams(page),query);
  assert.equal(query.toString(),expected);
 }
});
test('actual iframe query forwards global selector before port registry gating',()=>{
 const source=read('../src/dom/nativeSession.ts');
 const call=source.indexOf('forwardGlobalNativeSelectors(pageQuery,sessionQuery)');
 const gate=source.indexOf("if (pageQuery.has('native-all')");
 const iframe=source.indexOf('iframe.src = `${nativeSessionBase}${sessionEntry}?${sessionQuery}`');
 assert.ok(call>=0&&call<gate&&gate<iframe);
});

test('button paint is explicit opt-in and leaves other selectors unchanged',()=>{
 for(const [page,expected] of [['','wm=1'],['?native-button-paint=0','wm=1'],['?native-button-paint=true','wm=1'],['?native-button-paint=1','wm=1&native-button-paint=1'],['?native-terminal=1&native-button-paint=1&vgtk-text=js','wm=1&vgtk-text=js&native-button-paint=1']]){
  const query=new URLSearchParams('wm=1');
  forward(new URLSearchParams(page),query);
  assert.equal(query.toString(),expected);
 }
});

test('kernel counters default on and only exact zero opts out',()=>{
 for(const [page,expected] of [['','wm=1'],['?kernel-counters=0','wm=1&kernel-counters=0'],['?kernel-counters=true','wm=1'],['?kernel-counters=1','wm=1&kernel-counters=1']]){
  const query=new URLSearchParams('wm=1');
  forward(new URLSearchParams(page),query);
  assert.equal(query.toString(),expected);
 }
});

test('page transport and session use the same exact zero opt-out',()=>{
 assert.match(read('../src/dom/guestNetworkCounters.ts'),/get\('kernel-counters'\) !== '0'/);
 assert.match(read('../wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs'),/query.get\('kernel-counters'\)!=='0'/);
});
