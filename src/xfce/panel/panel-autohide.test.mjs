import { test } from 'node:test';
import assert from 'node:assert/strict';
import {PanelAutohide,AutohideState,hiddenAllocation,slideDelta} from './panel-autohide.js';
import {PanelWindow,AutohideBehavior,SnapPosition} from './panel-window.js';
function setup(behavior,speed=0){
	const panel=new PanelWindow();panel.area={x:0,y:0,width:1000,height:700};panel.alloc={x:400,y:674,width:200,height:26};
	panel.snapPosition=SnapPosition.SC;panel.autohideBehavior=behavior;
	let t=0,counter=0;const pending=new Map(),states=[],opacity=[];
	const timers={schedule(fn,delay){const id=++counter;pending.set(id,{fn,time:t+delay});return id;},cancel(id){pending.delete(id);}};
	const advance=ms=>{const end=t+ms;for(;;){const next=[...pending].sort((a,b)=>a[1].time-b[1].time)[0];if(!next||next[1].time>end)break;pending.delete(next[0]);t=next[1].time;next[1].fn();}t=end;};
	const hide=new PanelAutohide(panel,(state,offset)=>states.push([state,offset]),enter=>opacity.push(enter),timers,speed);
	return {panel,hide,advance,states,opacity,pending};
}
test('always autohide uses delayed popdown and cancelable popup',()=>{
	const {panel,hide,advance}=setup(AutohideBehavior.Always);
	hide.setBehavior();assert.equal(hide.state,AutohideState.PopdownSlow);
	advance(1399);assert.equal(hide.state,AutohideState.PopdownSlow);
	advance(1);assert.equal(hide.state,AutohideState.Hidden);
	assert.deepEqual(hiddenAllocation(panel),{x:400,y:697,width:200,height:3});
	hide.hiddenEnter();advance(224);hide.hiddenLeave();advance(1);assert.equal(hide.state,AutohideState.Hidden);
	hide.hiddenEnter();advance(225);assert.equal(hide.state,AutohideState.Visible);
	hide.enter();hide.leave();advance(1400);assert.equal(hide.state,AutohideState.Hidden);
	hide.dispose();
});
test('autohide freeze/thaw nesting and intelligent overlap',()=>{
	const {hide,advance}=setup(AutohideBehavior.Intelligently);
	hide.setBehavior();hide.activeWindowChanged({x:0,y:0,width:1000,height:700});
	assert.equal(hide.state,AutohideState.Popdown);
	hide.freeze();hide.freeze();advance(1000);assert.equal(hide.state,AutohideState.Visible);
	hide.thaw();advance(1000);assert.equal(hide.state,AutohideState.Visible);
	hide.thaw();advance(350);assert.equal(hide.state,AutohideState.Hidden);
	hide.activeWindowChanged({x:0,y:0,width:1000,height:650});assert.equal(hide.state,AutohideState.Visible);
	hide.dispose();
});
test('cubic ease-out uses original integer arithmetic and directional snap',()=>{
	const {panel,hide,advance,states}=setup(AutohideBehavior.Always,25);
	assert.deepEqual(slideDelta(panel,6,25),{x:0,y:5});
	hide.setBehavior();advance(1400);assert.deepEqual(states.at(-1),[AutohideState.Hidden,{x:0,y:0}]);
	advance(1000);assert.deepEqual(states.at(-1),[AutohideState.Hidden,undefined]);
	hide.dispose();
});
