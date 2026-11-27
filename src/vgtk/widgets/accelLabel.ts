// GTK gtk/gtkaccellabel.c: manual accelerator labels and menu requisition.
import {GtkLabel} from './label';
import type {WidgetProperties} from './widget';
import {clearPangoText,measurePangoText,paintPangoText} from '../theme/paintText';

const namedKeys:Record<number,string>={0xff08:'BackSpace',0xff09:'Tab',0xff0d:'Return',0xff1b:'Escape',0xff50:'Home',0xff51:'Left',0xff52:'Up',0xff53:'Right',0xff54:'Down',0xff55:'Page Up',0xff56:'Page Down',0xff57:'End',0xff63:'Insert',0xffff:'Delete',0xff8d:'KP Enter'};
export function acceleratorLabel(key:number,mods:number):string{
 if(!key)return '';
 const names:string[]=[];
 for(const [bit,name] of [[0,'Shift'],[2,'Ctrl'],[3,'Alt'],[4,'Mod2'],[5,'Mod3'],[6,'Mod4'],[7,'Mod5'],[26,'Super'],[27,'Hyper'],[28,'Meta']] as const)if(mods&(1<<bit))names.push(name);
 let label=namedKeys[key];
 if(key>=0xffbe&&key<=0xffe0)label='F'+(key-0xffbe+1);
 else if(key>=0xffb0&&key<=0xffb9)label='KP '+(key-0xffb0);
 else if(key>=0x20&&key<=0x7e||key>=0xa0&&key<=0xff||key>=0x01000100&&key<=0x0110ffff){
  const cp=key>=0x01000000?key-0x01000000:key,ch=String.fromCodePoint(cp);
  label=ch===' '?'Space':ch==='\\'?'Backslash':Array.from(ch.toUpperCase()).length===1?ch.toUpperCase():ch;
 }
 if(label)names.push(label);return names.join('+');
}

export class GtkAccelLabel extends GtkLabel{
 private readonly accelNode:HTMLSpanElement;
 private host?:HTMLElement;
 private resize:ResizeObserver;
 private shift=0;
 private key=0;
 private mods=0;
 constructor(properties:WidgetProperties={}){
  super({accelerator:'',...properties});
  this.accelNode=document.createElement('span');this.accelNode.className='g-accelerator';
  Object.assign(this.accelNode.style,{display:'inline-block',whiteSpace:'pre',boxSizing:'content-box',textAlign:'start'});
  this.resize=new ResizeObserver(()=>this.placeAccelerator());this.resize.observe(this.element);
  this.setAccelHost();this.updateAccelerator();
 }
 setAccel(key:number,mods:number):void{this.key=key;this.mods=mods;this.setProperty('accelerator',acceleratorLabel(key,mods));}
 getAccel():{key:number;mods:number}{return {key:this.key,mods:this.mods};}
 getAccelWidth():number{
  const text=this.getProperty<string>('accelerator');if(!text)return 0;
  const metrics=measurePangoText(text,{singleParagraph:true},this.accelNode);
  if(metrics)return metrics.logical.width+3;
  return Math.ceil(this.accelNode.getBoundingClientRect().width);
 }
 // GtkMenu reserves a shared accelerator column separately from the label's
 // own natural width. A standalone GtkAccelLabel overlays the accelerator
 // only when its allocated width includes the extra requisition.
 setAccelHost(host?:HTMLElement):void{
  this.host=host;(host??this.element).append(this.accelNode);
  this.accelNode.style.position=host?'relative':'absolute';
  this.accelNode.style.insetInlineEnd=host?'':'0';
  this.accelNode.style.top=host?'':'0';this.shift=0;this.accelNode.style.translate='';
  if(!host&&!this.element.style.position)this.element.style.position='relative';
  this.placeAccelerator();
 }
 private placeAccelerator():void{
  if(!this.accelNode)return;
  const text=this.getProperty<string>('accelerator');
  const label=this.element.firstElementChild as HTMLElement|undefined;
  const fit=!!this.host||this.element.clientWidth>=(label?.getBoundingClientRect().width??0)+this.getAccelWidth();
  this.accelNode.style.visibility=text&&fit?'':'hidden';
  if(!this.host&&label){
   const l=measurePangoText(this.getProperty<string>('label'),{singleParagraph:true},label);
   const a=text?measurePangoText(text,{singleParagraph:true},this.accelNode):undefined;
   this.accelNode.style.top=Math.trunc(label.getBoundingClientRect().top-this.element.getBoundingClientRect().top)+(l&&a?Math.round((l.baseline-a.baseline)/1024):0)+'px';
  }
  if(this.host&&label&&text&&this.element.isConnected){
   const l=measurePangoText(this.getProperty<string>('label'),{singleParagraph:true},label);
   const a=measurePangoText(text,{singleParagraph:true},this.accelNode);
   const dy=label.getBoundingClientRect().top-this.accelNode.getBoundingClientRect().top+(l&&a?Math.round((l.baseline-a.baseline)/1024):0)+this.shift;
   this.shift=Math.round(dy);this.accelNode.style.translate='0 '+this.shift+'px';
  }
 }
 private updateAccelerator():void{
  if(!this.accelNode)return;const text=String(this.getProperty('accelerator')??'');
  clearPangoText(this.accelNode);this.accelNode.textContent=text;this.accelNode.style.display=text?'inline-block':'none';this.accelNode.style.paddingInlineEnd=text?'3px':'0';
  if(text)paintPangoText(this.accelNode,{singleParagraph:true,naturalWidth:true,naturalHeight:true,xalign:0,yalign:0.5,inkOverhang:true});
  this.placeAccelerator();this.queueResize();
 }
 protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(name==='accelerator')this.updateAccelerator();}
 override dispose():void{this.resize.disconnect();clearPangoText(this.accelNode);this.accelNode.remove();super.dispose();}
}
