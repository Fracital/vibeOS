import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Terminal} from '../../../../.parity/ring-oracle/js/vte.js';
import {VteScrollAdjustment} from '../../../../.parity/ring-oracle/js/scroll-adjustment.js';
class Adjustment{
	p=new Map(); f;
	getValue(){return this.p.get('value')??0;}
	setValue(v){const old=this.getValue();this.p.set('value',Math.max(0,Math.min(v,(this.p.get('upper')??0)-(this.p.get('page-size')??0))));if(old!==this.getValue())this.f?.();}
	setProperty(k,v){this.p.set(k,v);this.setValue(this.getValue());}
	connect(_name,f){this.f=f;return 1;}
	disconnect(){this.f=undefined;}
}
test('VTE normalized adjustment follows ring delta, output, resize and scroll input',()=>{
	let binding;
	const t=new Terminal(10,4,20,{changed:()=>binding?.sync()}),a=new Adjustment();
	binding=new VteScrollAdjustment(t,a);
	assert.equal(a.p.get('upper'),4);assert.equal(a.p.get('page-size'),4);
	t.feed(new TextEncoder().encode(Array.from({length:35},(_,i)=>i+'\r\n').join('')));
	assert.ok(t.screen.rowData.delta()>0);
	assert.equal(a.getValue(),t.screen.insertDelta-t.screen.rowData.delta());
	assert.equal(a.p.get('upper'),t.screen.insertDelta+4-t.screen.rowData.delta());
	a.setValue(0);assert.equal(t.screen.scrollDelta,t.screen.rowData.delta());
	a.setValue(2.5);assert.equal(t.screen.scrollDelta,t.screen.rowData.delta()+2.5);
	t.setSize(10,6);
	assert.equal(a.p.get('page-size'),6);assert.equal(a.p.get('page-increment'),6);
	assert.equal(a.p.get('step-increment'),1);
	assert.equal(a.getValue(),t.screen.scrollDelta-t.screen.rowData.delta());
	binding.dispose();const scroll=t.screen.scrollDelta;a.setValue(0);assert.equal(t.screen.scrollDelta,scroll);
});
