// GTK gtk/deprecated/gtkalignment.c: gtk_alignment_size_allocate and
// gtk_alignment_get_preferred_size. GtkAlignment has no CSS gadget;
// its explicit padding and container border are the allocation insets.
import {GtkBin} from './container';
import {GtkWidget,type WidgetProperties} from './widget';
const fraction=(value:unknown)=>Math.min(1,Math.max(0,Number(value)||0));
const inset=(value:unknown)=>Math.max(0,Math.trunc(Number(value)||0));
export function alignmentAxis(available:number,natural:number,align:number,scale:number):{offset:number;size:number}{
	const space=Math.max(1,Math.trunc(available)),base=Math.min(space,Math.max(1,Math.trunc(natural)));
	const size=Math.trunc(base*(1-fraction(scale))+space*fraction(scale));
	return {offset:Math.trunc(fraction(align)*(space-size)),size};
}
export class GtkAlignment extends GtkBin {
	private readonly observer:ResizeObserver;
	private alignmentPending=false;
	private childResize?:number;
	private saved?:{position:string;boxSizing:string;left:string;top:string;width:string;height:string};
	constructor(properties:WidgetProperties={}){
		super({xalign:.5,yalign:.5,xscale:1,yscale:1,'top-padding':0,'bottom-padding':0,'left-padding':0,'right-padding':0,'border-width':0,...properties},'alignment');
		Object.assign(this.element.style,{position:'relative',display:'block',border:'0',padding:'0',minWidth:'0'});
		this.observer=new ResizeObserver(()=>this.schedule());this.observer.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.schedule);
	}
	// The deprecated GtkAlignment uses GtkWidget allocation directly, not
	// the CSS gadget margin path used by GtkBox and GtkButton.
	override setToolItemChildMargin(_enabled:boolean):void{super.setToolItemChildMargin(false);}
	set(xalign:number,yalign:number,xscale:number,yscale:number):void{
		this.freezeNotify();for(const [name,value] of Object.entries({xalign,yalign,xscale,yscale}))this.setProperty(name,fraction(value));this.thawNotify();
	}
	setPadding(top:number,bottom:number,left:number,right:number):void{
		this.freezeNotify();for(const [name,value] of Object.entries({'top-padding':top,'bottom-padding':bottom,'left-padding':left,'right-padding':right}))this.setProperty(name,inset(value));this.thawNotify();
	}
	getPadding(){return {top:inset(this.getProperty('top-padding')),bottom:inset(this.getProperty('bottom-padding')),left:inset(this.getProperty('left-padding')),right:inset(this.getProperty('right-padding'))};}
	override add(child:GtkWidget):void{
		super.add(child);const {position,boxSizing,left,top,width,height}=child.element.style;this.saved={position,boxSizing,left,top,width,height};
		this.childResize=child.connect('queue-resize',this.schedule);this.schedule();
	}
	override remove(child:GtkWidget):void{
		if(child===this.getChild()){if(this.childResize)child.disconnect(this.childResize);if(this.saved)Object.assign(child.element.style,this.saved);this.saved=undefined;this.childResize=undefined;}
		super.remove(child);this.schedule();
	}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);this.schedule();}
	private readonly schedule=()=>{if(this.alignmentPending)return;this.alignmentPending=true;requestAnimationFrame(()=>{this.alignmentPending=false;this.layout();});};
	private layout():void{
		const child=this.getChild();if(!child?.getProperty('visible')||!this.saved||!this.element.isConnected)return;
		const element=child.element,allocated={position:element.style.position,boxSizing:element.style.boxSizing,left:element.style.left,top:element.style.top,width:element.style.width,height:element.style.height};
		// Query the original child's natural request, not its previous
		// allocated width/height. The absolute child cannot change the
		// parent's intrinsic dimensions during subsequent allocation.
		Object.assign(element.style,this.saved);
		const width=child.getPreferredWidth(),height=child.getPreferredHeight();
		Object.assign(element.style,allocated);
		const p=this.getPadding(),b=inset(this.getProperty('border-width'));
		const mx=inset(child.getProperty('margin-start'))+inset(child.getProperty('margin-end')),my=inset(child.getProperty('margin-top'))+inset(child.getProperty('margin-bottom'));
		const px=p.left+p.right+2*b,py=p.top+p.bottom+2*b;
		const minWidth=Math.max(inset(this.getProperty('width-request')),width.minimum+mx+px)+'px';
		const minHeight=Math.max(inset(this.getProperty('height-request')),height.minimum+my+py)+'px';
		if(this.element.style.minWidth!==minWidth)this.element.style.minWidth=minWidth;
		if(this.element.style.minHeight!==minHeight)this.element.style.minHeight=minHeight;
		const naturalWidth=Math.max(width.natural+mx+px,parseInt(minWidth))+'px';
		const naturalHeight=Math.max(height.natural+my+py,parseInt(minHeight))+'px';
		if(this.element.style.width!==naturalWidth)this.element.style.width=naturalWidth;
		if(this.element.style.height!==naturalHeight)this.element.style.height=naturalHeight;
		const rtl=getComputedStyle(this.element).direction==='rtl';
		const a=alignmentAxis(this.element.clientWidth-px,width.natural+mx,rtl?1-fraction(this.getProperty('xalign')):fraction(this.getProperty('xalign')),fraction(this.getProperty('xscale')));
		const v=alignmentAxis(this.element.clientHeight-py,height.natural+my,fraction(this.getProperty('yalign')),fraction(this.getProperty('yscale')));
		child.sizeAllocate({x:b+(rtl?p.right:p.left)+a.offset,y:b+p.top+v.offset,width:Math.max(1,a.size-mx),height:Math.max(1,v.size-my)});
	}
	override dispose():void{this.observer.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.schedule);super.dispose();}
}
