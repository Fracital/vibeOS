import type { FileSystem, IconLookup } from '../platform/types';
import type { FontService } from '../platform/choosers';
import type { XfconfChannel } from '../platform/xfconfChannel';
import type { ThemeEngine, ThemeResult } from './engine';
import {gtkTextFontOptions} from './guestText';
import type {TextFontOptions} from './textRasterizer';
import { parseFontDescription } from './fontDescription';
import { pangoPixelMetrics, readSfntVerticalMetrics, type SfntVerticalMetrics } from './fontMetrics';
import { redmondThemeCss } from './redmondTheme';
import {ini} from '../platform/guestIcons';

const sfntMetricsCache=new WeakMap<FileSystem,Map<string,Promise<SfntVerticalMetrics>>>();
const iconCssCache=new WeakMap<IconLookup,Map<string,Promise<string[]>>>();
const fontAliasesCache=new WeakMap<FileSystem,Promise<Map<string,string[]>>>();
const channelPrefetchCache=new WeakMap<XfconfChannel,Promise<void>>();
const loadedThemeCache=new WeakMap<ThemeEngine,Map<string,Promise<ThemeResult>>>();

function bytesEqual(a:Uint8Array,b:Uint8Array):boolean{
	if(a.byteLength!==b.byteLength)return false;
	for(let i=0;i<a.byteLength;i++)if(a[i]!==b[i])return false;
	return true;
}

function getFontAliases(fs:FileSystem):Promise<Map<string,string[]>>{
	let cached=fontAliasesCache.get(fs);
	if(!cached){
		cached=Promise.all(['60-generic.conf','60-latin.conf'].map(file=>fs.readFile('/etc/fonts/conf.d/'+file).then(b=>new TextDecoder().decode(b)).catch(()=>'')))
			.then(aliasFiles=>{
				const aliases=new Map<string,string[]>();
				for(const xml of aliasFiles)if(xml)for(const [key,values] of fontAliases(xml))aliases.set(key,values);
				return aliases;
			}).catch(err=>{fontAliasesCache.delete(fs);throw err;});
		fontAliasesCache.set(fs,cached);
	}
	return cached;
}

function ensureChannelPrefetched(channel:XfconfChannel):Promise<void>{
	if(typeof channel.prefetch!=='function')return Promise.resolve();
	let cached=channelPrefetchCache.get(channel);
	if(!cached){
		cached=channel.prefetch('/').catch(()=>{channelPrefetchCache.delete(channel);});
		channelPrefetchCache.set(channel,cached);
	}
	return cached;
}

async function loadTheme(engine:ThemeEngine,fs:FileSystem,theme:string,scope:string,preferDark:boolean):Promise<ThemeResult>{
	let cache=loadedThemeCache.get(engine);
	if(!cache){cache=new Map();loadedThemeCache.set(engine,cache);}
	const key=theme+'\x00'+(preferDark?'1':'0');
	let basePromise=cache.get(key);
	if(!basePromise){
		const lightPromise=preferDark?cache.get(theme+'\x000'):undefined;
		basePromise=(async()=>{
			if(lightPromise){
				try{
					const light=await lightPromise;
					const entry=light.sources[0];
					if(entry&&!entry.startsWith('resource:///')&&entry.endsWith('/gtk.css')){
						const darkEntry=entry.slice(0,-'/gtk.css'.length)+'/gtk-dark.css';
						let darkBytes:Uint8Array|undefined;
						try{darkBytes=await fs.readFile(darkEntry);}catch{/* no gtk-dark.css */}
						if(!darkBytes)return light;
						try{
							const lightBytes=await fs.readFile(entry);
							if(bytesEqual(darkBytes,lightBytes))return light;
						}catch{/* fall through to engine.load */}
					}
				}catch{/* fall through to engine.load */}
			}
			return engine.load(theme,'vgtk-theme',preferDark);
		})().catch(err=>{cache!.delete(key);throw err;});
		cache.set(key,basePromise);
	}
	const base=await basePromise;
	if(scope==='vgtk-theme')return base;
	return {...base,css:base.css.replaceAll('.vgtk-theme','.'+scope)};
}

