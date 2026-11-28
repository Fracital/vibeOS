// xfce4-screenshooter 1.11.1, lib/screenshooter-capture-x11.c.
// GPL-2.0-or-later. X11 grab/draw calls are mapped to a page-owned overlay.
export interface Rectangle {x:number;y:number;width:number;height:number}
const ANCHOR_UNSET=0,ANCHOR_NONE=1,ANCHOR_TOP=2,ANCHOR_LEFT=4;
export interface RubberBandData {
	leftPressed:boolean;rubberBanding:boolean;x:number;y:number;cancelled:boolean;
	moveRectangle:boolean;anchor:number;rectangle:Rectangle;
}
export function rubberBandData():RubberBandData{return {leftPressed:false,rubberBanding:false,x:0,y:0,cancelled:false,moveRectangle:false,anchor:ANCHOR_UNSET,rectangle:{x:0,y:0,width:0,height:0}};}
export function cbKeyPressed(key:string,rb:RubberBandData):boolean{
	if(key==='Escape'){rb.cancelled=true;return true;}
	if(rb.leftPressed&&key==='Control'){rb.moveRectangle=true;return true;}
	return false;
}
export function cbKeyReleased(key:string,rb:RubberBandData):boolean{
	if(rb.leftPressed&&key==='Control'){rb.moveRectangle=false;rb.anchor=ANCHOR_UNSET;return true;}
	return false;
}
export function cbDraw(ctx:CanvasRenderingContext2D,width:number,height:number,rb:RubberBandData):void{
	ctx.clearRect(0,0,width,height);
	ctx.fillStyle='rgba(0,0,0,0.4)';ctx.fillRect(0,0,width,height);
	if(rb.rubberBanding){const r=rb.rectangle;ctx.clearRect(r.x,r.y,r.width,r.height);}
}
export function cbButtonPressed(button:number,x:number,y:number,rb:RubberBandData):boolean{
	if(button!==1)return false;
	rb.leftPressed=true;rb.x=x;rb.y=y;return true;
}
export function cbButtonReleased(button:number,rb:RubberBandData):boolean{
	if(button!==1)return false;
	if(rb.rubberBanding)return true;
	rb.leftPressed=rb.rubberBanding=false;return false;
}
export function sizeWindowGetOffset(digits:number,digitWidth:number,lineHeight:number,x:number,y:number,monitor:Rectangle):{x:number;y:number}{
	let xOffset=-2,yOffset=-4;
	const textWidth=Math.trunc((digits+0.75)*digitWidth);
	const paddedHeight=Math.trunc(lineHeight*1.1);
	if(x-monitor.x>monitor.width-textWidth)xOffset-=textWidth;
	if(y-monitor.y>monitor.height-paddedHeight)yOffset-=paddedHeight;
	return {x:xOffset,y:yOffset};
}
export function cbMotionNotify(x:number,y:number,rb:RubberBandData):string|null{
	if(!rb.leftPressed)return null;
	rb.rubberBanding=true;
	const r=rb.rectangle;
	if(rb.moveRectangle){
		if(rb.anchor===ANCHOR_UNSET){rb.anchor=ANCHOR_NONE|(x<rb.x?ANCHOR_LEFT:0)|(y<rb.y?ANCHOR_TOP:0);}
		if(rb.anchor&ANCHOR_LEFT){r.x=x;rb.x=x+r.width;}else rb.x=r.x=x-r.width;
		if(rb.anchor&ANCHOR_TOP){r.y=y;rb.y=y+r.height;}else rb.y=r.y=y-r.height;
	}else{
		r.x=Math.min(rb.x,x);r.y=Math.min(rb.y,y);
		r.width=Math.abs(rb.x-x)+1;r.height=Math.abs(rb.y-y)+1;
	}
	return (r.width+Math.min(0,r.x))+' x '+(r.height+Math.min(0,r.y));
}
export function clipRectangle(r:Rectangle,width:number,height:number):Rectangle{
	const x=Math.max(0,r.x),y=Math.max(0,r.y);
	return {x,y,width:Math.max(0,Math.min(width,r.x+r.width)-x),height:Math.max(0,Math.min(height,r.y+r.height)-y)};
}
export async function captureRectangleScreenshot<T>(r:Rectangle,width:number,height:number,delay:number,showMouse:boolean,sleep:(ms:number)=>Promise<void>,capture:(rect:Rectangle,showMouse:boolean)=>Promise<T>):Promise<T|null>{
	const clipped=clipRectangle(r,width,height);
	if(!clipped.width||!clipped.height)return null;
	await sleep(delay===0?200:delay*1000);
	return capture(clipped,showMouse);
}
// cb_size_window_draw: the popup background is fully transparent (CAIRO_OPERATOR_SOURCE).
export function cbSizeWindowDraw(size:HTMLElement):void{size.style.background='transparent';}
// create_size_window: undecorated 100x50 popup, with the upstream label margins.
export function createSizeWindow(doc:Document):HTMLDivElement{
	const size=doc.createElement('div');
	Object.assign(size.style,{position:'absolute',width:'100px',height:'50px',padding:'6px',fontFamily:'monospace',color:'#fff',textShadow:'1px 1px 0 black',pointerEvents:'none',zIndex:'2147483647',boxSizing:'border-box'});
	cbSizeWindowDraw(size);return size;
}
export interface RegionGrabHost {grabKeyboard():()=>void;grabPointer?():()=>void}
// try_grab: gdk_seat_grab up to six times, 100 ms apart, because a global
// hotkey leaves xfsettingsd's grab in place for a moment. The returned host
// hands the held grab to the rubber band window.
export async function tryGrab(host:RegionGrabHost,sleep:(ms:number)=>Promise<void>):Promise<RegionGrabHost|null>{
	let release:(()=>void)|undefined;
	for(let attempts=0;;){
		try{release=host.grabKeyboard();}catch{release=undefined;}
		if(++attempts>5||release)break;
		await sleep(100);
	}
	if(!release)return null;
	let held:(()=>void)|undefined=release;
	return {grabKeyboard(){if(!held)return host.grabKeyboard();const taken=held;held=undefined;return taken;},grabPointer:host.grabPointer?.bind(host)};
}
export function getRectangleScreenshotComposited(root:HTMLElement,host:RegionGrabHost,signal?:AbortSignal):Promise<Rectangle|null>{
	const doc=root.ownerDocument,view=doc.defaultView!;
	const rb=rubberBandData(),bounds=root.getBoundingClientRect();
	const canvas=doc.createElement('canvas'),size=createSizeWindow(doc);
	const scale=view.devicePixelRatio||1;
	canvas.width=Math.round(bounds.width*scale);canvas.height=Math.round(bounds.height*scale);
	Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%',zIndex:'2147483647',cursor:'crosshair',touchAction:'none'});
	canvas.tabIndex=-1;
	const ctx=canvas.getContext('2d')!;ctx.scale(scale,scale);
	return new Promise((resolve,reject)=>{
		if(signal?.aborted){resolve(null);return;}
		const abort=new AbortController(),previous=doc.activeElement as HTMLElement|null;
		let releaseKeyboard:(()=>void)|undefined,releasePointer:(()=>void)|undefined,finished=false;
		const cleanup=()=>{
			abort.abort();canvas.remove();size.remove();
			try{releasePointer?.();}finally{releaseKeyboard?.();previous?.focus({preventScroll:true});}
		};
		const finish=(rect:Rectangle|null)=>{if(finished)return;finished=true;cleanup();resolve(rect);};
		const options={capture:true,signal:abort.signal};
		const point=(e:PointerEvent)=>({x:Math.trunc(e.clientX-bounds.x),y:Math.trunc(e.clientY-bounds.y)});
		const consume=(e:Event)=>{e.preventDefault();e.stopImmediatePropagation();};
		try{
			releaseKeyboard=host.grabKeyboard();releasePointer=host.grabPointer?.();
			root.append(canvas,size);canvas.focus({preventScroll:true});
			cbDraw(ctx,bounds.width,bounds.height,rb);
			canvas.addEventListener('pointerdown',e=>{consume(e);const p=point(e);if(cbButtonPressed(e.button+1,p.x,p.y,rb))canvas.setPointerCapture(e.pointerId);},options);
			canvas.addEventListener('pointermove',e=>{consume(e);const p=point(e);const text=cbMotionNotify(p.x,p.y,rb);if(text!==null){
				cbDraw(ctx,bounds.width,bounds.height,rb);size.textContent=text;
				const font=view.getComputedStyle(size);ctx.font=font.fontSize+' '+font.fontFamily;
				const digitWidth=Math.ceil(ctx.measureText('0').width),lineHeight=Math.ceil(parseFloat(font.lineHeight)||parseFloat(font.fontSize)*1.2);
				const offset=sizeWindowGetOffset(text.length,digitWidth,lineHeight,p.x,p.y,{x:0,y:0,width:bounds.width,height:bounds.height});
				size.style.left=(p.x+offset.x)+'px';size.style.top=(p.y+offset.y)+'px';
			}},options);
			canvas.addEventListener('pointerup',e=>{consume(e);if(cbButtonReleased(e.button+1,rb))finish({...rb.rectangle});},options);
			canvas.addEventListener('pointercancel',()=>finish(null),options);
			canvas.addEventListener('contextmenu',consume,options);
			view.addEventListener('keydown',e=>{consume(e);cbKeyPressed(e.key,rb);if(rb.cancelled)finish(null);},options);
			view.addEventListener('keyup',e=>{consume(e);cbKeyReleased(e.key,rb);},options);
			view.addEventListener('blur',()=>finish(null),options);
			signal?.addEventListener('abort',()=>finish(null),{once:true,signal:abort.signal});
		}catch(error){cleanup();reject(error);}
	});
}
