// Root pixmap of the process-local Broadway GDK display, not the composed
// desktop. gdkwindow-broadway.c:_gdk_broadway_screen_init_root_window
// sets id=0, origin=(0,0), viewable and screen dimensions. Its
// ref_cairo_surface lazily calls _gdk_broadway_server_create_surface;
// broadway-wasm-host.c:broadway_wasm_shm_create uses g_malloc0 and
// CAIRO_FORMAT_ARGB32. Toplevels have independent surfaces and no draw
// path targets this root. A native session controller owns this root
// just as the original xfce4-session process owns its GdkWindow.
import type {RootScreenshot} from '../vgtk/platform/rootWindow';
export type {RootScreenshot,RootWindowProvider} from '../vgtk/platform/rootWindow';
type Geometry={width:number;height:number;scale:number};

export class BroadwayRootBacking {
	private geometry?:Geometry;
	private pixels?:Uint8Array;
	private closed=false;
	// Screen resize/scale changes invalidate the backing as in
	// _gdk_broadway_window_resize_surface. No browser canvas read or
	// screenshot replay: a fresh ARGB32 allocation is transparent.
	capture(screen:Geometry|undefined):RootScreenshot|undefined {
		if(this.closed||!screen)return undefined;
		const {width,height,scale}=screen;
		if(![width,height,scale].every(Number.isSafeInteger)||width<1||height<1||
			(scale!==1&&scale!==2)||width*height*scale*scale>0x1fffffff)return undefined;
		if(!this.geometry||this.geometry.width!==width||this.geometry.height!==height||this.geometry.scale!==scale){
			this.geometry={...screen};this.pixels=undefined;
		}
		// Root window and screen coincide at origin 0. The screenshot's
		// rectangle intersection is the full root; convert premultiplied
		// transparent ARGB32 to straight RGBA (all four channels are zero).
		const w=width*scale,h=height*scale;
		this.pixels??=new Uint8Array(w*h*4);
		return {width:w,height:h,rgba:this.pixels.slice(),displayName:'Broadway'};
	}
	dispose(){this.closed=true;this.geometry=undefined;this.pixels=undefined;}
}
