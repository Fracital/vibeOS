// GTK gtkentry.c cursor blink and gtkstylecontext.c draw_insertion_cursor.
// The empty single-line layout has one unambiguous insertion position;
// keep native text editing, IME and nonempty selections on the input.
import {measurePangoEntryHeight} from '../theme/paintText';
export function insertionStem(height:number,aspectRatio=0.04):number{return Math.trunc(height*aspectRatio+1);}
export class EmptyEntryCaret {
 private readonly stem:HTMLElement;
 private readonly abort=new AbortController();
 private readonly observer:ResizeObserver;
 private timer?:ReturnType<typeof setTimeout>;
 private visible=true;
 private elapsed=0;
 private height?:number;
 private composing=false;
 constructor(private readonly entry:HTMLElement,private readonly input:HTMLInputElement){
  const doc=entry.ownerDocument;
  this.stem=doc.createElement('span');this.stem.className='vgtk-entry-caret';this.stem.setAttribute('aria-hidden','true');this.stem.hidden=true;
  Object.assign(this.stem.style,{position:'absolute',pointerEvents:'none',zIndex:'2'});entry.append(this.stem);
  const signal=this.abort.signal;
  input.addEventListener('focus',()=>this.reset(false),{signal});
  input.addEventListener('blur',()=>this.stop(),{signal});
  input.addEventListener('compositionstart',()=>{this.composing=true;this.stop();},{signal});
  input.addEventListener('compositionend',()=>{this.composing=false;this.reset();},{signal});
  for(const name of ['keydown','pointerdown','input'])input.addEventListener(name,()=>this.reset(true),{signal});
  doc.addEventListener('vgtk:theme-changed',()=>{this.height=undefined;this.reset(false);},{signal});
  doc.defaultView?.addEventListener('focus',()=>this.reset(false),{signal});
  doc.defaultView?.addEventListener('blur',()=>this.stop(),{signal});
  this.observer=new ResizeObserver(()=>{this.height=undefined;const was=this.input.hasAttribute('data-vgtk-empty-caret');this.refresh();if(!was&&this.input.hasAttribute('data-vgtk-empty-caret'))this.reset(false);});this.observer.observe(entry);this.observer.observe(input);
 }
 private active():boolean{return !this.composing&&this.input.ownerDocument.hasFocus()&&this.input.isConnected&&this.input.ownerDocument.activeElement===this.input&&!this.input.disabled&&!this.input.readOnly&&!this.input.value&&this.input.getClientRects().length>0;}
 private number(name:string,fallback:number):number{const value=parseFloat(getComputedStyle(this.entry).getPropertyValue('--vgtk-'+name));return Number.isFinite(value)?value:fallback;}
 private geometry():boolean{
  if(!this.active())return false;
  this.height??=measurePangoEntryHeight(this.entry);
  if(!this.height)return false;
  const css=getComputedStyle(this.entry),input=this.input.getBoundingClientRect(),root=this.entry.getBoundingClientRect(),rtl=css.direction==='rtl';
  const width=insertionStem(this.height,this.number('cursor-aspect-ratio',0.04));
  const x=(rtl?input.right:input.left)-root.left-(rtl?width-Math.floor(width/2):Math.floor(width/2));
  const y=Math.floor(input.top-root.top+(input.height-this.height)/2);
  Object.assign(this.stem.style,{left:Math.floor(x)-(parseFloat(css.borderLeftWidth)||0)+'px',top:y-(parseFloat(css.borderTopWidth)||0)+'px',width:width+'px',height:this.height+'px',backgroundColor:'var(--vgtk-caret-color,var(--vgtk-color-theme_fg_color,currentColor))'});
  return true;
 }
 refresh():void{
  const supported=this.geometry();
  this.input.toggleAttribute('data-vgtk-empty-caret',supported);
  this.stem.hidden=!supported||!this.visible;
 }
 reset(pend=true):void{
  this.stop();this.visible=true;this.elapsed=0;this.refresh();
  if(this.input.hasAttribute('data-vgtk-empty-caret')&&this.number('cursor-blink',1)!==0){
   const period=Math.max(100,this.number('cursor-blink-time',1200));
   this.timer=setTimeout(()=>this.blink(period),pend?period:Math.trunc(period*2/3));
  }
 }
 private blink(period:number):void{
  this.timer=undefined;if(!this.active()){this.stop();return;}
  const timeout=this.number('cursor-blink-timeout',10);
  if(this.elapsed>1000*timeout){this.visible=true;this.refresh();return;}
  this.visible=!this.visible;if(this.visible)this.elapsed+=period;
  this.refresh();this.timer=setTimeout(()=>this.blink(period),Math.trunc(period*(this.visible?2:1)/3));
 }
 private stop():void{clearTimeout(this.timer);this.timer=undefined;this.stem.hidden=true;this.input.removeAttribute('data-vgtk-empty-caret');}
 dispose():void{this.stop();this.observer.disconnect();this.abort.abort();this.stem.remove();}
}
