// GTK toolbar icons are requested at 16 logical pixels. Keep the actual
// scale-specific icon-theme result instead of enlarging the 1x source at 2x.
export type ToolbarIconUrls = [string | undefined, string | undefined];

export function toolbarIconUrl(urls: ToolbarIconUrls | undefined, dpr: number): string | undefined {
	return urls?.[Math.round(dpr) >= 2 ? 1 : 0] ?? urls?.[0];
}

// The initial Glade edit-clear asset is replaced only when its resolved
// theme/scale source changes. Reapplying the same URL would invalidate the
// shared pixbuf canvas on every process snapshot.
export interface InitialClearIcon { url:string; symbolic:boolean }
export function applyInitialClearIcon(
 previous:InitialClearIcon|undefined,
 icons:readonly (InitialClearIcon|undefined)[]|undefined,
 dpr:number,
 apply:(url:string,symbolic:boolean)=>void,
):InitialClearIcon|undefined {
 const next=icons?.[dpr>=2?1:0]??icons?.[0];
 if(!next||(previous?.url===next.url&&previous.symbolic===next.symbolic))return previous;
 apply(next.url,next.symbolic);
 return next;
}
