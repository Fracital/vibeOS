// GTK gtk/gtkbox.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Common layout uses flexbox; exact size allocation beyond natural sizes is pending.
import { GtkContainer } from './container';
import {IntegerAlignment} from './integerAlignment';
import {GtkImage} from './image';
import type { GtkWidget, WidgetProperties, Orientation } from './widget';

interface Packing { end: boolean; expand: boolean; fill: boolean; padding: number }
export class GtkBox extends GtkContainer {
	private readonly packing = new Map<GtkWidget, Packing>();
	private readonly integerAlignment:IntegerAlignment;
	private readonly alignSignals=new Map<GtkWidget,number[]>();
	private readonly expansionObserver:ResizeObserver;
	private readonly expansionMargins=new Map<GtkWidget,{before:string;after:string;grow:string;shrink:string;axis:'horizontal'|'vertical'}>();
	private expansionFrame=0;
	private readonly expansionThemeChanged=()=>this.scheduleExpansion();

	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', spacing: 0, homogeneous: false, ...properties }, 'box');
		this.integerAlignment=new IntegerAlignment(this.element);
		this.expansionObserver=new ResizeObserver(()=>this.scheduleExpansion());
		this.expansionObserver.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.expansionThemeChanged);
		this.connect('queue-resize',()=>this.scheduleExpansion());
		this.element.style.display = 'flex';
		this.element.style.boxSizing = 'border-box';
		if (this.getProperty<number>('width-request') < 0) this.element.style.minWidth = '0';
		if (this.getProperty<number>('height-request') < 0) this.element.style.minHeight = '0';
		this.layout();
	}
	// gtk_box_size_allocate: distribute integer surplus in packing order;
	// fill=false allocates the child's natural requisition centered in
	// its slot. Use actual layout margins, not a fractional translated
	// child paint. The latter can be snapped before browser compositing.
	private scheduleExpansion():void{if(!this.expansionFrame)this.expansionFrame=requestAnimationFrame(()=>{this.expansionFrame=0;this.allocateExpansion();});}
	private resetExpansion():void{
		for(const [child,old] of this.expansionMargins){
			const style=child.element.style;
			style.flexGrow=old.grow;style.flexShrink=old.shrink;
			if(old.axis==='horizontal'){style.marginInlineStart=old.before;style.marginInlineEnd=old.after;}
			else{style.marginTop=old.before;style.marginBottom=old.after;}
			delete child.element.dataset.vgtkNonfillExpansion;
		}
		this.expansionMargins.clear();
	}
	private allocateExpansion():void{
		const visible=this.children.filter(c=>c.getProperty('visible'));
		if([...this.expansionMargins.keys()].some(c=>!visible.includes(c)))this.resetExpansion();
		if(!this.element.isConnected||!this.element.getClientRects().length||this.getProperty('homogeneous')||visible.length<2||!visible.every(c=>{const p=this.packing.get(c),st=c.element.style;return p?.expand&&!p.fill&&(st.flexGrow==='1'||this.expansionMargins.has(c))&&st.flexBasis==='auto';})){this.resetExpansion();return;}
		const vertical=this.getProperty('orientation')==='vertical',axis=vertical?'height':'width';
		const rect=this.element.getBoundingClientRect(),style=getComputedStyle(this.element),sides=vertical?['top','bottom']:['left','right'];
		const px=(st:CSSStyleDeclaration,key:string)=>parseFloat(st.getPropertyValue(key))||0;
		const available=rect[axis]-sides.reduce((sum,side)=>sum+px(style,'padding-'+side)+px(style,'border-'+side+'-width'),0)-Number(this.getProperty('spacing'))*(visible.length-1);
		if(!Number.isInteger(available)||available<=0){this.resetExpansion();return;}
		const requests=visible.map(c=>vertical?c.getPreferredHeight():c.getPreferredWidth());
		if(requests.some(r=>r.minimum!==r.natural)){this.resetExpansion();return;}
		const margins=visible.map(c=>{
			const p=this.packing.get(c)!;
			return {before:c.getProperty<number>(vertical?'margin-top':'margin-start')+p.padding,after:c.getProperty<number>(vertical?'margin-bottom':'margin-end')+p.padding};
		});
		const surplus=available-visible.reduce((sum,c,i)=>sum+requests[i].natural+margins[i].before+margins[i].after,0);
		if(!Number.isInteger(surplus)||surplus<0){this.resetExpansion();return;}
		const quotient=Math.floor(surplus/visible.length),remainder=surplus%visible.length;
		const order=[...visible.filter(c=>!this.packing.get(c)?.end),...visible.filter(c=>this.packing.get(c)?.end)];
		for(let i=0;i<order.length;i++){
			const child=order[i],st=child.element.style,extra=quotient+(i<remainder?1:0);
			const m=margins[visible.indexOf(child)],before=m.before+Math.floor(extra/2),after=m.after+Math.ceil(extra/2);
			if(!this.expansionMargins.has(child)){
				const old={before:vertical?st.marginTop:st.marginInlineStart,after:vertical?st.marginBottom:st.marginInlineEnd,grow:st.flexGrow,shrink:st.flexShrink,axis:vertical?'vertical' as const:'horizontal' as const};
				this.expansionMargins.set(child,old);child.element.dataset.vgtkNonfillExpansion=JSON.stringify(old);
			}
			if(st.flexGrow!=='0')st.flexGrow='0';if(st.flexShrink!=='0')st.flexShrink='0';
			if(vertical){if(st.marginTop!==before+'px')st.marginTop=before+'px';if(st.marginBottom!==after+'px')st.marginBottom=after+'px';}
			else{if(st.marginInlineStart!==before+'px')st.marginInlineStart=before+'px';if(st.marginInlineEnd!==after+'px')st.marginInlineEnd=after+'px';}
		}
	}

	private layout(): void {
		this.resetExpansion();
		const vertical = this.getProperty<Orientation>('orientation') === 'vertical';
		const homogeneous = this.getProperty<boolean>('homogeneous');
		// gtk_box_get_size: a homogeneous box requests the largest child
		// requisition times the number of visible children. Fractional grid
		// tracks implement this intrinsic sizing as well as equal allocation.
		this.element.style.display = homogeneous ? 'grid' : 'flex';
		this.element.classList.toggle('g-homogeneous',homogeneous);
		this.element.style.gridAutoFlow = homogeneous ? (vertical ? 'row' : 'column') : '';
		this.element.style.gridAutoRows = homogeneous && vertical ? 'minmax(0, 1fr)' : '';
		this.element.style.gridAutoColumns = homogeneous && !vertical ? 'minmax(0, 1fr)' : '';
		this.element.style.flexDirection = vertical ? 'column' : 'row';
		this.element.style.gap = this.getProperty<number>('spacing') + 'px';
		this.element.classList.toggle('vertical', vertical);
		this.element.classList.toggle('horizontal', !vertical);
		const start = this.children.filter(child => !this.packing.get(child)?.end);
		const end = this.children.filter(child => this.packing.get(child)?.end).reverse();
		const ordered = [...start, ...end];
		for (const child of ordered) {
			const pack = this.packing.get(child) ?? { end: false, expand: false, fill: true, padding: 0 };
			const style = child.element.style;
			style.flexGrow = homogeneous || pack.expand ? '1' : '0';
			// GTK distributes below-natural allocations down to the children's
			// minima before giving any extra space to expand children. Preserve
			// the explicit minima of paned/scrolled children in constrained boxes.
			style.flexShrink = pack.expand || homogeneous ? '1' : '0';
			style.flexBasis = homogeneous ? '0px' : 'auto';
			const alignment = (axis: 'halign'|'valign') => {
				const align = child.getProperty<string>(axis);
				// pack.fill affects only the packing (main) axis.
				const main=vertical?axis==='valign':axis==='halign';
				return align === 'fill' ? (main&&!pack.fill&&homogeneous?'center':'stretch') : align;
			};
			style.alignSelf = alignment(vertical && !homogeneous ? 'halign' : 'valign');
			if(child instanceof GtkImage)child.setBoxCrossFill(!homogeneous&&child.getProperty(vertical?'halign':'valign')==='fill'?(vertical?'width':'height'):undefined);
			if(homogeneous)style.justifySelf = alignment('halign');
			else style.justifySelf = child.getProperty<string>('halign') === 'fill' ? 'stretch' : child.getProperty<string>('halign');
			style.marginInlineStart = child.getProperty<number>('margin-start') + (vertical ? 0 : pack.padding) + 'px';
			style.marginInlineEnd = child.getProperty<number>('margin-end') + (vertical ? 0 : pack.padding) + 'px';
			style.marginTop = child.getProperty<number>('margin-top') + (vertical ? pack.padding : 0) + 'px';
			style.marginBottom = child.getProperty<number>('margin-bottom') + (vertical ? pack.padding : 0) + 'px';
			this.element.append(child.element);
			this.integerAlignment.set(child.element,vertical?alignment('halign')==='center':homogeneous&&alignment('halign')==='center',!vertical?alignment('valign')==='center':homogeneous&&alignment('valign')==='center');
		}
		if (end.length && !homogeneous && !ordered.some(child => this.packing.get(child)?.expand)) {
			if (vertical) end[0].element.style.marginTop = 'auto';
			else end[0].element.style.marginInlineStart = 'auto';
		}
		this.scheduleExpansion();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['orientation', 'spacing', 'homogeneous'].includes(name)) this.layout();
	}
	private pack(child: GtkWidget, end: boolean, expand: boolean, fill: boolean, padding: number): void {
		super.add(child);
		this.packing.set(child, { end, expand, fill, padding });
		this.expansionObserver.observe(child.element);
		this.alignSignals.set(child,['halign','valign'].map(axis=>child.connect('notify::'+axis,()=>this.layout())));
		this.layout();
	}
	setChildPacking(child:GtkWidget,expand:boolean,fill:boolean,padding?:number):void{const pack=this.packing.get(child);if(!pack)return;this.packing.set(child,{...pack,expand,fill,padding:padding??pack.padding});this.layout();}
	packStart(child: GtkWidget, expand = false, fill = true, padding = 0): void { this.pack(child, false, expand, fill, padding); }
	packEnd(child: GtkWidget, expand = false, fill = true, padding = 0): void { this.pack(child, true, expand, fill, padding); }
	override add(child: GtkWidget): void { this.packStart(child); }
	override remove(child: GtkWidget): void { if(child instanceof GtkImage)child.setBoxCrossFill();this.resetExpansion();this.expansionObserver.unobserve(child.element);this.integerAlignment.remove(child.element);for(const id of this.alignSignals.get(child)??[])child.disconnect(id);this.alignSignals.delete(child);super.remove(child); this.packing.delete(child); this.layout(); }
	override dispose():void{cancelAnimationFrame(this.expansionFrame);this.expansionObserver.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.expansionThemeChanged);this.resetExpansion();this.integerAlignment.dispose();super.dispose();}
	reorderChild(child: GtkWidget, position: number): void {
		const index = this.children.indexOf(child);
		if (index < 0) return;
		this.children.splice(index, 1);
		this.children.splice(position < 0 ? this.children.length : position, 0, child);
		this.layout();
	}
}
