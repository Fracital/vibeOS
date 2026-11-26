// GTK toolbar icons are requested at 16 logical pixels. Keep the actual
// scale-specific icon-theme result instead of enlarging the 1x source at 2x.
export type ToolbarIconUrls = [string | undefined, string | undefined];

export function toolbarIconUrl(urls: ToolbarIconUrls | undefined, dpr: number): string | undefined {
	return urls?.[Math.round(dpr) >= 2 ? 1 : 0] ?? urls?.[0];
}
