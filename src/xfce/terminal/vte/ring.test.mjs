// Compare the actual VTE wasm writable ring/row objects at each operation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Ring } from '../../../../.parity/ring-oracle/js/ring.js';
import { Cell, CellAttr } from '../../../../.parity/ring-oracle/js/cell.js';
import { appendUnichar } from '../../../../.parity/ring-oracle/js/vteunistr.js';
import { RowData } from '../../../../.parity/ring-oracle/js/vterowdata.js';

function dumpRow(r) {
	return [`${r.len}:${Number(r.attr.softWrapped)}:${r.attr.bidiFlags}:${r.nonemptyLength()}`,
		...r.cells.slice(0,r.len).map(c=>[c.c,c.attr.attr,c.attr.colors(),c.attr.hyperlinkIdx].join(','))].join(';');
}
function dump(ring) {
	const rows=[];
	for(let i=ring.delta();i<ring.next();i++) rows.push(dumpRow(ring.index(i)));
	return [[ring.delta(),ring.length(),ring.next()].join(','),...rows].join('|');
}
function runner(streams=false) {
	const ring = new Ring(streams?300:40,streams);
	ring.setVisibleRows(streams?4:40);
	const scratch = new RowData();
	const ops=[],actual=[];
	function run(op,...args) {
		const [pos,col,cp,bits,fg,bg,dc,link]=args;
		let row,prefix='';
		switch(op) {
			case 'a': ring.append(pos); break;
			case 'i': ring.insert(pos,col); break;
			case 'r': ring.remove(pos); break;
			case 's': ring.shrink(pos); break;
			case 'z': ring.resize(pos); break;
			case 'd': ring.dropScrollback(pos); break;
			case 'x': ring.reset(); break;
			case 'w': row=ring.indexWritable(pos); row.attr.softWrapped=Boolean(col); row.attr.bidiFlags=cp; break;
			case 'c': ring.indexWritable(pos).clear(); break;
			case 'y': {
				const markers=Array.from({length:col},(_,i)=>({row:args[2+i*2],col:args[3+i*2]}));
				ring.rewrap(pos,markers);
				prefix='markers='+markers.map(m=>m.row+','+m.col+';').join('')+' ';break;
			}
			case 'b':prefix='bytes='+Buffer.from(ring.writeContents()).toString('hex')+' ';break;
			case 'h': prefix='link='+ring.getHyperlinkIdx(pos==='-'?undefined:pos)+' ';break;
			case 'g': {
				const {idx,hyperlink}=ring.getHyperlinkAtPosition(pos,col,Boolean(cp));
				prefix='hover='+idx+','+(hyperlink??'-')+' ';break;
			}
			case 'u': {
				row=ring.indexWritable(pos);
				const c=appendUnichar(row.cells[col].c,cp);
				const width=row.cells[col].attr.columns();
				for(let i=0;i<width;i++)row.cells[col+i].c=c;
				break;
			}
			case 'k': ring.index(pos).copy(scratch); scratch.copy(ring.indexWritable(col)); break;
			case 'm': ring.indexWritable(pos).remove(col); break;
			case 't': ring.indexWritable(pos).shrink(col); break;
			case 'p': case 'n': case 'f': {
				const c = new Cell(cp,new CellAttr(bits));
				c.attr.setFore(fg); c.attr.setBack(bg); c.attr.setDeco(dc); c.attr.hyperlinkIdx=link;
				row=ring.indexWritable(pos);
				if(op==='p')row.append(c);
				if(op==='n')row.insert(col,c);
				if(op==='f')row.fill(c,col);
				break;
			}
			default: throw Error(op);
		}
		ops.push([op,...args].join(' ')); actual.push(prefix+dump(ring));
	}
	function verify() {
		const input = resolve('.parity/ring-oracle/input.txt');
		writeFileSync(input,ops.join('\n')+'\n');
		const r = spawnSync(process.execPath,[resolve('.parity/ring-oracle/oracle.cjs'),input,...(streams?['streams']:[])],{encoding:'utf8',maxBuffer:96*1024*1024});
		assert.equal(r.status,0,String(r.stderr));
		const expected=r.stdout.trimEnd().split('\n');
		assert.equal(actual.length,expected.length);
		for(let i=0;i<ops.length;i++) assert.equal(actual[i],expected[i],`step ${i}: ${ops[i]}`);
	}
	return {ring,run,verify};
}
test('writable ring, row operations and packed attributes vs actual VTE wasm',()=>{
	const {ring,run,verify}=runner();
	run('a',0); run('a',2); run('p',0,0,0x65,1,256,257,256,0);
	run('p',0,0,0x4e00,2|32,0x1234567,0x1ffffff,0x1234,0);
	run('p',0,0,0x4e00,1|16,256,257,256,0);
	run('f',0,10,0,1,256,4,256,0);
	run('n',0,1,0x42,1|64,7,8,256,0);
	run('m',0,2); run('w',0,1,7);
	run('k',0,1); run('t',1,5); run('c',0);
	for(let i=0;i<70;i++) { run('a',i&15); run('p',ring.next()-1,0,32+i,1,256,257,256,0); }
	run('i',ring.delta()+4,5); run('r',ring.delta()+8);
	run('z',15); run('s',8); run('d',ring.delta()+2); run('x');
	run('a',1); run('p',ring.delta(),0,0,17,256,257,256,0);
	verify();
});
test('seeded writable ring differential',()=>{
	const {ring,run,verify}=runner();
	let seed=0x31415926;
	function rand(n) {seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;}
	for(let i=0;i<400;i++){
		if(!ring.length()||rand(4)===0){run('a',rand(16));continue;}
		const p=ring.delta()+rand(ring.length()),r=ring.index(p),col=rand(r.len+1);
		const cp=rand(4)?32+rand(95):0,bits=1|rand(1<<18),fg=rand(1<<25),bg=rand(1<<25),dc=rand(1<<14);
		switch(rand(9)){
			case 0:run('p',p,0,cp,bits,fg,bg,dc,0);break;
			case 1:run('n',p,col,cp,bits,fg,bg,dc,0);break;
			case 2:run('f',p,rand(20),cp,bits,fg,bg,dc,0);break;
			case 3:if(r.len)run('m',p,rand(r.len));break;
			case 4:run('t',p,col);break;
			case 5:run('w',p,rand(2),rand(16));break;
			case 6:run('k',p,ring.delta()+rand(ring.length()));break;
			case 7:run('r',p);break;
			case 8:run('c',p);break;
		}
	}
	verify();
});
test('packed attribute accessor masks and row copy do not alias',()=>{
	const a=new CellAttr();
	a.setColumns(2);a.setBold(true);a.setUnderline(5);a.setReverse(true);a.setShellintegration(2);
	assert.equal(a.columns(),2);assert.equal(a.bold(),true);assert.equal(a.underline(),5);assert.equal(a.reverse(),true);
	assert.equal(a.shellintegration(),2);
	const r=new RowData();r.fill(new Cell(65,a),3);
	r.getWritable(1).attr.setBold(false);
	assert.equal(r.get(0).attr.bold(),true);assert.equal(r.get(2).attr.bold(),true);
	r.shrink(1);r.expand(3);assert.equal(r.get(1).attr.bold(),false);
});
test('frozen ring, combining cells, hyperlink pool, thaw and truncation vs actual VTE wasm',()=>{
	const {ring,run,verify}=runner(true);
	for(let i=0;i<70;i++){
		run('a',i&15);
		const p=ring.next()-1;
		if(i===0 || i===35)run('h','id;https://example.org');
		if(i===25 || i===55)run('h','-');
		const link=i<25 || (i>=35&&i<55)?1:0;
		run('p',p,0,0x41+i%26,1,256,257,256,link);
		run('p',p,0,0x4e00,2|32,1,2,256,link);
		run('p',p,0,0x4e00,2|32|16,1,2,256,link);
		if(i===0)run('u',p,1,0x301);
		run('f',p,5,0,1,256,257,256,0);
		run('w',p,i%3!==2?1:0,i&15);
	}
	run('g',0,0,0);run('g',0,0,1);run('g',0,1,1);run('g',70,0,1);
	run('n',4,1,0x62,1,0,257,256,0);
	run('r',2);run('s',33);run('d',12);
	run('a',7);
	run('x');run('a',0);
	verify();
});
test('reflow of hard/soft rows, multicolumn characters and marker offsets',()=>{
	const {ring,run,verify}=runner(true);
	for(let i=0;i<50;i++) {
		run('a',i%4);
		const p=ring.next()-1;
		run('p',p,0,65+i%26,1,256,257,256,0);
		run('p',p,0,0x4e00,2|32,1,2,256,0);
		run('p',p,0,0x4e00,2|32|16,1,2,256,0);
		run('p',p,0,0x65,1,256,257,256,0);
		run('w',p,i%3===0?0:1,i%4);
	}
	run('b');
	run('y',5,5,0,0,1,2,5,4,49,4,51,2);
	run('b');
	run('y',13,4,0,0,4,2,10,3,ring.next()+1,3);
	run('b');
	run('y',4,3,0,0,1,1,ring.next()-1,0);
	run('b');
	run('n',ring.delta()+1,0,0x43,1,256,257,256,0);
	run('b');
	verify();
});
