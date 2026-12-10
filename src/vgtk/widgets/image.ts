// GTK gtk/gtkimage.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Icon lookup is done in the shell Worker; the view receives a resolved URL,
// or resolves an icon name through the page's resolver (imageSource.ts).
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
import {decodePixbufPng,paintScaledGtkImage,clearPixbuf,canvasPaintEnabled,type Pixbuf} from '../theme/pixbufPaint';
import {forceIconSize,scalePixbuf} from '../theme/pixops';
import type {IconSurfaceSpec} from '../platform/types';
import {encodePixbufPng} from '../theme/pixbufPng';
import {imageSource,isSymbolicImage,iconNameResolver,iconSizePixels} from './imageSource';
interface CachedScaledIcon{url?:string;width:number;height:number;pixbuf:Pixbuf;refs:number;evicted:boolean;}
const MAX_SCALED_ICON_CACHE=256;
const scaledIconCache=new Map<string,CachedScaledIcon>();
const scaledIconInflight=new Map<string,Promise<CachedScaledIcon>>();
function getCachedScaledIcon(key:string):CachedScaledIcon|undefined{
	const entry=scaledIconCache.get(key);
	if(!entry)return undefined;
	scaledIconCache.delete(key);
	scaledIconCache.set(key,entry);
	return entry;
}
function revokeScaledEntry(entry:CachedScaledIcon):void{
	if(entry.evicted&&entry.refs===0&&entry.url){
		URL.revokeObjectURL(entry.url);
		entry.url=undefined;
	}
}
function setCachedScaledIcon(key:string,entry:CachedScaledIcon):void{
	if(scaledIconCache.has(key))scaledIconCache.delete(key);
	while(scaledIconCache.size>=MAX_SCALED_ICON_CACHE){
		const oldestKey=scaledIconCache.keys().next().value;
		if(oldestKey===undefined)break;
		const oldest=scaledIconCache.get(oldestKey)!;
		scaledIconCache.delete(oldestKey);
		oldest.evicted=true;
		// Defer revocation one microtask so an entry evicted during a burst
		// still lets pending .then(applyScaledEntry) waiters take a ref first.
		if(oldest.refs===0&&oldest.url)queueMicrotask(()=>revokeScaledEntry(oldest));
	}
	scaledIconCache.set(key,entry);
}
export class GtkImage extends GtkWidget {
	readonly image: HTMLImageElement;
	private source='';
	private scaledUrl?:string;
	private scaledEntry?:CachedScaledIcon;
	private generation=0;
	private scaleKey='';
	private scaleMedia?:MediaQueryList;
	private readonly scaleChanged=()=>{this.watchScale();this.update();this.forceSize();};
	private intrinsicCssSize?:string;
	private sourceSize?:{width:number;height:number};
	private pendingPixbuf?:{pixbuf:Pixbuf;symbolic:boolean};
	private symbolicFallback=false;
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
		// Default to contain so unscaled high-res PNGs, SVGs, and fallback
		// images never crop inside small slots (e.g. 16px menus). forceSize()
		// switches to object-fit:none once an exact-size pixbuf is ready and
		// needs centering or canvas-based symbolic/opaque painting.
		this.image.style.objectFit='contain';
		this.image.style.objectPosition='center';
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
	private clearSymbolicFallback():void{
		if(!this.symbolicFallback)return;
		this.symbolicFallback=false;
		this.image.style.backgroundColor='';
		this.image.style.maskImage='';
		this.image.style.maskPosition='';
		this.image.style.maskRepeat='';
		this.image.style.maskSize='';
	}
	private applySymbolicFallback(url:string):void{
		this.symbolicFallback=true;
		this.image.removeAttribute('srcset');
		this.image.removeAttribute('sizes');
		const mask='url('+JSON.stringify(url)+')';
		this.image.style.objectFit='contain';
		this.image.style.objectPosition='-9999px 0';
		this.image.style.backgroundColor='currentColor';
		this.image.style.webkitMaskImage=mask;
		this.image.style.maskImage=mask;
		this.image.style.webkitMaskPosition='center';
		this.image.style.maskPosition='center';
		this.image.style.webkitMaskRepeat='no-repeat';
		this.image.style.maskRepeat='no-repeat';
		this.image.style.webkitMaskSize='contain';
		this.image.style.maskSize='contain';
	}
	private releaseScaledEntry():void{
		const entry=this.scaledEntry;
		if(!entry)return;
		this.scaledEntry=undefined;
		entry.refs=Math.max(0,entry.refs-1);
		revokeScaledEntry(entry);
	}
	private resetScaled():void{
		this.generation++;this.scaleKey='';this.pendingPixbuf=undefined;clearPixbuf(this.image);
		this.clearSymbolicFallback();
		this.releaseScaledEntry();
		this.scaledUrl=undefined;
		delete this.image.dataset.vgtkForceSize;
		this.image.style.objectFit='contain';
		this.image.style.objectPosition='center';
	}
	private applyReadyPixbuf(pixbuf:Pixbuf,symbolic:boolean):void{
		this.pendingPixbuf=undefined;
		this.clearSymbolicFallback();
		this.image.dataset.vgtkForceSize='ready';
		this.place();
		paintScaledGtkImage(this.image,pixbuf,symbolic);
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
	private applyScaledEntry(entry:CachedScaledIcon,generation:number,url:string,symbolic:boolean):Promise<void>|void{
		if(generation!==this.generation)return;
		if(!entry.url){
			if(this.scaledUrl){this.image.removeAttribute('srcset');this.image.src=url;}
			this.releaseScaledEntry();
			this.scaledUrl=undefined;
			this.sourceSize={width:entry.width,height:entry.height};
			this.updateDensity();
			if(!this.image.isConnected){
				this.pendingPixbuf={pixbuf:entry.pixbuf,symbolic};
				this.image.dataset.vgtkForceSize='ready';
				return;
			}
			if(this.image.complete&&this.image.naturalWidth>0){
				this.applyReadyPixbuf(entry.pixbuf,symbolic);
				return;
			}
			return (async()=>{
				try{await this.image.decode();}catch{}
				for(let frame=0;generation===this.generation&&!(this.image.complete&&this.image.naturalWidth>0)&&frame<120;frame++)
					await new Promise<void>(resolve=>this.element.ownerDocument.defaultView!.requestAnimationFrame(()=>resolve()));
				if(generation!==this.generation)return;
				if(!this.image.complete||!this.image.naturalWidth)throw Error('Scaled icon request did not settle');
				this.applyReadyPixbuf(entry.pixbuf,symbolic);
			})();
		}
		const prev=this.scaledEntry;
		if(prev!==entry){entry.refs++;this.scaledEntry=entry;}
		this.scaledUrl=entry.url;
		this.sourceSize={width:entry.width,height:entry.height};
		this.image.removeAttribute('srcset');this.image.src=entry.url;
		this.updateDensity();
		if(prev&&prev!==entry){
			prev.refs=Math.max(0,prev.refs-1);
			revokeScaledEntry(prev);
		}
		// Submenu items may be built before their popup connects to the DOM.
		// Defer painting until ResizeObserver/load fires on connection.
		if(!this.image.isConnected){
			this.pendingPixbuf={pixbuf:entry.pixbuf,symbolic};
			this.image.dataset.vgtkForceSize='ready';
			return;
		}
		const expected=entry.url;
		if(this.image.complete&&this.image.naturalWidth>0&&this.image.currentSrc===expected){
			this.applyReadyPixbuf(entry.pixbuf,symbolic);
			return;
		}
		// Firefox can reject decode() while srcset's new width candidate
		// replaces the request, even though that image subsequently loads.
		// The PNG was already decoded and validated above. Wait for the
		// actual scaled URL (not the former candidate) before painting.
		return (async()=>{
			try{await this.image.decode();}catch{/* responsive request may be superseded */}
			for(let frame=0;generation===this.generation&&!(this.image.complete&&this.image.naturalWidth>0&&this.image.currentSrc===expected)&&frame<120;frame++)
				await new Promise<void>(resolve=>this.element.ownerDocument.defaultView!.requestAnimationFrame(()=>resolve()));
			if(generation!==this.generation)return;
			if(!this.image.complete||!this.image.naturalWidth||this.image.currentSrc!==expected)throw Error('Scaled icon request did not settle');
			this.applyReadyPixbuf(entry.pixbuf,symbolic);
		})();
	}
	private forceSize():void{
		const logical=this.getProperty<number>('pixel-size');
		const scale=Math.max(1,Math.round(this.element.ownerDocument.defaultView?.devicePixelRatio??1));
		const surface=this.naturalSurface();
		if(!this.source||!surface&&(logical<=0||!this.getProperty('force-size')))return;
		const symbolic=this.symbolicSource();
		const key=JSON.stringify([this.source,logical,scale,symbolic,surface]);if(key===this.scaleKey)return;
		this.scaleKey=key;this.pendingPixbuf=undefined;clearPixbuf(this.image);this.clearSymbolicFallback();
		const generation=++this.generation,url=this.source;
		let parsed:URL;try{parsed=new URL(url,this.element.ownerDocument.baseURI);}catch{return;}
		if(!url.startsWith('data:image/png;')&&!(parsed.origin===this.element.ownerDocument.location.origin&&['blob:','http:','https:'].includes(parsed.protocol))){
			if(symbolic)this.applySymbolicFallback(url);
			return;
		}
		const onError=()=>{
			if(generation!==this.generation)return;
			if(this.scaledUrl){
				this.releaseScaledEntry();
				this.scaledUrl=undefined;
				this.image.src=url;
			}
			this.image.dataset.vgtkForceSize='fallback';
			this.image.removeAttribute('srcset');
			this.image.removeAttribute('sizes');
			if(symbolic)this.applySymbolicFallback(url);
			else{this.image.style.objectFit='contain';this.image.style.objectPosition='center';}
		};
		const cached=getCachedScaledIcon(key);
		if(cached){
			const settling=this.applyScaledEntry(cached,generation,url,symbolic);
			if(settling){
				this.image.dataset.vgtkForceSize='pending';
				void settling.catch(onError);
			}
			return;
		}
		this.image.dataset.vgtkForceSize='pending';
		let pending=scaledIconInflight.get(key);
		if(!pending){
			pending=(async():Promise<CachedScaledIcon>=>{
				const response=await fetch(url);if(!response.ok)throw Error('Icon unavailable');
				const bytes=new Uint8Array(await response.arrayBuffer());
				const source=await decodePixbufPng(bytes,{allowProfile:true});
				const factor=surface?(surface.factor??Math.min(1,(surface.limit??Infinity)/Math.max(source.width,source.height))):logical*scale/Math.max(source.width,source.height);
				const targetW=Math.max(1,Math.floor(.5+source.width*factor)),targetH=Math.max(1,Math.floor(.5+source.height*factor));
				let entry:CachedScaledIcon;
				if(targetW===source.width&&targetH===source.height){
					entry={width:source.width,height:source.height,pixbuf:source,refs:0,evicted:false};
				}else{
					const scaled=surface?scalePixbuf(source,targetW,targetH,'bilinear'):forceIconSize(source,logical,scale);
					const png=await encodePixbufPng(scaled,{fast:true});
					entry={url:URL.createObjectURL(new Blob([png],{type:'image/png'})),width:scaled.width,height:scaled.height,pixbuf:scaled,refs:0,evicted:false};
				}
				setCachedScaledIcon(key,entry);
				return entry;
			})();
			scaledIconInflight.set(key,pending);
			// Use two-arg .then() instead of .finally() so a rejected fetch
			// does not create a second unhandled promise rejection branch.
			const clearInflight=()=>{if(scaledIconInflight.get(key)===pending)scaledIconInflight.delete(key);};
			void pending.then(clearInflight,clearInflight);
		}
		void pending.then(entry=>this.applyScaledEntry(entry,generation,url,symbolic)).catch(onError);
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
		if(this.image.dataset.vgtkForceSize==='fallback'||this.symbolicFallback){
			this.image.removeAttribute('srcset');
			this.image.removeAttribute('sizes');
			this.syncBoxCrossFill();
			return;
		}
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
		if(this.pendingPixbuf&&this.image.complete&&this.image.naturalWidth>0){
			const pending=this.pendingPixbuf;
			this.applyReadyPixbuf(pending.pixbuf,pending.symbolic);
			return;
		}
		if(this.symbolicFallback)return;
		const ready=this.image.dataset.vgtkForceSize==='ready';
		if(!ready){
			if(this.image.style.objectFit!=='contain')this.image.style.objectFit='contain';
			if(this.image.style.objectPosition!=='center')this.image.style.objectPosition='center';
			return;
		}
		const css=getComputedStyle(this.image),px=(v:string)=>parseFloat(v)||0;
		const width=this.image.clientWidth-px(css.paddingLeft)-px(css.paddingRight);
		const height=this.image.clientHeight-px(css.paddingTop)-px(css.paddingBottom);
		const size=this.getProperty<number>('pixel-size'),source=this.sourceSize;
		const natural=this.naturalSurface();
		const scale=natural?1/natural.scale:source&&size>0?size/Math.max(source.width,source.height):1;
		const iw=source?source.width*scale:size,ih=source?source.height*scale:size;
		if(iw<=0||ih<=0||width<=0||height<=0)return;
		const dpr=Math.max(1,Math.round(this.element.ownerDocument.defaultView?.devicePixelRatio??1));
		// Use object-fit:none when exact centering in a larger allocation or
		// pixbufPaint (symbolic / software canvas) is needed; otherwise keep
		// contain on HiDPI exact-fit slots so Chromium never crops 2x pixbufs.
		const exactNone=this.symbolicSource()||canvasPaintEnabled(this.element.ownerDocument)||width>iw||height>ih||(dpr===1&&iw<=width&&ih<=height);
		if(!exactNone){
			if(this.image.style.objectFit!=='contain')this.image.style.objectFit='contain';
			if(this.image.style.objectPosition!=='center')this.image.style.objectPosition='center';
			return;
		}
		if(this.image.style.objectFit!=='none')this.image.style.objectFit='none';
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
			if(source){this.image.src=source;this.image.style.visibility='';}
			else{this.image.removeAttribute('src');this.image.style.visibility='hidden';}
		}else if(!source&&this.image.style.visibility!=='hidden'){
			this.image.style.visibility='hidden';
		}
		const resolvedSize=size>0?size:(storage.kind==='icon-name'?iconSizePixels(this.getProperty('icon-size')):0);
		const intrinsic=resolvedSize>0?resolvedSize+'px':'';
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
