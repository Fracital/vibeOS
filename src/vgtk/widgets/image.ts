// GTK gtk/gtkimage.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Icon lookup is done in the shell Worker; the view receives a resolved URL.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
export class GtkImage extends GtkWidget {
	readonly image: HTMLImageElement;
	private source='';
	private intrinsicCssSize?:string;
	private sourceSize?:{width:number;height:number};
	private readonly allocationObserver:ResizeObserver;
	constructor(properties: WidgetProperties = {}) {
		super({ 'icon-name': '', 'pixel-size': -1, src: '', ...properties }, 'image', 'img');
		this.image = this.element as HTMLImageElement;
		this.image.alt = '';
		this.image.draggable = false;
		// GtkImage paints the pixbuf at its logical size, not at the size of
		// the allocation. Chromium's scale-down ignores srcset density at 2x.
		this.image.style.objectFit='none';
		this.image.style.alignSelf='center';
		this.image.style.flexShrink='0';
		this.listen('load',()=>{
			if(!this.image.srcset&&this.image.naturalWidth&&this.image.naturalHeight){
				this.sourceSize={width:this.image.naturalWidth,height:this.image.naturalHeight};
				this.updateDensity();
			}
			this.place();
		});
		this.allocationObserver=new ResizeObserver(()=>this.place());
		this.allocationObserver.observe(this.image);
		this.update();
	}
	// A GTK icon's logical size is independent of its source pixel density.
	// A single density-qualified candidate retains the original pixbuf and
	// gives the replaced element its correct intrinsic CSS dimensions.
	private updateDensity():void{
		const size=this.getProperty<number>('pixel-size'),source=this.sourceSize;
		const density=size>0&&source?Math.max(source.width,source.height)/size:1;
		// Width descriptors ignore the implicit 1x src candidate; otherwise
		// Firefox may choose that candidate instead of the requested density.
		const candidate=density!==1&&source&&!/\s/.test(this.image.src)?`${this.image.src} ${source.width}w`:'';
		const sizes=candidate&&source?`${source.width/density}px`:'';
		if(this.image.sizes!==sizes)this.image.sizes=sizes;
		if(this.image.srcset!==candidate)this.image.srcset=candidate;
	}
	private place():void{
		if(!this.image.isConnected)return;
		const css=getComputedStyle(this.image),px=(v:string)=>parseFloat(v)||0;
		const width=this.image.clientWidth-px(css.paddingLeft)-px(css.paddingRight);
		const height=this.image.clientHeight-px(css.paddingTop)-px(css.paddingBottom);
		const size=this.getProperty<number>('pixel-size'),source=this.sourceSize;
		const scale=source&&size>0?size/Math.max(source.width,source.height):1;
		const iw=source?source.width*scale:size,ih=source?source.height*scale:size;
		if(iw<=0||ih<=0||width<=0||height<=0)return;
		// gtk_image_render_contents floors the GtkMisc alignment offset.
		const position=`${Math.floor((width-iw)/2)}px ${Math.floor((height-ih)/2)}px`;
		if(this.image.style.objectPosition!==position)this.image.style.objectPosition=position;
	}
	private update(): void {
		const size = this.getProperty<number>('pixel-size');
		const source = this.getProperty<string>('src');
		if(source!==this.source){
			this.source=source;this.sourceSize=undefined;this.image.removeAttribute('srcset');
			if(source)this.image.src=source;else this.image.removeAttribute('src');
		}
		const intrinsic=size>0?size+'px':'';
		// Only replace our own intrinsic defaults. A parent's allocated
		// dimensions (including BOTH_HORIZ height:auto) survive async src.
		if(intrinsic!==this.intrinsicCssSize){
			for(const axis of ['width','height'] as const){
				if(this.intrinsicCssSize===undefined||this.image.style[axis]===this.intrinsicCssSize)this.image.style[axis]=intrinsic;
			}
			this.intrinsicCssSize=intrinsic;
		}
		this.updateDensity();this.place();
		this.image.dataset.iconName = this.getProperty<string>('icon-name');
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['icon-name', 'pixel-size', 'src'].includes(name)) this.update();
	}
	setFromIconName(name: string, size?: number): void {
		this.freezeNotify();
		this.setProperty('icon-name', name);
		if (size !== undefined) this.setProperty('pixel-size', size);
		this.thawNotify();
	}
	setFromFile(url: string): void { this.setProperty('src', url); }
	override dispose():void{this.allocationObserver.disconnect();super.dispose();}
}
