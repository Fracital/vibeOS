// GTK gtk/gtkimage.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Icon lookup is done in the shell Worker; the view receives a resolved URL,
// or resolves an icon name through the page's resolver (imageSource.ts).
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
import {decodePixbufPng,paintScaledGtkImage,clearPixbuf} from '../theme/pixbufPaint';
import {forceIconSize,scalePixbuf} from '../theme/pixops';
import type {IconSurfaceSpec} from '../platform/types';
import {encodePixbufPng} from '../theme/pixbufPng';
import {imageSource,isSymbolicImage,iconNameResolver,iconSizePixels} from './imageSource';
export class GtkImage extends GtkWidget {
	readonly image: HTMLImageElement;
	private source='';
	private scaledUrl?:string;
	private generation=0;
	private scaleKey='';
	private scaleMedia?:MediaQueryList;
	private readonly scaleChanged=()=>{this.watchScale();this.update();this.forceSize();};
	private intrinsicCssSize?:string;
	private sourceSize?:{width:number;height:number};
	private boxCrossFill?:'width'|'height';
	private boxCrossOwned?:'width'|'height';
	private readonly allocationObserver:ResizeObserver;
	// The URL the icon theme gave an ICON_NAME image (see resolveName).
	private resolved?:{key:string;url:string;symbolic:boolean};
	private resolving='';
	// the icon theme may have changed: look the name up again, keeping the
	// current image until the answer arrives
	private readonly themeChanged=()=>{if(!this.resolved)return;this.resolved={...this.resolved,key:''};this.resolving='';this.update();};
	constructor(properties: WidgetProperties = {}) {
		super({ 'pixel-size': -1, 'force-size':true, ...properties, 'icon-name':typeof properties['icon-name']==='string'?properties['icon-name']:'', src:typeof properties.src==='string'?properties.src:'' }, 'image', 'img');
		this.image = this.element as HTMLImageElement;
		this.image.alt = '';
		this.image.draggable = false;
		// GtkImage paints the pixbuf at its logical size, not at the size of
		// the allocation. Chromium's scale-down ignores srcset density at 2x.
		this.image.style.objectFit='none';
		this.image.style.alignSelf='center';
		this.image.style.flexShrink='0';
		this.listen('load',()=>{
			if(!this.scaledUrl&&!this.image.srcset&&this.image.naturalWidth&&this.image.naturalHeight){
				this.sourceSize={width:this.image.naturalWidth,height:this.image.naturalHeight};
				this.updateDensity();
			}
			this.place();
		});
		this.allocationObserver=new ResizeObserver(()=>this.place());
		this.allocationObserver.observe(this.image);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.watchScale();this.update();
	}
	// A GTK icon's logical size is independent of its source pixel density.
	// A single density-qualified candidate retains the original pixbuf and
	// gives the replaced element its correct intrinsic CSS dimensions.
	private watchScale():void{
		this.scaleMedia?.removeEventListener('change',this.scaleChanged);
		const view=this.element.ownerDocument.defaultView;
		this.scaleMedia=view?.matchMedia('(resolution: '+view.devicePixelRatio+'dppx)');
		this.scaleMedia?.addEventListener('change',this.scaleChanged);
	}
	private resetScaled():void{
		this.generation++;this.scaleKey='';clearPixbuf(this.image);
		if(this.scaledUrl){URL.revokeObjectURL(this.scaledUrl);this.scaledUrl=undefined;}
		delete this.image.dataset.vgtkForceSize;
	}
	private symbolicSource():boolean{
		const explicit=this.getProperty<boolean|undefined>('symbolic');if(explicit!==undefined)return explicit;
		if(this.resolved&&this.resolved.url===this.source)return this.resolved.symbolic;
		return isSymbolicImage(imageSource(this.getProperty('icon-name'),this.source),this.element.ownerDocument.baseURI);
	}
	// GtkIconHelper's explicit pixel-size is different from its icon-size
	// request. The worker supplies the natural themed surface scaling plan
	// from the chosen GTK icon theme directory (no guessed pixel dimensions).
	private naturalSurface():IconSurfaceSpec|undefined{
		return this.getProperty<number>('pixel-size')<0?this.getProperty<IconSurfaceSpec|undefined>('icon-surface'):undefined;
	}
	private forceSize():void{
		const logical=this.getProperty<number>('pixel-size');
		const scale=Math.max(1,Math.round(this.element.ownerDocument.defaultView?.devicePixelRatio??1));
		const surface=this.naturalSurface();
		if(!this.source||!surface&&(logical<=0||!this.getProperty('force-size')))return;
		const symbolic=this.symbolicSource();
		const key=JSON.stringify([this.source,logical,scale,symbolic,surface]);if(key===this.scaleKey)return;
		this.scaleKey=key;clearPixbuf(this.image);
		const generation=++this.generation,url=this.source;
		let parsed:URL;try{parsed=new URL(url,this.element.ownerDocument.baseURI);}catch{return;}
		if(!url.startsWith('data:image/png;')&&!(parsed.origin===this.element.ownerDocument.location.origin&&['blob:','http:','https:'].includes(parsed.protocol)))return;
		this.image.dataset.vgtkForceSize='pending';
		void (async()=>{
			const response=await fetch(url);if(!response.ok)throw Error('Icon unavailable');
			const bytes=new Uint8Array(await response.arrayBuffer());
			const source=await decodePixbufPng(bytes,{allowProfile:true});
			const factor=surface?(surface.factor??Math.min(1,(surface.limit??Infinity)/Math.max(source.width,source.height))):logical*scale/Math.max(source.width,source.height);
			const targetW=Math.max(1,Math.floor(.5+source.width*factor)),targetH=Math.max(1,Math.floor(.5+source.height*factor));
			if(targetW===source.width&&targetH===source.height){
				if(generation!==this.generation)return;
				this.sourceSize={width:source.width,height:source.height};
				this.updateDensity();
				if(!this.image.complete||!this.image.naturalWidth){
					try{await this.image.decode();}catch{}
					for(let frame=0;generation===this.generation&&!(this.image.complete&&this.image.naturalWidth>0)&&frame<120;frame++)
						await new Promise<void>(resolve=>this.element.ownerDocument.defaultView!.requestAnimationFrame(()=>resolve()));
				}
				if(generation!==this.generation)return;
				if(!this.image.complete||!this.image.naturalWidth)throw Error('Scaled icon request did not settle');
				this.place();paintScaledGtkImage(this.image,source,symbolic);this.image.dataset.vgtkForceSize='ready';
				return;
			}
			const scaled=surface?scalePixbuf(source,targetW,targetH,'bilinear'):forceIconSize(source,logical,scale);
			const png=await encodePixbufPng(scaled);
			if(generation!==this.generation)return;
			const old=this.scaledUrl;
			this.scaledUrl=URL.createObjectURL(new Blob([png],{type:'image/png'}));
			this.sourceSize={width:scaled.width,height:scaled.height};
			this.image.removeAttribute('srcset');this.image.src=this.scaledUrl;
			this.updateDensity();
			if(old)URL.revokeObjectURL(old);
			// Firefox can reject decode() while srcset's new width candidate
			// replaces the request, even though that image subsequently loads.
			// The PNG was already decoded and validated above. Wait for the
			// actual scaled URL (not the former candidate) before painting.
			const expected=this.scaledUrl;
			try{await this.image.decode();}catch{/* responsive request may be superseded */}
			for(let frame=0;generation===this.generation&&!(this.image.complete&&this.image.naturalWidth>0&&this.image.currentSrc===expected)&&frame<120;frame++)
				await new Promise<void>(resolve=>this.element.ownerDocument.defaultView!.requestAnimationFrame(()=>resolve()));
			if(generation!==this.generation)return;
			if(!this.image.complete||!this.image.naturalWidth||this.image.currentSrc!==expected)throw Error('Scaled icon request did not settle');
			this.place();paintScaledGtkImage(this.image,scaled,symbolic);this.image.dataset.vgtkForceSize='ready';
		})().catch(()=>{if(generation===this.generation)this.image.dataset.vgtkForceSize='fallback';});
	}
	// GtkBox supplies the cross-axis allocation, whereas pixel-size is
	// only GtkImage's intrinsic requisition/paint size. Keep explicit
	// externally allocated dimensions, and let a loaded replaced element
	// stretch on the cross axis without scaling its object-fit:none image.
	setBoxCrossFill(axis?:'width'|'height'):void{
		if(this.boxCrossFill!==axis){this.restoreBoxCrossFill();this.boxCrossFill=axis;}
		this.syncBoxCrossFill();
	}
	private restoreBoxCrossFill():void{
		const axis=this.boxCrossOwned;
		if(axis&&this.image.style[axis]==='auto')this.image.style[axis]=this.intrinsicCssSize??'';
		this.boxCrossOwned=undefined;
	}
	private syncBoxCrossFill():void{
		const axis=this.boxCrossFill;
		if(!axis||!this.sourceSize){this.restoreBoxCrossFill();return;}
		if(this.image.style[axis]===(this.intrinsicCssSize??'')){this.image.style[axis]='auto';this.boxCrossOwned=axis;}
	}
	private updateDensity():void{
		const size=this.getProperty<number>('pixel-size'),source=this.sourceSize;
		const density=this.naturalSurface()?.scale??(size>0&&source?Math.max(source.width,source.height)/size:1);
		// Width descriptors ignore the implicit 1x src candidate; otherwise
		// Firefox may choose that candidate instead of the requested density.
		const candidate=(density!==1||!!this.scaledUrl)&&source&&!/\s/.test(this.image.src)?`${this.image.src} ${source.width}w`:'';
		const sizes=candidate&&source?`${source.width/density}px`:'';
		if(this.image.sizes!==sizes)this.image.sizes=sizes;
		if(this.image.srcset!==candidate)this.image.srcset=candidate;
		this.syncBoxCrossFill();
	}
	private place():void{
		if(!this.image.isConnected)return;
		const css=getComputedStyle(this.image),px=(v:string)=>parseFloat(v)||0;
		const width=this.image.clientWidth-px(css.paddingLeft)-px(css.paddingRight);
		const height=this.image.clientHeight-px(css.paddingTop)-px(css.paddingBottom);
		const size=this.getProperty<number>('pixel-size'),source=this.sourceSize;
		const natural=this.naturalSurface();
		const scale=natural?1/natural.scale:source&&size>0?size/Math.max(source.width,source.height):1;
		const iw=source?source.width*scale:size,ih=source?source.height*scale:size;
		if(iw<=0||ih<=0||width<=0||height<=0)return;
		// gtk_image_render_contents floors the GtkMisc alignment offset.
		const position=`${Math.floor((width-iw)/2)}px ${Math.floor((height-ih)/2)}px`;
		if(this.image.style.objectPosition!==position)this.image.style.objectPosition=position;
	}
	private update(): void {
		const size = this.getProperty<number>('pixel-size');
		const storage=imageSource(this.getProperty('icon-name'),this.getProperty('src'));
		const source=storage.kind==='empty'?'':storage.url||(storage.kind==='icon-name'?this.resolveName(storage.name):'');
		if(storage.kind!=='icon-name'||storage.url){this.resolving='';delete this.image.dataset.vgtkImagePending;}
		if(source!==this.source){
			this.resetScaled();this.source=source;this.sourceSize=undefined;this.image.removeAttribute('srcset');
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
		if(!this.naturalSurface()&&(!this.getProperty('force-size')||size<=0)){
			if(this.scaleKey){const wasScaled=!!this.scaledUrl;this.resetScaled();if(wasScaled){this.sourceSize=undefined;this.image.removeAttribute('srcset');this.image.src=this.source;}}
		}
		this.updateDensity();this.place();this.forceSize();
		this.image.dataset.iconName=storage.kind==='icon-name'?storage.name:'';
		this.image.toggleAttribute('data-vgtk-symbolic-source',this.symbolicSource());
	}
	// ensure_surface_for_icon_name: a GThemedIcon of the name (with its
	// symbolic or regular alternate) at the pixel size, or else the icon
	// size, for the window's scale. Returns the URL once the theme answered.
	private resolveName(name:string):string{
		const document=this.element.ownerDocument,resolver=iconNameResolver(document);
		if(!resolver)return '';
		const pixel=this.getProperty<number>('pixel-size');
		const size=pixel>0?pixel:iconSizePixels(this.getProperty('icon-size'));
		const scale=Math.max(1,Math.round(document.defaultView?.devicePixelRatio??1));
		const key=JSON.stringify([name,size,scale]);
		if(this.resolved?.key===key)return this.resolved.url;
		if(this.resolving!==key){
			this.resolving=key;
			this.image.dataset.vgtkImagePending='1';
			void resolver(name,size,scale).then(result=>{
				if(this.resolving!==key)return;
				this.resolving='';
				delete this.image.dataset.vgtkImagePending;
				this.resolved={key,url:result?.url??'',symbolic:result?.symbolic??false};
				this.update();
			},()=>{if(this.resolving===key){this.resolving='';delete this.image.dataset.vgtkImagePending;}});
		}
		return this.resolved?.url??'';
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['icon-name', 'pixel-size', 'src','force-size','symbolic','icon-surface','icon-size'].includes(name)) this.update();
	}
	setFromIconName(name: string, size?: number): void {
		this.freezeNotify();
		this.setProperty('icon-name', name);
		if (size !== undefined) this.setProperty('pixel-size', size);
		this.thawNotify();
	}
	setFromFile(url: string): void { this.setProperty('src', url); }
	override dispose():void{this.resetScaled();this.resolving='';this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);this.scaleMedia?.removeEventListener('change',this.scaleChanged);this.allocationObserver.disconnect();super.dispose();}
}
