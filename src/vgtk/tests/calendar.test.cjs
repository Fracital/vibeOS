const assert=require('node:assert/strict');
const {test}=require('node:test');
const {calendarGrid}=require('../../../.parity/vgtk-tests/widgets/calendar.js');
test('calendar always shows six weeks, leap February and month rollover',()=>{
	const leap=calendarGrid(2024,1,1);
	assert.equal(leap.length,42);
	assert.deepEqual(leap[0],{year:2024,month:0,day:29,current:false});
	assert.equal(leap.filter(d=>d.current).length,29);
	assert.deepEqual(leap.at(-1),{year:2024,month:2,day:10,current:false});
	assert.equal(calendarGrid(2025,1).filter(d=>d.current).length,28);
	assert.equal(calendarGrid(2000,1).filter(d=>d.current).length,29);
	assert.equal(calendarGrid(1900,1).filter(d=>d.current).length,28);
});
