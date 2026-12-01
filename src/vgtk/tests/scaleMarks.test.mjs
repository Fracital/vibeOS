// widgets/scale.ts gtk_scale_add_mark / gtk_scale_clear_marks and the
// GtkRange mark behaviour (stop values, snapping, apply_marks)
import {installDom} from './vgtk.test-env.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
installDom();
const {GtkScale,scaleMarkPositions,scaleSnapToMarks,scaleApplyMarks,scaleRangeAllocation}=await import('../widgets/scale.ts');

const classes=n=>n.className.split(/\s+/).filter(Boolean);
test('gtk_scale_add_mark builds marks.top/marks.bottom > mark > indicator (+ label) nodes in value order',()=>{
	const scale=new GtkScale({min:0,max:100});
	for(const v of [50,0,100,25,75])scale.addMark(v,'bottom',null);
	assert.deepEqual(scale.getMarks().map(m=>m.value),[0,25,50,75,100]);
	const marks=scale.element.querySelectorAll('div').filter(n=>classes(n).includes('g-marks'));
	assert.equal(marks.length,1);
	assert.deepEqual(classes(marks[0]),['g-marks','bottom']);
	assert.equal(marks[0].children.length,5);
	assert.deepEqual(classes(marks[0].children[0].children[0]),['g-indicator']);
	assert.ok(scale.element.classList.contains('marks-after'));
	assert.ok(!scale.element.classList.contains('marks-before'));
	// the marks node follows the contents node for marks after the scale
	assert.equal(scale.contents.nextSibling,marks[0]);
});
test('GTK_POS_LEFT and GTK_POS_TOP marks go before the scale, label node before the indicator',()=>{
	const scale=new GtkScale({min:0,max:10});
	scale.addMark(5,'left','<b>five</b>');
	scale.addMark(2,'right','two');
	assert.deepEqual(scale.getMarks(),[{value:2,position:'bottom',markup:'two'},{value:5,position:'top',markup:'<b>five</b>'}]);
	const top=scale.contents.previousSibling;
	assert.deepEqual(classes(top),['g-marks','top']);
	assert.deepEqual(top.children[0].children.map(n=>classes(n)[0]),['g-label','g-indicator']);
	assert.equal(top.children[0].children[0].textContent,'five');
	const bottom=scale.contents.nextSibling;
	assert.deepEqual(bottom.children[0].children.map(n=>classes(n)[0]),['g-indicator','g-label']);
	assert.ok(scale.element.classList.contains('marks-before')&&scale.element.classList.contains('marks-after'));
});
test('gtk_scale_clear_marks removes the marks nodes, style classes and stop values',()=>{
	const scale=new GtkScale({min:0,max:100,value:20});
	scale.addMark(50,'top');scale.clearMarks();
	assert.deepEqual(scale.getMarks(),[]);
	assert.ok(!scale.element.classList.contains('marks-before'));
	assert.equal(scale.element.querySelectorAll('div').filter(n=>classes(n).includes('g-marks')).length,0);
});
test('gtk_scale_allocate_marks centres marks, keeps min_sep 4 and clamps at 0',()=>{
	const m=(stop,size=10,position='bottom')=>({stop,size,position});
	assert.deepEqual(scaleMarkPositions([m(20),m(60)],200),[15,55]);
	// too close: the second is pushed after the first plus min_sep, the first
	// stops 4px before the next stop
	assert.deepEqual(scaleMarkPositions([m(20),m(24)],200),[10,24]);
	assert.deepEqual(scaleMarkPositions([m(2)],200),[0]);
	// the last mark stays min_sep inside the allocation
	assert.deepEqual(scaleMarkPositions([m(198)],200),[186]);
	// marks on the other side do not constrain each other
	assert.deepEqual(scaleMarkPositions([m(20,10,'top'),m(22,10,'bottom')],200),[15,17]);
});
test('update_slider_position snaps to a mark within MARK_SNAP_LENGTH pixels, apply_marks stops steps at marks',()=>{
	// 1 value unit per pixel: snap when within 12 of a mark and the current value is within 3
	assert.equal(scaleSnapToMarks(58,59,48,[50]),50);
	assert.equal(scaleSnapToMarks(63,64,48,[50]),63);
	assert.equal(scaleSnapToMarks(58,59,40,[50]),58);
	assert.equal(scaleApplyMarks(20,30,[25,50]),25);
	assert.equal(scaleApplyMarks(25,35,[25,50]),35);
	assert.equal(scaleApplyMarks(60,40,[25,50]),50);
});
test('gtk_scale_get_range_border reserves the marks on the cross axis',()=>{
	const min={width:4,height:4},value={width:0,height:0};
	assert.deepEqual(scaleRangeAllocation({width:100,height:30},min,value,'right',false,{before:0,after:10}),{x:0,y:8,width:100,height:4});
	assert.deepEqual(scaleRangeAllocation({width:100,height:30},min,value,'right',false,{before:10,after:0}),{x:0,y:18,width:100,height:4});
});
