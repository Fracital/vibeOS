const {test}=require('node:test');
const assert=require('node:assert/strict');
const drag=require('../../../.parity/vgtk-tests/widgets/drag.js');
const cursor=require('../../../.parity/vgtk-tests/widgets/cursor.js');

// The smallest GtkWidget and DOM surface the external drag source touches.
function fakeWidget(){
	const listeners=new Map(),signals=new Map(),appended=[];
	const document={
		createElement:tag=>({tag,style:{},remove(){this.removed=true;}}),
		body:{append:node=>appended.push(node)},
	};
	const element={draggable:false,style:{},ownerDocument:document,
		addEventListener:(type,callback,options)=>{listeners.set(type,callback);options?.signal?.addEventListener('abort',()=>listeners.delete(type));}};
	let id=0;
	const widget={element,sensitive:true,
		getProperty:name=>name==='sensitive'?widget.sensitive:undefined,
		connect:(name,callback)=>{signals.set(name,callback);return ++id;},disconnect:()=>{},
		emit:(name,...args)=>signals.get(name)?.(widget,...args)};
	return {widget,element,listeners,appended};
}
function fakeTransfer(){
	const data=new Map();
	return {data,image:undefined,effectAllowed:'uninitialized',dropEffect:'none',
		clearData(){data.clear();},setData(type,value){data.set(type,value);},
		setDragImage(node,x,y){this.image={node,x,y};}};
}

test('gtk_selection_data_set_uris writes CRLF terminated ASCII only for text/uri-list',()=>{
	const uris=new drag.GtkSelectionData('text/uri-list');
	assert.equal(uris.setUris(['file:///usr/share/applications/a.desktop','file:///b%20c.desktop']),true);
	assert.equal(uris.getData(),'file:///usr/share/applications/a.desktop\r\nfile:///b%20c.desktop\r\n');
	assert.equal(uris.getDataType(),'text/uri-list');
	const empty=new drag.GtkSelectionData('text/uri-list');
	assert.equal(empty.setUris([]),true);assert.equal(empty.getData(),'');
	assert.equal(new drag.GtkSelectionData('text/uri-list').setUris(['file:///é']),false);
	assert.equal(new drag.GtkSelectionData('text/plain').setUris(['file:///a']),false);
	const text=new drag.GtkSelectionData('text/plain');
	assert.equal(text.setText('x'),true);assert.equal(text.getData(),'x');
	assert.equal(new drag.GtkSelectionData('text/uri-list').setText('x'),false);
});

test('gtk_drag_source_set runs drag-begin then drag-data-get per target and fills the HTML5 drag',()=>{
	const {widget,element,listeners,appended}=fakeWidget();
	const order=[];
	drag.dragSourceSet(widget,[{target:'text/uri-list',flags:0,info:7}],['copy']);
	assert.equal(element.draggable,true);
	widget.connect('drag-begin',(_,context)=>{order.push('begin');assert.deepEqual(context.listTargets(),['text/uri-list']);drag.dragSetIconSurface(context,{url:'blob:icon',width:48,height:48});});
	widget.connect('drag-data-get',(_,context,data,info)=>{order.push('get:'+info);data.setUris(['file:///a.desktop']);});
	const transfer=fakeTransfer();transfer.data.set('text/html','<img>');
	listeners.get('dragstart')({target:element,dataTransfer:transfer,timeStamp:12.5,preventDefault(){throw Error('refused');}});
	assert.deepEqual(order,['begin','get:7']);
	assert.deepEqual([...transfer.data],[['text/uri-list','file:///a.desktop\r\n'],['text/plain','file:///a.desktop']]);
	assert.equal(transfer.effectAllowed,'copy');
	assert.equal(transfer.image.x,0);assert.equal(transfer.image.y,0);
	assert.equal(transfer.image.node.src,'blob:icon');assert.equal(transfer.image.node.style.width,'48px');
	assert.equal(appended[0],transfer.image.node);
	const ends=[];
	widget.connect('drag-failed',()=>ends.push('failed'));
	widget.connect('drag-end',(_,context)=>ends.push('end:'+context.getSelectedAction()));
	transfer.dropEffect='copy';
	listeners.get('dragend')({target:element,dataTransfer:transfer});
	assert.deepEqual(ends,['end:copy']);
});

test('drag icons: icon name at GTK_ICON_SIZE_DND, default text-x-generic hotspot, nested draggables',()=>{
	const {widget,element,listeners}=fakeWidget();
	drag.dragSourceSet(widget,['text/uri-list'],['copy','move']);
	let named=true;
	widget.connect('drag-begin',(_,context)=>{if(named)drag.dragSetIconName(context,'dialog-error-symbolic',0,0,'blob:error');});
	const transfer=fakeTransfer();
	listeners.get('dragstart')({target:element,dataTransfer:transfer,timeStamp:0,preventDefault(){}});
	assert.equal(transfer.image.node.src,'blob:error');assert.equal(transfer.image.node.style.height,'32px');
	assert.equal(transfer.effectAllowed,'copyMove');
	// no handler set data, so nothing is offered
	assert.equal(transfer.data.size,0);
	named=false;
	const plain=fakeTransfer();
	listeners.get('dragstart')({target:element,dataTransfer:plain,timeStamp:0,preventDefault(){}});
	assert.equal(plain.image.node.tag,'div');assert.equal(plain.image.x,-2);assert.equal(plain.image.y,-2);
	// a column header inside the view starts its own drag
	const header={closest:()=>({})};
	const nested=fakeTransfer();
	listeners.get('dragstart')({target:header,dataTransfer:nested,timeStamp:0,preventDefault(){}});
	assert.equal(nested.image,undefined);
	assert.equal(nested.effectAllowed,'uninitialized');
	const ends=[];widget.connect('drag-failed',(_,__,result)=>ends.push(result));widget.connect('drag-end',()=>ends.push('end'));
	listeners.get('dragend')({target:element,dataTransfer:{dropEffect:'none'}});
	assert.deepEqual(ends,['error','end']);
});

test('an insensitive source refuses the drag',()=>{
	const {widget,element,listeners}=fakeWidget();
	drag.dragSourceSet(widget,['text/uri-list'],['copy']);
	widget.sensitive=false;
	let refused=false;
	listeners.get('dragstart')({target:element,dataTransfer:fakeTransfer(),timeStamp:0,preventDefault(){refused=true;}});
	assert.equal(refused,true);
});

test('GdkCursor types map to the CSS names the cursor themes alias them to',()=>{
	const hand=cursor.GdkCursor.newForDisplay('hand2');
	assert.equal(hand.name,'pointer');assert.equal(hand.getCursorType(),'hand2');
	assert.equal(cursor.GdkCursor.newForDisplay('xterm').name,'text');
	assert.equal(cursor.GdkCursor.newForDisplay('left-ptr').name,'default');
	assert.equal(cursor.GdkCursor.newFromName('grab').getCursorType(),'cursor-is-pixmap');
	const widget={element:{style:{cursor:''}}};
	cursor.gdkWindowSetCursor(widget,hand);
	assert.equal(widget.element.style.cursor,'pointer');assert.equal(cursor.gdkWindowGetCursor(widget),hand);
	cursor.gdkWindowSetCursor(widget,null);
	assert.equal(widget.element.style.cursor,'');assert.equal(cursor.gdkWindowGetCursor(widget),undefined);
});
