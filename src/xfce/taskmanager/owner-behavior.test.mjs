import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {contextMenuItems,priorityItems,signalConfirmation,signalIntentAllowed,clearsSelection,operationFailure,liveCommandLine,yesResponse} from './process-actions.ts';
import {ScrollStick} from './scroll-stick.ts';
import {searchEqual,findProcessPath} from './process-tree-view.ts';
import {prettyCmdline} from './cmdline.ts';
import {roundedFloat,floatPercent} from './float-format.ts';
test('upstream context menu item order, stop state, Ctrl+C and five priorities',()=>{
 const menu=contextMenuItems(false);
 assert.deepEqual(menu.map(i=>i.label),['Stop','Terminate','Kill','Priority','Copy command line']);
 assert.equal(contextMenuItems(true)[0].signal,'continue');
 assert.deepEqual(priorityItems.map(i=>i.nice),[15,5,0,-5,-15]);
 assert.equal(menu[4].accelerator,'Ctrl+C');
});
test('confirm kill always, optional terminate, never STOP/CONT, menu-only terminate clears selection',()=>{
 assert.equal(yesResponse,-8);
 assert.equal(signalConfirmation(23,'kill',false).text,'Are you sure you want to send the kill signal to the PID 23?');
 for(const signal of ['kill','terminate']){
  for(const result of [undefined,false,-9,-6,-4,'true',1])assert.equal(signalIntentAllowed(signal,true,result),false);
  assert.equal(signalIntentAllowed(signal,true,true),true);
 }
 assert.equal(signalIntentAllowed('kill',false,false),false);
 assert.equal(signalIntentAllowed('terminate',false,false),true);
 assert.equal(signalConfirmation(23,'stop',true),undefined);
 assert.equal(signalConfirmation(23,'continue',true),undefined);
 assert.equal(clearsSelection('terminate',true),true);
 assert.equal(clearsSelection('terminate',false),false);
 assert.equal(clearsSelection('kill',true),false);
 assert.equal(operationFailure('signal',23).title,'Error sending signal');
 assert.match(operationFailure('priority',23).text,/priority to the PID 23/);
});
test('copy retains raw command, rejects removed rows; search and highlight use visible model order',()=>{
 const rows=new Map([[1,{pid:2,cpuStr:'-',cmdline:'old',command:'old'}],[2,{pid:2,cpuStr:'0%',cmdline:'/usr/bin/Foo arg',command:'Foo arg'}]]);
 assert.equal(liveCommandLine(rows,1),undefined);
 assert.equal(liveCommandLine(rows,2),'/usr/bin/Foo arg');
 assert.equal(liveCommandLine(rows,99),undefined);
 assert.equal(searchEqual(rows.get(2),'OO A'),false);
 assert.equal(searchEqual({command:'Ä'},'ä'),true);
 assert.deepEqual(findProcessPath(rows,new Map([['0',1],['2.1',2]]),2),[2,1]);
 assert.equal(findProcessPath(rows,new Map([['0',1]]),2),undefined);
});
test('stick/unstick follows adjustment, scroll directions and cursor end path',()=>{
 const s=new ScrollStick();assert.equal(s.adjustmentChanged(6),0);
 s.input(-1);s.input(0);assert.equal(s.isStuck,true);s.input(1);
 assert.equal(s.adjustmentChanged(6),6);assert.equal(s.adjustmentChanged(0),0);assert.equal(s.isStuck,true);
 s.cursorChanged([1,0],[1,1]);assert.equal(s.isStuck,true);
 s.cursorChanged([1,1],[1,1]);assert.equal(s.isStuck,false);
 s.adjustmentChanged(0);s.input();assert.equal(s.isStuck,false);
});
test('pretty_cmdline matches pinned GLib 2.86.0 byte oracle, including invalid and adjacent UTF-8',()=>{
 const cases=JSON.parse(fs.readFileSync(new URL('./parity-widgets/cmdline-oracle.json',import.meta.url),'utf8'));
 assert.equal(cases.length,519);
 for(const [input,expected] of cases)assert.equal(Buffer.from(prettyCmdline(Buffer.from(input,'hex'),'',true)).toString('hex'),expected,input);
 assert.equal(prettyCmdline('C:\\bin\\test arg','test',false),'test arg');
});
test('gfloat printf nearest-even precision and percentages',()=>{
 assert.deepEqual([.5,1.5,2.5,3.5].map(n=>roundedFloat(n,false)),['0','2','2','4']);
 assert.equal(roundedFloat(12.345,true),'12.35');assert.equal(roundedFloat(1.125,true),'1.12');
 assert.equal(floatPercent(0,0),0);assert.equal(floatPercent(1,3),Math.fround(100/3));
});

import {interfaceOptions,columnOptions,settingsActions,aboutInfo,refreshRateId,refreshRateValue} from './settings-ui.ts';
test('settings UI retains upstream options, actions, metadata and refresh binding',()=>{
 assert.deepEqual(interfaceOptions.map(x=>x[0]),['show-all-processes','full-command-line','process-tree','show-legend','more-precision']);
 assert.equal(columnOptions.length,11);assert.deepEqual(settingsActions.map(a=>[a.label,a.icon,a.response]),[['Help','help-browser',1],['About','help-about',2],['Close','window-close-symbolic',-7]]);
 assert.equal(aboutInfo.version,'1.6.0');assert.match(aboutInfo.copyright,/2005-2025/);assert.equal(aboutInfo.authors.length,23);
 assert.equal(refreshRateId(750),'750');assert.equal(refreshRateId(333),undefined);
 assert.equal(refreshRateValue('2000'),2000);assert.equal(refreshRateValue(null),undefined);assert.equal(refreshRateValue('333'),undefined);
});