export interface LiveThemeSnapshot {css:string; theme:string; font:string; unsupported:string[]; fonts:string[];namedColors:Record<string,string>;textFontOptions?:TextFontOptions;fontSizePx?:number;fontFamilyCss?:string;}
const paths=['/Net/ThemeName','/Gtk/FontName','/Net/IconThemeName','/Xft/DPI','/Xft/Antialias','/Xft/Hinting','/Xft/HintStyle','/Xft/RGBA','/Net/CursorBlink','/Net/CursorBlinkTime','/Gtk/KeynavUseCaret','/Gtk/CursorBlinkTimeout','/Gtk/ButtonImages','/Gtk/PrimaryButtonWarpsSlider','/Net/DndDragThreshold'];
export const structureCss=`
.vgtk-theme {user-select:none;-webkit-user-select:none;cursor:default}
.vgtk-theme input,.vgtk-theme textarea,.vgtk-theme [contenteditable],.vgtk-theme .g-textview {user-select:text;-webkit-user-select:text;cursor:text}
.vgtk-theme button,.vgtk-theme .g-button,.vgtk-theme .g-menuitem,.vgtk-theme .g-label {cursor:default}
.vgtk-theme a {cursor:pointer}
:where(.vgtk-theme .g-menubar) {border:none}
.vgtk-theme .g-menubar:not([hidden]) {display:flex;flex-direction:row;align-items:stretch;flex-shrink:0;padding:0;min-height:24px;box-sizing:border-box;border-top:none;border-left:none;border-right:none}
:where(.vgtk-theme .g-menubar > .g-menuitem:not([hidden])) {padding:4px 8px;margin:0;border:none;border-radius:0;box-shadow:none}
:where(.vgtk-theme .g-menubar > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is(:hover,[data-vgtk-menu-selected])) {background-color:var(--vgtk-color-theme_selected_bg_color,var(--gtk-selected-bg,#5294e2));color:var(--vgtk-color-theme_selected_fg_color,var(--gtk-selected-fg,#ffffff))}
.vgtk-theme .g-menubar > .g-menuitem:not([hidden]) {display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;white-space:nowrap;line-height:normal}
.vgtk-theme .g-menubar > .g-menuitem > .g-label:not([hidden]) {display:inline-flex;align-items:center;align-self:center;line-height:normal}
.vgtk-theme .g-menubar > .g-menuitem > .vgtk-menu-arrow {display:none}
.vgtk-theme.vgtk-menu-surface > .g-decoration {border:none!important;background:transparent!important}
:where(.vgtk-theme.vgtk-menu-surface > .g-decoration) {border-radius:2px;box-shadow:0 1px 3px rgba(0,0,0,0.22),0 0 0 1px var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.22)))}
.vgtk-theme.vgtk-menu-surface > .g-menu,.vgtk-theme .g-menu {overflow-x:hidden;overflow-y:auto}
:where(.vgtk-theme.vgtk-menu-surface > .g-menu) {border:none;border-radius:2px}
.vgtk-theme.vgtk-menubar-popup > .g-decoration,.vgtk-theme.vgtk-menubar-popup > .g-menu {border-top-left-radius:0!important;border-top-right-radius:0!important}
.vgtk-theme.vgtk-menubar-popup > .g-menu {padding:4px 0}
.vgtk-theme .g-menu > .g-menuitem:not([hidden]) {display:flex;align-items:center;min-height:24px;padding:3px 10px 3px 6px;box-sizing:border-box;line-height:normal}
.vgtk-theme .g-menu > .g-menuitem:focus,.vgtk-theme .g-menu > .g-menuitem:focus-visible {outline:none}
:where(.vgtk-theme .g-menu > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is([data-vgtk-menu-selected],:focus-visible)) {background-color:var(--vgtk-color-theme_selected_bg_color,var(--gtk-selected-bg,#5294e2));color:var(--vgtk-color-theme_selected_fg_color,var(--gtk-selected-fg,#ffffff))}
.vgtk-theme .g-menu > .g-menuitem > .g-label:not([hidden]) {display:inline-flex;align-items:center;align-self:center;line-height:normal}
.vgtk-theme .g-menu > .g-menuitem > .g-check:not([hidden]),.vgtk-theme .g-menu > .g-menuitem > .g-radio:not([hidden]) {width:16px;min-width:16px;height:16px;min-height:16px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;align-self:center}
.vgtk-theme .g-menu > .g-menuitem > .g-image {width:16px;min-width:16px;height:16px;object-fit:contain;flex-shrink:0;align-self:center}
.vgtk-theme .g-menu > .g-menuitem > .vgtk-menu-arrow:not([hidden]) {display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex-shrink:0;align-self:center}
.vgtk-theme .g-menu > .g-separator,.vgtk-theme .g-menu > [role="separator"] {min-height:1px;height:1px;margin:3px 0;padding:0;border:0;background-color:var(--vgtk-color-borders,var(--gtk-borders,rgba(128,128,128,0.25)))}
.vgtk-theme .g-menu .g-accelerator {margin-inline-start:auto;padding-inline-start:20px;opacity:0.65;white-space:nowrap;text-align:end}
.vgtk-theme.g-tooltip[hidden],.vgtk-theme .g-tooltip[hidden] {display:none!important}
:where(.vgtk-theme.g-tooltip,.vgtk-theme .g-tooltip) {background-color:var(--vgtk-color-theme_tooltip_bg_color,var(--gtk-tooltip-bg,rgba(35,39,46,0.94)));color:var(--vgtk-color-theme_tooltip_fg_color,var(--gtk-tooltip-fg,#ffffff));border:1px solid var(--vgtk-color-borders,rgba(0,0,0,0.3));border-radius:3px;max-width:420px}
.vgtk-theme button,.vgtk-theme input,.vgtk-theme select,.vgtk-theme textarea {font:inherit;color:inherit;box-sizing:content-box}
/* GTK widgets default to a transparent background; reset the browser UA ButtonFace
 * fill at zero specificity so theme rules that only clear background-image (such as
 * Adwaita spinbutton buttons) do not expose a light native button background. */
:where(.vgtk-theme button) {background-color:transparent}
.vgtk-theme input.g-entry-text,.vgtk-theme input.g-entry-text:focus,.vgtk-theme input.g-entry-text:focus-visible {border:0;background:transparent;padding:0;outline:none;box-shadow:none;border-radius:0}
.vgtk-theme .g-entry input {min-width:0}
.vgtk-theme .vgtk-entry-icon {padding:0;border:0;margin:0;min-height:0;min-width:0;background:transparent;box-shadow:none;background-size:16px 16px;background-repeat:no-repeat;background-position:center;mask-size:16px 16px;mask-repeat:no-repeat;mask-position:center;flex-shrink:0}
.vgtk-theme .vgtk-entry-icon.left {margin-right:6px}
.vgtk-theme .vgtk-entry-icon.right {margin-left:6px}
.vgtk-theme .g-entry {align-items:center}
.vgtk-theme .vgtk-sort-arrow {mask-size:16px 16px;mask-position:center;mask-repeat:no-repeat;background-size:16px 16px;background-repeat:no-repeat}
.vgtk-theme .g-button {font:inherit;color:var(--vgtk-color-theme_fg_color,inherit);text-align:center}
:where(.vgtk-theme .g-button:not(.g-checkbutton):not(.g-radiobutton):not(th):not([hidden])) {display:inline-flex;align-items:center;justify-content:center}
.vgtk-theme .g-treeview th.g-button:not([hidden]) {display:table-cell;vertical-align:middle}
:where(.vgtk-theme .g-button > img.g-image) {display:block}
:where(.vgtk-theme .g-button) {max-width:100%;padding:4px 12px;min-height:26px;box-sizing:border-box;border:1px solid var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.22)));border-radius:3px}
:where(.vgtk-theme .g-button:not(.flat):not(.g-checkbutton):not(.g-radiobutton):not(th)) {background-color:var(--vgtk-color-theme_bg_color,var(--gtk-bg,rgba(128,128,128,0.14)))}
:where(.vgtk-theme .g-button:not(:disabled):not([aria-disabled="true"]):hover) {background-color:rgba(128,128,128,0.18)}
:where(.vgtk-theme .g-button:not(:disabled):not([aria-disabled="true"]):is(:active,.checked)) {background-color:rgba(0,0,0,0.18);box-shadow:inset 0 1px 2px rgba(0,0,0,0.2)}
:where(.vgtk-theme .g-button.flat) {border-color:transparent;background-color:transparent;background-image:none;box-shadow:none}
:where(.vgtk-theme .g-button.flat:not(:disabled):not([aria-disabled="true"]):hover) {border-color:var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.22)));background-color:rgba(128,128,128,0.12)}
:where(.vgtk-theme .g-button.flat:not(:disabled):not([aria-disabled="true"]):is(:active,.checked)) {border-color:var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.22)));background-color:rgba(0,0,0,0.16);box-shadow:inset 0 1px 2px rgba(0,0,0,0.2)}
:where(.vgtk-theme .g-button.suggested-action:not(:disabled):not([aria-disabled="true"])) {background-color:var(--vgtk-color-theme_selected_bg_color,var(--gtk-selected-bg,#3584e4));color:var(--vgtk-color-theme_selected_fg_color,var(--gtk-selected-fg,#ffffff));border-color:var(--vgtk-color-theme_selected_bg_color,var(--gtk-selected-bg,#3584e4))}
:where(.vgtk-theme .g-button.destructive-action:not(:disabled):not([aria-disabled="true"])) {background-color:#e01b24;color:#ffffff;border-color:#c01c28}
:where(.vgtk-theme .g-button:is(:disabled,[aria-disabled="true"])) {opacity:0.55}
:where(.vgtk-theme .g-button > .g-label) {min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis}
:where(.vgtk-theme .g-entry) {background-color:var(--vgtk-color-theme_base_color,var(--gtk-base,rgba(0,0,0,0.14)));border:1px solid var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.28)));border-radius:3px;padding:4px 8px;min-height:26px;box-sizing:border-box}
:where(.vgtk-theme .g-grid) {min-width:0;min-height:0;box-sizing:border-box}
:where(.vgtk-theme .g-grid > *) {min-width:0;box-sizing:border-box}
:where(.vgtk-theme .g-box) {min-width:0;min-height:0;box-sizing:border-box}
:where(.vgtk-theme .g-entry,.vgtk-theme .g-combobox) {min-width:0;max-width:100%;box-sizing:border-box}
:where(.vgtk-theme .g-notebook,.vgtk-theme .g-notebook > .g-header,.vgtk-theme .g-notebook > .g-stack) {min-width:0;min-height:0;box-sizing:border-box}
:where(.vgtk-theme .g-notebook.frame) {border:1px solid var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.2)))}
:where(.vgtk-theme .g-notebook > .g-header,.vgtk-theme .g-notebook > .g-header > .g-tabs) {overflow:hidden;min-width:0;min-height:0}
:where(.vgtk-theme .g-notebook > .g-header > .g-tabs > .g-tab) {box-sizing:content-box;overflow:hidden}
:where(.vgtk-theme .g-notebook > .g-header > .g-tabs > .g-tab > .g-label) {min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vgtk-theme .g-checkbutton,.vgtk-theme .g-radiobutton {border:0;background:none;text-align:left;align-items:center;padding:0;box-shadow:none}
.vgtk-theme .g-checkbutton > .g-check,.vgtk-theme .g-radiobutton > .g-radio {margin-top:0;margin-bottom:0;align-self:center}
.vgtk-theme .g-checkbutton > .g-label,.vgtk-theme .g-radiobutton > .g-label {display:inline-flex;align-items:center;line-height:1.25;margin-top:0;margin-bottom:0;align-self:center}
.vgtk-theme .g-expander {display:flex;flex-direction:column;align-items:stretch;gap:4px}
.vgtk-theme .g-expander > .g-title {display:inline-flex;align-items:center;align-self:flex-start;gap:4px;border:0;background:none;padding:0;margin:0;box-shadow:none;text-align:left;color:inherit;font:inherit;cursor:default}
.vgtk-theme .g-expander > .g-title:focus:not(:focus-visible) {outline:none}
.vgtk-theme .g-expander > .g-content[hidden] {display:none}
:where(.vgtk-theme .g-check,.vgtk-theme .g-radio) {--vgtk-indicator-mask:none}
.vgtk-theme .g-check:not([hidden]),.vgtk-theme .g-radio:not([hidden]) {display:inline-flex;align-items:center;justify-content:center;position:relative;flex-shrink:0;background-position:center;background-repeat:no-repeat;background-size:contain}
.vgtk-theme .g-check.checked:not([hidden]) {--vgtk-indicator-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cpath fill='none' stroke='%23000' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round' d='M2.8 7.3L5.7 10.2L11.2 3.8'/%3E%3C/svg%3E")}
.vgtk-theme .g-check.inconsistent:not([hidden]) {--vgtk-indicator-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cpath fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round' d='M3 7H11'/%3E%3C/svg%3E")}
.vgtk-theme .g-radio.checked:not([hidden]) {--vgtk-indicator-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='3' fill='%23000'/%3E%3C/svg%3E")}
.vgtk-theme .g-checkbutton > .g-check.checked,.vgtk-theme .g-checkbutton > .g-check.inconsistent,.vgtk-theme .g-radiobutton > .g-radio.checked {color:var(--vgtk-color-theme_selected_fg_color,#ffffff)}
:where(.vgtk-theme .g-switch) {min-width:max-content;background-color:transparent;border:0;border-radius:12px;overflow:hidden}
.vgtk-theme .g-switch {box-sizing:border-box;background-repeat:no-repeat;background-position:center}
.vgtk-theme .g-notebook > .g-stack > *,.vgtk-theme .g-notebook .g-tab {transition:none}
/* -gtk-icon-source:none draws no indicator. A lone mask-image:none disables
 * masking and filled the whole box with currentColor (unchecked menu checks
 * and radios showed as solid squares); in a layer list none is a transparent
 * layer, so the empty second layer leaves nothing without an icon. */
.vgtk-theme .g-check::after,.vgtk-theme .g-radio::after {content:'';position:absolute;inset:0;-webkit-mask-image:var(--vgtk-indicator-mask),linear-gradient(transparent,transparent);mask-image:var(--vgtk-indicator-mask),linear-gradient(transparent,transparent);-webkit-mask-position:center;mask-position:center;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-size:contain;mask-size:contain;background-color:currentColor;pointer-events:none}
.vgtk-theme .g-iconview .g-cell.selected,.vgtk-theme .g-treeview .g-row.selected {background-color:var(--vgtk-color-theme_selected_bg_color,transparent);color:var(--vgtk-color-theme_selected_fg_color,inherit)}
.vgtk-theme .g-label {justify-content:center}
/* gtk_window_get_preferred_size ignores the window node's CSS padding.
 * gtk_dialog_update_spacings instead applies GtkDialog's style properties
 * to the internal content box and action area. */
.vgtk-theme .g-dialog[data-vgtk] {padding:var(--vgtk-window-border-width,0px);margin:0;box-sizing:border-box!important;min-width:0;min-height:0;max-width:100%;overflow:hidden}
.vgtk-theme .g-dialog[data-vgtk] > .g-box {padding:0;min-width:0;min-height:0;max-width:100%;box-sizing:border-box}
.vgtk-theme .g-dialog[data-vgtk] .dialog-content-area {padding:8px 10px;min-width:0;min-height:0;max-width:100%;flex:1 1 auto;overflow-x:hidden;overflow-y:auto;box-sizing:border-box}
.vgtk-theme .g-dialog[data-vgtk] .dialog-content-area:has(> .g-notebook) {padding:6px 6px 0;overflow:hidden}
.vgtk-theme .g-dialog[data-vgtk] .dialog-content-area > * {min-width:0;max-width:100%;box-sizing:border-box}
.vgtk-theme .g-dialog[data-vgtk] .dialog-content-area .g-label {max-width:100%;overflow-wrap:anywhere}
.vgtk-theme .g-dialog[data-vgtk] .dialog-action-area,.vgtk-theme .g-dialog[data-vgtk] .g-dialog-actions {padding:8px 10px 10px 10px;box-sizing:border-box;min-width:0;max-width:100%;flex-wrap:wrap}
.vgtk-theme .g-dialog[data-vgtk] .dialog-action-area:not(.linked),.vgtk-theme .g-dialog[data-vgtk] .g-dialog-actions:not(.linked) {gap:var(--vgtk-dialog-button-spacing,6px)!important}
.vgtk-theme .g-dialog[data-vgtk] .dialog-action-area:not(.linked) > .g-button,.vgtk-theme .g-dialog[data-vgtk] .g-dialog-actions:not(.linked) > .g-button {flex:0 0 auto;min-width:72px;box-sizing:border-box}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-content-area {padding:14px 18px 14px;overflow:visible}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area {padding:6px 12px 12px;width:100%;box-sizing:border-box}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area.linked {padding:0;margin:0;flex-wrap:nowrap;gap:0!important}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area.linked > .g-button {flex:1 1 0px;min-width:0;margin:0;border-radius:0;border-bottom-width:0;box-sizing:border-box}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area.linked > .g-button:first-child {border-left-width:0}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area.linked > .g-button:last-child {border-right-width:0}
.vgtk-theme .g-messagedialog[data-vgtk] .dialog-action-area .g-button {min-height:34px;padding:6px 12px;font-size:inherit}
:where(.vgtk-theme fieldset.g-frame) {margin:0;padding:4px 6px 6px;border:1px solid var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.2)));border-radius:0;min-width:0;box-sizing:border-box}
:where(.vgtk-theme fieldset.g-frame.flat) {border:0;padding:0}
:where(.vgtk-theme fieldset.g-frame > legend.g-label) {padding:0 4px;margin:0;color:inherit;font:inherit}
.vgtk-theme {--vgtk-icon-opacity:1}
.vgtk-theme img.g-image:not([data-vgtk-symbolic-source]) {opacity:var(--vgtk-icon-opacity)}
:where(.vgtk-theme .g-calendar) {background-color:var(--vgtk-color-theme_base_color,var(--gtk-base,var(--vgtk-color-theme_bg_color,#ffffff)));color:var(--vgtk-color-theme_text_color,var(--gtk-text,var(--vgtk-color-theme_fg_color,#2e3436)));border:1px solid var(--vgtk-color-borders,var(--gtk-borders,rgba(0,0,0,0.2)));box-shadow:0 2px 6px rgba(0,0,0,0.18)}
.vgtk-theme .g-calendar[data-vgtk] {padding:4px 6px;border-radius:0}
.vgtk-theme .g-calendar,.vgtk-theme .g-calendar:focus,.vgtk-theme .g-calendar:focus-visible {outline:none}
.vgtk-theme .g-dialog:focus,.vgtk-theme .g-dialog:focus-visible,.vgtk-theme .g-window:focus,.vgtk-theme .g-window:focus-visible {outline:none}
.vgtk-theme .g-calendar > .g-header {gap:2px;height:22px;padding:0 2px 3px;margin:0;border:none}
.vgtk-theme .g-calendar > .g-header > .g-label {flex:0 1 auto;text-align:center;font-size:12px;font-weight:400;line-height:18px;padding:0 2px}
.vgtk-theme .g-calendar > .g-header > .g-button {min-width:16px;min-height:18px;padding:0 4px;font-size:12px;line-height:18px;background:transparent;border:none;border-radius:0;box-shadow:none;cursor:default}
.vgtk-theme .g-calendar > .g-header > .g-button:hover {background-color:var(--vgtk-color-theme_bg_color,var(--gtk-bg,rgba(128,128,128,0.18)))}
.vgtk-theme .g-calendar > .g-grid {gap:1px 2px;align-items:center;justify-items:stretch}
.vgtk-theme .g-calendar .day-name {text-align:center;font-size:11px;line-height:16px;padding:1px 3px;opacity:0.75}
.vgtk-theme .g-calendar .week-number {text-align:center;font-size:11px;line-height:18px;padding:1px 4px;opacity:0.65}
.vgtk-theme .g-calendar .g-day {background:transparent;border:none;border-radius:0;padding:1px 4px;min-width:24px;height:20px;font-size:12px;line-height:18px;box-sizing:border-box;text-align:center;color:inherit;cursor:default}
.vgtk-theme .g-calendar .g-day:hover {background-color:var(--vgtk-color-theme_bg_color,var(--gtk-bg,rgba(128,128,128,0.18)))}
.vgtk-theme .g-calendar .g-day.other-month {opacity:0.4}
.vgtk-theme .g-calendar .g-day.selected {background-color:var(--vgtk-color-theme_selected_bg_color,var(--gtk-selected-bg,#5294e2));color:var(--vgtk-color-theme_selected_fg_color,var(--gtk-selected-fg,#ffffff));font-weight:400;border-radius:0}
.vgtk-theme .g-calendar .g-day.marked {font-weight:700;text-decoration:underline}
.vgtk-theme .g-scrolledwindow:has(> .g-textview) {background-color:var(--vgtk-color-theme_base_color,var(--gtk-base,#404552))}
.vgtk-theme .g-scrolledwindow,.vgtk-theme .g-textview {scrollbar-width:thin;scrollbar-color:rgba(255,255,255,0.28) transparent}
.vgtk-theme .g-text-gutter {flex:0 0 auto;min-width:2.6em;padding:0 6px 0 8px;text-align:right;font-family:monospace;color:var(--vgtk-color-insensitive_fg_color,rgba(128,128,128,0.75));background-color:var(--vgtk-color-theme_bg_color,rgba(128,128,128,0.08));border-right:1px solid var(--vgtk-color-borders,rgba(128,128,128,0.25));user-select:none;-webkit-user-select:none;cursor:default;white-space:pre;line-height:inherit;box-sizing:border-box}
.vgtk-theme .g-text-gutter[hidden] {display:none!important}
.vgtk-theme .g-text-line-current {background-color:rgba(128,128,128,0.12)}
`;
/** Read Fontconfig's ordered prefer lists, not host OS font defaults. */
export function fontAliases(xml:string):Map<string,string[]>{
	const aliases=new Map<string,string[]>();
	for(const m of xml.matchAll(/<alias\b[^>]*>([\s\S]*?)<\/alias>/g)){
		const body=m[1],first=/<family>([^<]+)<\/family>/.exec(body)?.[1],prefer=/<prefer>([\s\S]*?)<\/prefer>/.exec(body)?.[1];
		if(first&&prefer)aliases.set(first.trim().toLowerCase(),[...prefer.matchAll(/<family>([^<]+)<\/family>/g)].map(v=>v[1].trim()));
	}
	return aliases;
}
// Each process with a preference uses its own non-nested theme root
// class on every dock, window, menu and transient. The caller owns
// mounting/unmounting that scope; do not add the global vgtk-theme
// class to those roots or its unrelated rules would also match.
export interface LiveThemeScope {scope:string;preferDark?:boolean;ignoreXsettings?:boolean;environment?:Readonly<Record<string,string>>;}
// gtk_settings_init loads settings.ini files in this order. The installed
// guest can override GParamSpec defaults even without an xsettings manager.
export async function readDefaultGtkSettings(fs:Pick<FileSystem,'readFile'>,env:Readonly<Record<string,string>>={}){
	const files=['/usr/share/gtk-3.0/settings.ini','/etc/gtk-3.0/settings.ini',
		...(env.XDG_CONFIG_DIRS||'/etc/xdg').split(':').filter(p=>p.startsWith('/')).map(p=>p+'/gtk-3.0/settings.ini')];
	const home=env.XDG_CONFIG_HOME?.startsWith('/')?env.XDG_CONFIG_HOME:env.HOME?env.HOME+'/.config':undefined;
	if(home)files.push(home+'/gtk-3.0/settings.ini');
	const settings=new Map<string,string>();
	for(const file of files){
		try{for(const [key,value] of ini(new TextDecoder().decode(await fs.readFile(file))).get('Settings')??[])settings.set(key,value);}catch{/* optional file */}
	}
	const numeric=(key:string,otherwise:number)=>{const value=settings.get(key);return value!==undefined&&/^-?\d+$/.test(value)?Number(value):otherwise;};
	const themeOverride=env.GTK_THEME||undefined;
	const variant=themeOverride?.lastIndexOf(':')??-1;
	const theme=themeOverride?(variant>=0?themeOverride.slice(0,variant):themeOverride):settings.get('gtk-theme-name')||'Adwaita';
	const preferDark=themeOverride?variant>=0&&themeOverride.slice(variant+1)==='dark':/^(true|1)$/i.test(settings.get('gtk-application-prefer-dark-theme')??'');
	const dpi=numeric('gtk-xft-dpi',-1);
	return {theme,font:settings.get('gtk-font-name')||'Sans 10',icon:settings.get('gtk-icon-theme-name')||'Adwaita',dpi:dpi>0?dpi/1024:96,
		antialias:numeric('gtk-xft-antialias',-1),hinting:numeric('gtk-xft-hinting',-1),hintStyle:settings.get('gtk-xft-hintstyle')||'',rgba:settings.get('gtk-xft-rgba')||'',preferDark,themeOverride:!!themeOverride,cursorBlink:!/^(false|0)$/i.test(settings.get('gtk-cursor-blink')??''),cursorBlinkTime:numeric('gtk-cursor-blink-time',1200),cursorBlinkTimeout:numeric('gtk-cursor-blink-timeout',10),keynavUseCaret:/^(true|1)$/i.test(settings.get('gtk-keynav-use-caret')??''),buttonImages:/^(true|1)$/i.test(settings.get('gtk-button-images')??''),primaryButtonWarpsSlider:!/^(false|0)$/i.test(settings.get('gtk-primary-button-warps-slider')??''),longPressTime:numeric('gtk-long-press-time',500),dragThreshold:numeric('gtk-dnd-drag-threshold',8)};
}
export class LiveTheme {
	private generation=0;
	private current?:Promise<void>;
	private subscription?:number;
	private disposed=false;
	private readonly scope:string;
	private preferDark?:boolean;
	private ignoreXsettings:boolean;
	private environment:Readonly<Record<string,string>>;
	private fontUrls=new Map<string,{url:string;releaseId:string}>();
	private lastSignature?:string;
	constructor(private readonly channel:XfconfChannel,private readonly fs:FileSystem,private readonly fonts:FontService,private readonly engine:ThemeEngine,private readonly install:(snapshot:LiveThemeSnapshot)=>Promise<void>,private readonly setIcons:(theme:string)=>void,private readonly icons?:IconLookup,private readonly language='',options:LiveThemeScope={scope:'vgtk-theme'}){
		if(!/^[a-zA-Z_][\w-]*$/.test(options.scope))throw Error('Invalid live theme scope');
		this.scope=options.scope;this.preferDark=options.preferDark;this.ignoreXsettings=!!options.ignoreXsettings;this.environment=options.environment??{};
	}
	async setPreferDark(value:boolean):Promise<void>{
		await this.configure({preferDark:value});
	}
	async configure(options:Omit<LiveThemeScope,'scope'>):Promise<void>{
		if(this.disposed)throw Error('Disposed live GTK theme');
		const dark=options.preferDark??this.preferDark,ignore=options.ignoreXsettings??this.ignoreXsettings,env=options.environment??this.environment;
		const changed=dark!==this.preferDark||ignore!==this.ignoreXsettings||ignore&&env!==this.environment;
		this.preferDark=dark;this.ignoreXsettings=ignore;this.environment=env;
		if(ignore&&this.subscription!==undefined){this.channel.disconnect(this.subscription);this.subscription=undefined;}
		if(changed&&this.current)this.refresh();
		await this.ensure();
	}
	async ensure():Promise<void>{
		if(this.disposed)throw Error('Disposed live GTK theme');
		if(!this.ignoreXsettings&&this.subscription===undefined)this.subscription=this.channel.connect('property-changed',(_c,path)=>{if(paths.includes(path))void this.refresh().catch(console.error);});
		if(!this.current)this.refresh();
		for(;;){const current=this.current!;await current;if(current===this.current)return;}
	}
	private refresh():Promise<void>{
		const generation=++this.generation;
		const pending=this.compile(generation);
		this.current=pending;
		void pending.catch(()=>{if(this.current===pending)this.current=undefined;});
		return pending;
	}
	private async compile(generation:number):Promise<void>{
		const defaults=this.ignoreXsettings?await readDefaultGtkSettings(this.fs,this.environment):undefined;
		if(!defaults)await ensureChannelPrefetched(this.channel);
		const [themeName,fontName,iconName,dpiValue,antialias,hinting,hintStyle,rgba,cursorBlink,cursorBlinkTime,keynavUseCaret,cursorBlinkTimeout,buttonImages,primaryButtonWarpsSlider,dragThreshold]=defaults?[defaults.theme,defaults.font,defaults.icon,defaults.dpi,defaults.antialias,defaults.hinting,defaults.hintStyle,defaults.rgba,defaults.cursorBlink,defaults.cursorBlinkTime,defaults.keynavUseCaret,defaults.cursorBlinkTimeout,defaults.buttonImages,defaults.primaryButtonWarpsSlider,defaults.dragThreshold]:await Promise.all([
			this.channel.getProperty<string>(paths[0],'Adwaita'),this.channel.getProperty<string>(paths[1],'Sans 10'),
			this.channel.getProperty<string>(paths[2],'Tango'),this.channel.getProperty<number>(paths[3],96),
			this.channel.getProperty<number>(paths[4],-1),this.channel.getProperty<number>(paths[5],-1),
			this.channel.getProperty<string>(paths[6],''),this.channel.getProperty<string>(paths[7],''),this.channel.getProperty<boolean>(paths[8],true),this.channel.getProperty<number>(paths[9],1200),this.channel.getProperty<boolean>(paths[10],false),this.channel.getProperty<number>(paths[11],10),this.channel.getProperty<boolean>(paths[12],true),this.channel.getProperty<boolean>(paths[13],true),this.channel.getProperty<number>(paths[14],8),
		]);
		const theme=themeName??'Adwaita',font=fontName??'Sans 10',dpi=typeof dpiValue==='number'&&dpiValue>0?dpiValue:96;
		const resolvedIconTheme=iconName??'Tango';
		const effectivePreferDark=defaults?.themeOverride?defaults.preferDark:this.preferDark??defaults?.preferDark??false;
		const longPressTime=defaults?.longPressTime??500;
		const signature=JSON.stringify([this.scope,theme,effectivePreferDark,font,resolvedIconTheme,dpi,antialias,hinting,hintStyle,rgba,cursorBlink,cursorBlinkTime,keynavUseCaret,cursorBlinkTimeout,buttonImages,primaryButtonWarpsSlider,dragThreshold,longPressTime,this.language]);
		if(signature===this.lastSignature)return;
		const description=parseFontDescription(font);
		const [catalog,aliases]=await Promise.all([
			this.fonts.list(),
			getFontAliases(this.fs),
		]);
		const families=description.families.flatMap(f=>[f,...(aliases.get(f.toLowerCase()==='sans'?'sans-serif':f.toLowerCase())??[])]);
		const selected=families.map(name=>catalog.find(f=>f.name.toLowerCase()===name.toLowerCase())).find(Boolean);
		if(!selected)throw Error('No guest font matching '+font);
		const faces=selected.faces;
		const face=faces.reduce((a,b)=>Math.abs(b.weight-description.weight)<Math.abs(a.weight-description.weight)?b:a);
		let sfntByPath=sfntMetricsCache.get(this.fs);
		if(!sfntByPath){sfntByPath=new Map();sfntMetricsCache.set(this.fs,sfntByPath);}
		let sfntPromise=sfntByPath.get(face.path);
		if(!sfntPromise){
			sfntPromise=this.fs.readFile(face.path).then(readSfntVerticalMetrics).catch(err=>{sfntByPath!.delete(face.path);throw err;});
			sfntByPath.set(face.path,sfntPromise);
		}
		const allFaces=this.scope==='vgtk-theme'?catalog.flatMap(family=>family.faces.map(f=>({family,f}))):[];
		const [sfntMetrics,fontEntries,result]=await Promise.all([
			sfntPromise,
			Promise.all(allFaces.map(async({family,f})=>{
				let lease=this.fontUrls.get(f.path);
				if(!lease){
					lease=await this.fs.openUrl(f.path);
					if(this.disposed||generation!==this.generation){this.fs.releaseUrl(lease.releaseId);return '';}
					this.fontUrls.set(f.path,lease);
				}
				return '@font-face{font-family:'+JSON.stringify(family.name)+';src:url('+JSON.stringify(lease.url)+');font-weight:'+f.weight+';font-style:'+(/italic/i.test(f.style)?'italic':/oblique/i.test(f.style)?'oblique':'normal')+'}';
			})),
			loadTheme(this.engine,this.fs,theme,this.scope,effectivePreferDark),
		]);
		if(this.disposed||generation!==this.generation)return;
		const metrics=pangoPixelMetrics(sfntMetrics,description.size,dpi,description.absolute);
		const declarations=fontEntries.filter(Boolean);
		this.setIcons(resolvedIconTheme);
		const iconCss:string[]=[];
		if(this.icons){
			let iconCache=iconCssCache.get(this.icons);
			if(!iconCache){iconCache=new Map();iconCssCache.set(this.icons,iconCache);}
			let baseRulesPromise=iconCache.get(resolvedIconTheme);
			if(!baseRulesPromise){
				const iconsRef=this.icons;
				const iconThemeOpt={theme:resolvedIconTheme};
				const spinPairs=[['down',['value-decrease-symbolic','list-remove-symbolic']],['up',['value-increase-symbolic','list-add-symbolic']]] as const;
				const entryNames=['edit-find-symbolic','edit-clear-symbolic','go-up-symbolic','go-down-symbolic','dialog-error-symbolic','pan-up-symbolic','pan-down-symbolic','pan-start-symbolic','pan-end-symbolic'] as const;
				const arrowPairs=[['ltr','pan-end-symbolic'],['rtl','pan-start-symbolic']] as const;
				baseRulesPromise=Promise.all([
					Promise.all(spinPairs.flatMap(([direction,names])=>[1,2].map(async scale=>{
						let icon;
						for(const name of names){icon=await iconsRef.lookup(name,16,scale,iconThemeOpt);if(icon)break;}
						if(!icon?.symbolic)return '';
						const rule='.vgtk-theme .g-spinbutton .'+direction+' .vgtk-spin-symbol{font-size:0;background-color:currentColor;mask:url('+JSON.stringify(icon.url)+') center / 16px 16px no-repeat;}';
						return scale===1?rule:'@media(min-resolution:2dppx){'+rule+'}';
					}))),
					Promise.all(entryNames.flatMap(name=>[1,2].map(async scale=>{
						const icon=await iconsRef.lookup(name,16,scale,iconThemeOpt);
						if(!icon)return '';
						const selector='.vgtk-theme :is(.vgtk-entry-icon,.vgtk-sort-arrow)[data-icon-name='+JSON.stringify(name)+']';
						const url='url('+JSON.stringify(icon.url)+')';
						const rule=selector+'{'+(icon.symbolic?'background-color:currentColor;mask-image:'+url+';--vgtk-symbolic-png:'+url:'background-image:'+url+';--vgtk-entry-png:'+url)+';}';
						return scale===1?rule:'@media(min-resolution:2dppx){'+rule+'}';
					}))),
					Promise.all(arrowPairs.flatMap(([direction,name])=>[1,2].map(async scale=>{
						const icon=await iconsRef.lookup(name,16,scale,iconThemeOpt);
						if(!icon)return '';
						const url='url('+JSON.stringify(icon.url)+')',rule='.vgtk-theme .vgtk-menu-arrow:dir('+direction+'){'+(icon.symbolic?'background-color:currentColor;mask:'+url+' center / 16px 16px no-repeat;--vgtk-symbolic-png:'+url:'background:'+url+' center / 16px 16px no-repeat;--vgtk-entry-png:'+url)+';}';
						return scale===1?rule:'@media(min-resolution:2dppx){'+rule+'}';
					}))),
				]).then(([a,b,c])=>[...a,...b,...c].filter(Boolean)).catch(err=>{iconCache!.delete(resolvedIconTheme);throw err;});
				iconCache.set(resolvedIconTheme,baseRulesPromise);
			}
			const baseRules=await baseRulesPromise;
			for(const r of baseRules)iconCss.push(this.scope==='vgtk-theme'?r:r.replaceAll('.vgtk-theme','.'+this.scope));
		}
		if(this.disposed||generation!==this.generation)return;
		const isRedmond = theme === 'RedmondXP' || theme === 'Redmond';
		const fontFamilyCss = isRedmond
			? 'Tahoma, "MS Sans Serif", "Open Sans", sans-serif'
			: (/^sans(?:-serif)?$/i.test(selected.name)?'"Open Sans",sans-serif':JSON.stringify(selected.name)+',"Open Sans",sans-serif');
		const effectiveFontPx = isRedmond ? 11 : metrics.px;
		const effectiveLineHeightPx = isRedmond ? 14 : metrics.height;
		const scopedStructure=this.scope==='vgtk-theme'?structureCss:structureCss.replaceAll('.vgtk-theme','.'+this.scope);
		const rootFontCss=this.scope==='vgtk-theme'?':root{--vgtk-font-size:'+effectiveFontPx+'px;--gtk-font-size:'+effectiveFontPx+'px;--vgtk-font-family:'+fontFamilyCss+';--gtk-font-family:'+fontFamilyCss+'}\n':'';
		if(this.scope==='vgtk-theme'&&typeof document!=='undefined'&&document.documentElement){
			const rootStyle=document.documentElement.style;
			rootStyle.setProperty('--vgtk-font-size',effectiveFontPx+'px');
			rootStyle.setProperty('--gtk-font-size',effectiveFontPx+'px');
			rootStyle.setProperty('--vgtk-font-family',fontFamilyCss);
			rootStyle.setProperty('--gtk-font-family',fontFamilyCss);
		}
		const themePolish = redmondThemeCss(theme, this.scope);
		const css=iconCss.join('\n')+'\n'+declarations.join('\n')+'\n'+scopedStructure+'\n'+rootFontCss+'.'+this.scope+'{--vgtk-button-images:'+(buttonImages?'1':'0')+';--vgtk-primary-button-warps-slider:'+(primaryButtonWarpsSlider===false?'0':'1')+';--vgtk-long-press-time:'+longPressTime+';--vgtk-dnd-drag-threshold:'+(dragThreshold??8)+';--vgtk-keynav-use-caret:'+(keynavUseCaret?'1':'0')+';--vgtk-cursor-blink:'+(cursorBlink===false?'0':'1')+';--vgtk-cursor-blink-time:'+(cursorBlinkTime??1200)+';--vgtk-cursor-blink-timeout:'+(cursorBlinkTimeout??10)+';--vgtk-point-size:'+dpi/72+'px;--vgtk-font-size:'+effectiveFontPx+'px;--vgtk-font-family:'+fontFamilyCss+';--vgtk-monospace:"Inconsolata",monospace;font-family:var(--vgtk-font-family);font-size:'+effectiveFontPx+'px;font-weight:'+description.weight+';font-style:'+description.style+';line-height:'+effectiveLineHeightPx+'px}\n'+result.css+themePolish;
		await this.install({css,theme,font,unsupported:[...description.unsupported,...result.unsupported],fonts:[effectiveFontPx+'px '+JSON.stringify(selected.name)],namedColors:result.namedColors,textFontOptions:gtkTextFontOptions(font,dpi,this.language,antialias??-1,hinting??-1,hintStyle,rgba),fontSizePx:effectiveFontPx,fontFamilyCss});
		if(!this.disposed&&generation===this.generation)this.lastSignature=signature;
	}
	dispose():void{
		this.disposed=true;this.generation++;
		if(this.subscription!==undefined)this.channel.disconnect(this.subscription);
		for(const lease of this.fontUrls.values())this.fs.releaseUrl(lease.releaseId);
		this.fontUrls.clear();
	}
}
