// gtktextdisplay.c and gtkstylecontext.c: draw the Pango insertion stem
// in the text window at the layout cursor, not at a browser line box.
// gtktextview.c: TextView has a distinct focus/pending blink schedule.
import {measurePangoTextCursor} from '../theme/paintText';
import type {TextRectangle} from '../theme/textRasterizer';
import {insertionStem} from './entryCaret';

export interface TextViewCursorModel {
 text:string;
 byteIndex:number;
 cursorVisible:boolean;
 editable:boolean;
 insertEditable:boolean;
 selected:boolean;
 composing:boolean;
 wrap:string;
 readonlyLeftMargin:number;
 readonlyRightMargin:number;
 // The unported GtkTextLayout tagged/paragraph layout must not pretend
 // that an unstyled Pango layout locates a styled insertion position.
 plainLayout:boolean;
}
const pixels=(units:number)=>Math.floor((units+512)/1024);
export function textViewCursorStem(cursor:TextRectangle,aspect:number,rtl:boolean){
 const height=pixels(cursor.height),width=insertionStem(height,aspect);
 const half=Math.trunc(width/2);
 return {x:pixels(cursor.x)-(rtl?width-half:half),y:pixels(cursor.y),width,height};
}
export function textViewBlinkDelay(period:number,phase:'initial'|'pending'|'hidden'|'visible'):number{
 return Math.trunc(period*(phase==='pending'?3:phase==='visible'?2:1)/3);
}
export class TextViewCaret {
 private readonly stem:HTMLElement;
 private readonly abort=new AbortController();
 private readonly observer:ResizeObserver;
 private timer?:ReturnType<typeof setTimeout>;
 private frame=0;
 private visible=true;
 private supported=false;
 private elapsed=0;
 private cache?:{key:string;rect:{x:number;y:number;width:number;height:number}};
 constructor(private readonly root:HTMLElement,private readonly text:HTMLElement,private readonly model:()=>TextViewCursorModel){
  const doc=root.ownerDocument;
  this.stem=doc.createElement('span');this.stem.className='vgtk-textview-caret';this.stem.hidden=true;this.stem.setAttribute('aria-hidden','true');
  Object.assign(this.stem.style,{position:'absolute',pointerEvents:'none',zIndex:'2',margin:'0',padding:'0',border:'0'});
  if(!root.style.position&&['','static'].includes(getComputedStyle(root).position))root.style.position='relative';
  root.append(this.stem);
  const signal=this.abort.signal;
  text.addEventListener('focus',()=>this.reset(false),{signal});
  text.addEventListener('blur',()=>this.stop(),{signal});
  for(const event of ['keydown','pointerdown','input','compositionend'])text.addEventListener(event,()=>this.pend(),{signal});
  text.addEventListener('compositionstart',()=>this.stop(),{signal});
  doc.addEventListener('selectionchange',()=>this.schedule(),{signal});
  doc.addEventListener('vgtk:theme-changed',()=>{this.cache=undefined;this.reset(false);},{signal});
  doc.defaultView?.addEventListener('focus',()=>this.reset(false),{signal});
  doc.defaultView?.addEventListener('blur',()=>this.stop(),{signal});
  this.observer=new ResizeObserver(()=>this.schedule());this.observer.observe(root);this.observer.observe(text);
 }
 private number(css:CSSStyleDeclaration,name:string,fallback:number):number{
  const n=parseFloat(css.getPropertyValue('--vgtk-'+name));return Number.isFinite(n)?n:fallback;
 }
 private focused():boolean{
  const doc=this.text.ownerDocument;
  return this.text.isConnected&&doc.hasFocus()&&doc.activeElement===this.text&&this.text.getClientRects().length>0&&!this.root.closest('.backdrop')&&!this.root.hasAttribute('inert');
 }
 private enabled(model:TextViewCursorModel,css:CSSStyleDeclaration):boolean{
  return (model.cursorVisible||this.number(css,'keynav-use-caret',0)!==0)&&this.focused()&&!model.selected&&!model.composing;
 }
 private geometry(model:TextViewCursorModel,css:CSSStyleDeclaration){
  if(!model.plainLayout)return;
  const px=(v:string)=>parseFloat(v)||0;
  const width=Math.max(1,Math.floor(this.text.clientWidth-px(css.paddingLeft)-px(css.paddingRight)-model.readonlyLeftMargin-model.readonlyRightMargin));
  const rtl=css.direction==='rtl',wrap=model.wrap!=='none';
  const alignment=css.textAlign==='center'?1:css.textAlign==='right'||rtl&&css.textAlign!=='left'?2:0;
  const aspect=this.number(css,'cursor-aspect-ratio',0.04);
  const key=JSON.stringify([model.text,model.byteIndex,model.wrap,width,css.fontFamily,css.fontSize,css.fontWeight,css.fontStyle,css.direction,alignment,aspect]);
  if(this.cache?.key!==key){
   const result=measurePangoTextCursor(this.text,model.text,model.byteIndex,{width:wrap?width:-1,wrap:model.wrap==='char'?1:model.wrap==='word'?0:2,alignment});
   if(!result)return;
   const r=textViewCursorStem(result.cursor.strong,aspect,rtl);
   if(!wrap&&alignment!==0){const remaining=width-result.metrics.logical.width;r.x+=alignment===1?Math.floor(remaining/2):remaining;}
   this.cache={key,rect:r};
  }
  return this.cache.rect;
 }
 private refresh():boolean{
  const model=this.model(),css=getComputedStyle(this.text);
  const allowed=this.enabled(model,css),r=allowed?this.geometry(model,css):undefined;
  // Suppress the native caret when the GTK stem is supported, including
  // its blink-off phase. Keep editing available if a legacy layout lacks
  // nonempty cursor positions; selections/IME never paint a second stem.
  const suppress=!!r||!allowed;
  this.text.toggleAttribute('data-vgtk-textview-caret-suppressed',suppress);
  this.stem.hidden=!r||!this.visible;
  this.supported=!!r;
  if(!r)return false;
  const base=this.root.getBoundingClientRect(),t=this.text.getBoundingClientRect(),rootCSS=getComputedStyle(this.root);
  const px=(v:string)=>parseFloat(v)||0;
  const x=Math.round(t.left-base.left+this.root.scrollLeft-px(rootCSS.borderLeftWidth)+px(css.borderLeftWidth)+px(css.paddingLeft)+model.readonlyLeftMargin);
  const y=Math.round(t.top-base.top+this.root.scrollTop-px(rootCSS.borderTopWidth)+px(css.borderTopWidth)+px(css.paddingTop));
  const color=css.getPropertyValue('--vgtk-caret-color').trim()||css.color;
  Object.assign(this.stem.style,{left:x+r.x+'px',top:y+r.y+'px',width:r.width+'px',height:r.height+'px',backgroundColor:color==='currentColor'?css.color:color});
  return true;
 }
 private canBlink(model:TextViewCursorModel,css:CSSStyleDeclaration):boolean{
  return model.editable&&model.insertEditable&&this.number(css,'cursor-blink',1)!==0;
 }
 private schedule():void{
  if(this.frame)return;
  this.frame=requestAnimationFrame(()=>{this.frame=0;const was=this.supported;const supported=this.refresh();if(!supported){this.cancel();this.visible=true;}else if(!this.canBlink(this.model(),getComputedStyle(this.text))){this.cancel();this.visible=true;this.refresh();}else if(!was)this.reset(false);});
 }
 // User action's model/selection update may run after keydown.
 private pend():void{this.reset(true);this.schedule();}
 update():void{this.cache=undefined;this.schedule();}
 private reset(pending:boolean):void{
  this.cancel();this.visible=true;this.elapsed=0;
  const supported=this.refresh(),css=getComputedStyle(this.text);
  if(supported&&this.canBlink(this.model(),css)){
   const period=Math.max(100,this.number(css,'cursor-blink-time',1200));
   this.timer=setTimeout(()=>this.blink(period),textViewBlinkDelay(period,pending?'pending':'initial'));
  }
 }
 private blink(period:number):void{
  this.timer=undefined;
  const css=getComputedStyle(this.text),model=this.model();
  if(!this.enabled(model,css)){this.stop();return;}
  const timeout=this.number(css,'cursor-blink-timeout',10);
  if(!this.canBlink(model,css)||this.elapsed>1000*timeout){this.visible=true;this.refresh();return;}
  this.visible=!this.visible;if(this.visible)this.elapsed+=period;
  this.refresh();this.timer=setTimeout(()=>this.blink(period),textViewBlinkDelay(period,this.visible?'visible':'hidden'));
 }
 private cancel():void{clearTimeout(this.timer);this.timer=undefined;}
 private stop():void{this.supported=false;this.cancel();this.stem.hidden=true;this.text.setAttribute('data-vgtk-textview-caret-suppressed','');}
 dispose():void{this.stop();cancelAnimationFrame(this.frame);this.observer.disconnect();this.abort.abort();this.text.removeAttribute('data-vgtk-textview-caret-suppressed');this.stem.remove();}
}
