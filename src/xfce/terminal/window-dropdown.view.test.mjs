// terminal-window-dropdown.c geometry of window-dropdown.view.ts: size and
// position from the monitor and the percentages, the animation steps, the
// grid size, the startup-id timestamp and the toggle-focus decision.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './dialogs.test-env.mjs';
installDom();
const m=await import('./window-dropdown.view.ts');

const monitor={id:'m0',x:0,y:0,width:1920,height:1080,workarea:{x:0,y:26,width:1920,height:1054},scale:1,primary:true};
const second={...monitor,id:'m1',x:1920,width:1280,height:1024,primary:false};
const rel={width:0.80,height:0.50,position:0.50,positionVertical:0};

test('the default drop-down is 80% x 50% centered at the top of the active monitor',()=>{
	const g=m.dropdownShowGeometry(monitor,rel,false,0,false,m.ANIMATION_DIR_NONE,0);
	assert.deepEqual(g,{width:1536,height:540,vboxHeight:540,x:192,y:0,animate:false});
	const right=m.dropdownShowGeometry(second,{...rel,width:0.33,position:1,positionVertical:1},false,0,true,0,0);
	// gint truncation of 1280 * 0.33 = 422.4
	assert.deepEqual([right.width,right.x,right.y],[422,1920+858,1024-512]);
	assert.equal(m.dropdownShowGeometry(monitor,rel,true,0,false,0,0).width,1920,'fullscreen uses the monitor');
});

test('animation: collapsed start, pick up an aborted hide, steps of height * 50 / time',()=>{
	assert.deepEqual(m.dropdownShowGeometry(monitor,rel,false,200,false,0,0).vboxHeight,0);
	const g=m.dropdownShowGeometry(monitor,rel,false,200,true,m.ANIMATION_DIR_UP,300);
	assert.equal(g.vboxHeight,300);assert.equal(g.animate,true);
	assert.equal(m.dropdownShowGeometry(monitor,rel,false,200,true,m.ANIMATION_DIR_NONE,300).animate,false);
	const step=m.dropdownAnimationStep(monitor,rel,false,200);
	assert.deepEqual(step,{width:1536,height:540,step:135});
	assert.equal(m.dropdownAnimationStep(monitor,rel,false,500000).step,1,'at least one pixel');
	let h=0,frames=0,more=true;
	while(more){({height:h,more}=m.dropdownAnimateDown(h,step));frames++;}
	assert.equal(h,540);assert.equal(frames,4);
	assert.equal(m.dropdownAnimateUp(300,135,100),165);
	assert.equal(m.dropdownAnimateUp(150,135,100),undefined,'below notebook + bars: hide');
	assert.equal(m.ANIMATION_FPS,50);
});

test('monitor selection follows the active monitor, an empty monitor is no geometry',()=>{
	assert.equal(m.activeMonitorNumber([monitor,second],'m1'),1);
	assert.equal(m.activeMonitorNumber([monitor,second],undefined),0);
	assert.deepEqual(m.dropdownMonitorGeometry([monitor,second],1),{x:1920,y:0,width:1280,height:1024});
	assert.equal(m.dropdownMonitorGeometry([{...monitor,width:0}],0),undefined);
	assert.equal(m.dropdownMonitorGeometry([],0),undefined);
});

test('terminal_window_dropdown_get_size: grid from the monitor share minus padding and the vbox',()=>{
	const size=m.dropdownGridSize(monitor,rel,{charWidth:8,charHeight:17,xpad:2,ypad:2},30);
	// (1536 - 4) / 8 = 191.5, (540 - 32) / 17 = 29.88
	assert.deepEqual(size,{columns:191,rows:29});
	assert.deepEqual(m.dropdownGridSize({x:0,y:0,width:10,height:10},rel,{charWidth:8,charHeight:17,xpad:2,ypad:2},30),{columns:1,rows:1});
});

test('startup id timestamps: the number after the last _TIME, else GDK_CURRENT_TIME',()=>{
	assert.equal(m.dropdownGetTimestamp('xfce4-terminal-123-host-_TIME4567'),4567);
	assert.equal(m.dropdownGetTimestamp('a_TIME1_TIME0x10'),16);
	assert.equal(m.dropdownGetTimestamp('a_TIMEabc'),0);
	assert.equal(m.dropdownGetTimestamp(null),0);
	assert.equal(m.dropdownGetTimestamp('x_TIME99999999999'),0,'ERANGE');
});

test('toggle: hide unless toggle-focus and the focus was lost more than 0.1 s ago',()=>{
	assert.equal(m.dropdownToggleHides(false,5,10),true);
	assert.equal(m.dropdownToggleHides(true,0,10),true);
	assert.equal(m.dropdownToggleHides(true,1000000,1050000),true);
	assert.equal(m.dropdownToggleHides(true,1000000,1200000),false);
	assert.deepEqual([...m.dropdownProperties],['dropdown-width','dropdown-height','dropdown-position','dropdown-position-vertical','dropdown-opacity',
		'dropdown-status-icon','dropdown-keep-above','dropdown-animation-time','dropdown-always-show-tabs','dropdown-show-borders']);
});
