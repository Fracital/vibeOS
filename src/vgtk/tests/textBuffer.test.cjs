const assert=require('node:assert/strict');
const {test}=require('node:test');
const {GtkTextBuffer,GtkTextMark}=require('../../../.parity/vgtk-tests/widgets/textBuffer.js');
test('unicode iterators, byte length, default signal ordering and gravity',()=>{
	const b=new GtkTextBuffer();
	b.setText('a😀\nβ');b.setModified(false);
	assert.equal(b.getCharCount(),4);assert.equal(b.getLineCount(),2);
	const at=b.getIterAtOffset(1),left=b.createMark('left',at,true),right=b.createMark('right',at,false);
	assert.equal(at.getChar(),'😀');assert.equal(b.getIterAtOffset(2).getLineIndex(),5);
	const old=b.getEndIter(),order=[];
	b.connect('insert-text',(_b,i,t,n)=>order.push(['before',i.getOffset(),t,n]));
	b.connect('changed',()=>order.push(['changed',b.getText()]));
	b.connect('modified-changed',()=>order.push(['modified',b.getModified()]));
	b.connect('insert-text',(_b,i)=>order.push(['after',i.getOffset()]),{after:true});
	b.insert(at,'éZ',2);
	assert.equal(b.getText(),'aé😀\nβ');
	assert.deepEqual(order,[['before',1,'é',2],['changed','aé😀\nβ'],['modified',true],['after',2]]);
	assert.equal(left.offset,1);assert.equal(right.offset,2);
	assert.throws(()=>old.getOffset(),/Invalid GtkTextIter/);
	assert.throws(()=>b.insert(b.getStartIter(),'é',1));
	b.dispose();
});
test('selection, tag range movement, nested user actions',()=>{
	const b=new GtkTextBuffer({text:'abcdef'});const tag=b.createTag('bold',{weight:700});
	b.applyTag(tag,b.getIterAtOffset(1),b.getIterAtOffset(5));
	const events=[];b.connect('begin-user-action',()=>events.push('begin'));b.connect('end-user-action',()=>events.push('end'));
	b.beginUserAction();b.beginUserAction();
	b.selectRange(b.getIterAtOffset(4),b.getIterAtOffset(2));
	assert.deepEqual(b.getSelectionBounds().map(i=>i.getOffset()),[2,4]);
	assert.equal(b.deleteSelection(true),true);
	b.endUserAction();b.endUserAction();
	assert.deepEqual(events,['begin','end']);
	assert.equal(b.getText(),'abef');assert.equal(b.getHasSelection(),false);
	assert.deepEqual(b.tagsAt(b.getIterAtOffset(2)),[tag]);
	b.removeTag(tag,b.getIterAtOffset(2),b.getIterAtOffset(3));
	assert.deepEqual(b.tagsAt(b.getIterAtOffset(2)),[]);
	b.getTagTable().remove(tag);assert.deepEqual(b.tagsAt(b.getIterAtOffset(1)),[]);
	b.dispose();
});

test('Pango paragraph delimiters preserve character and UTF-8 offsets',()=>{
	const b=new GtkTextBuffer({text:'a\r\nb\rc\u2029d\n'});
	assert.equal(b.getLineCount(),5);
	assert.deepEqual([0,1,2,3,4].map(i=>b.getIterAtLine(i).getOffset()),[0,3,5,7,9]);
	assert.equal(b.getIterAtOffset(2).getLine(),0);
	assert.equal(b.getIterAtOffset(3).getLine(),1);
	assert.equal(b.getIterAtLineOffset(2,20).getOffset(),6);
	assert.equal(b.getIterAtOffset(7).getLineIndex(),0);
	b.dispose();
});

test('GtkTextMark ownership is established before mark-set and released before mark-deleted',()=>{
	const a=new GtkTextBuffer({text:'abc'}),b=new GtkTextBuffer({text:'xyz'});
	const mark=new GtkTextMark('source',true),events=[];
	assert.equal(mark.getBuffer(),null);assert.equal(mark.getDeleted(),true);
	assert.equal(a.getInsert().getBuffer(),a);assert.equal(a.getSelectionBound().getBuffer(),a);
	a.connect('mark-set',(_buffer,iter,m)=>{if(m===mark)events.push(['set',iter.getOffset(),m.getBuffer()===a,m.getDeleted()]);});
	a.connect('mark-deleted',(_buffer,m)=>events.push(['deleted',m.getBuffer(),m.getDeleted()]));
	a.addMark(mark,a.getIterAtOffset(1));
	assert.equal(mark.getBuffer(),a);assert.equal(a.getMark('source'),mark);
	assert.throws(()=>b.addMark(mark,b.getStartIter()),/already exists/);
	assert.throws(()=>a.addMark(new GtkTextMark('source'),a.getStartIter()),/already exists/);
	assert.throws(()=>b.getIterAtMark(mark),/buffer mismatch/);
	assert.throws(()=>b.moveMark(mark,b.getStartIter()),/buffer mismatch/);
	b.deleteMark(mark);assert.equal(mark.getBuffer(),a);
	a.moveMark(mark,a.getIterAtOffset(2));
	a.deleteMark(mark);
	assert.deepEqual(events,[['set',1,true,false],['set',2,true,false],['deleted',null,true]]);
	assert.equal(a.getMark('source'),undefined);
	b.addMark(mark,b.getStartIter());
	assert.equal(mark.getBuffer(),b);assert.equal(b.getMark('source'),mark);
	a.dispose();assert.equal(mark.getBuffer(),b);
	b.dispose();assert.equal(mark.getBuffer(),null);assert.equal(mark.getDeleted(),true);
});
test('buffer disposal detaches named, unnamed and built-in marks without deletion signals',()=>{
	const b=new GtkTextBuffer({text:'abc'}),insert=b.getInsert(),bound=b.getSelectionBound();
	const mark=b.createMark('named',b.getStartIter()),anonymous=b.createMark(null,b.getEndIter());
	let deleted=0;b.connect('mark-deleted',()=>deleted++);
	b.deleteMark(insert);b.deleteMark(bound);
	assert.equal(insert.getBuffer(),b);assert.equal(bound.getBuffer(),b);
	b.dispose();b.dispose();
	assert.equal(deleted,0);
	for(const m of [insert,bound,mark,anonymous]){assert.equal(m.getBuffer(),null);assert.equal(m.getDeleted(),true);}
	assert.throws(()=>b.addMark(mark,b.getStartIter()),/disposed/);
	const next=new GtkTextBuffer();next.addMark(mark,next.getStartIter());
	assert.equal(mark.getBuffer(),next);next.dispose();
});

test('legacy GtkSourceMark getBuffer override cannot recurse or bypass mark ownership',()=>{
	// Older GtkSourceView adapters keep a separate owner while integrating
	// this API. The GTK segment state is authoritative, not virtual dispatch.
	class LegacySourceMark extends GtkTextMark{
		sourceBuffer=null;
		getBuffer(){return this.getDeleted()?null:this.sourceBuffer;}
	}
	const a=new GtkTextBuffer(),b=new GtkTextBuffer(),m=new LegacySourceMark('source');
	assert.equal(m.getBuffer(),null);
	a.addMark(m,a.getStartIter());
	assert.equal(m.getDeleted(),false);
	assert.throws(()=>b.addMark(m,b.getStartIter()),/already exists/);
	m.sourceBuffer=a;assert.equal(m.getBuffer(),a);
	a.deleteMark(m);assert.equal(m.getBuffer(),null);
	a.dispose();b.dispose();
});
