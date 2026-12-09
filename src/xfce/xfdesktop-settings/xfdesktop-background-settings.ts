// xfdesktop 4.21.1, settings/xfdesktop-background-settings.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// Worker translation and vgtk view contract. Deferred exact GdkPixbuf
// resampling, GLib collation/MIME parity, XFW per-window mapping (host must
// expose the real instance window ID), and GTK file chooser/cell fidelity.
// Video callbacks and X11-only active-window fallback are excluded by WASM
// build options. The upstream function inventory is in PORT_STATUS.md.
import type { FileSystem, XfconfChannel, WorkspaceInfo, WindowInfo, PlatformServices, FileUrl, Unsubscribe } from '../../vgtk/platform';
import type { MonitorInfo } from '../../vgtk/display';
import type { SettingsBindings } from './bindings';

export const DEFAULT_BACKDROP = "/usr/share/wallpapers/darcy/darcy's room.jpeg";

export const SINGLE_WORKSPACE_MODE = '/backdrop/single-workspace-mode';
export const SINGLE_WORKSPACE_NUMBER = '/backdrop/single-workspace-number';
export enum ImageStyle { None, Centered, Tiled, Stretched, Scaled, Zoomed, SpanningScreens }
export enum ColorStyle { Solid, HorizontalGradient, VerticalGradient, Transparent }
export enum Period { Seconds, Minutes, Hours, Startup, Hourly, Daily, Chronological }
export interface BackgroundTarget {
	screen: number;
	monitor: number;
	workspace: number;
	monitor_name: string | null;
	// XF_DEBUG in xfdesktop-background-settings.c, set when -e/--enable-debug
	// called xfdesktop_debug_set (TRUE); line numbers are the wasm build's
	xf_debug?: (line: number, func: string, message: string) => void;
}
export interface XfdesktopBackgroundSettings extends BackgroundTarget {
	settings: SettingsBindings;
	image_list_loaded: boolean;
	selected_items: string[];
	last_image_signal_id?: number;
}

const childPath = (dir: string, name: string) => dir.replace(/\/$/, '') + '/' + name;
const dirname = (file: string) => file.slice(0, file.lastIndexOf('/')) || '/';

// Guest stat does not yet provide GIO content type. Inspect bytes rather
// than treating arbitrary filename extensions as valid wallpaper images.
export async function image_mime_type(fs: FileSystem, path: string, mime?: string): Promise<string | undefined> {
	if (mime?.startsWith('image/')) return mime;
	if (mime) return undefined;
	const data = await fs.readFile(path);
	const start = new TextDecoder().decode(data.subarray(0, 512));
	if (data[0] === 137 && start.slice(1,4) === 'PNG') return 'image/png';
	if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
	if (/^GIF8[79]a/.test(start)) return 'image/gif';
	if (start.startsWith('RIFF') && start.slice(8,12) === 'WEBP') return 'image/webp';
	if (start.startsWith('BM')) return 'image/bmp';
	if (/^(II\*\0|MM\0\*)/.test(start)) return 'image/tiff';
	if (/<svg(?:\s|>)/.test(start)) return 'image/svg+xml';
	return undefined;
}

export async function path_has_image_files(fs: FileSystem, dir: string): Promise<boolean> {
	let entries: string[];
	try { entries = await fs.readDir(dir); } catch { return false; }
	for (const entry of entries) {
		try {
			const file_info = await fs.stat(childPath(dir, entry));
			if (!file_info.directory && (await image_mime_type(fs, childPath(dir, entry), file_info.mimeType)) !== undefined) return true;
		} catch { /* entry removed while enumerating */ }
	}
	return false;
}

export function xfdesktop_g_file_compare(a: string, b: string): number {
	return a.replace(/\/+$/, '') === b.replace(/\/+$/, '') ? 0 : -1;
}

export async function find_background_directories(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<string[]> {
	const directories: string[] = [];
	const dataHome = env.XDG_DATA_HOME || childPath(env.HOME || '/home/user', '.local/share');
	const dataDirs = [dataHome, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)];
	for (const suffix of ['backgrounds/xfce', 'backgrounds']) {
		for (const dataDir of dataDirs) {
			const dir = childPath(dataDir, suffix);
			if (await path_has_image_files(fs, dir) && !directories.some(d => xfdesktop_g_file_compare(d, dir) === 0)) directories.push(dir);
		}
	}
	const parent = dirname(DEFAULT_BACKDROP);
	if (!directories.some(d => xfdesktop_g_file_compare(d, parent) === 0)) directories.unshift(parent);
	return directories;
}

export function find_workspace_by_number(workspaces: readonly WorkspaceInfo[], workspace_num: number): WorkspaceInfo | undefined {
	return workspaces[workspace_num];
}

export function workspace_count_total(workspaces: readonly WorkspaceInfo[]): number {
	return workspaces.length;
}

export function xfdesktop_settings_update_iconview_frame_name(
	target: BackgroundTarget, workspace: WorkspaceInfo, nMonitors: number, nWorkspaces: number, applyToAll: boolean,
): { label: string; infobar: string | null } {
	if (nMonitors > 1) {
		const monitor = 'Monitor ' + target.monitor + (target.monitor_name !== null ? ' (' + target.monitor_name + ')' : '');
		if (applyToAll) return {label: 'Wallpaper for ' + monitor, infobar: 'Move this dialog to the display you want to edit the settings for.'};
		return {label: 'Wallpaper for ' + workspace.name + ' on ' + monitor, infobar: 'Move this dialog to the display and workspace you want to edit the settings for.'};
	}
	if (applyToAll || nWorkspaces === 1) return {label:'Wallpaper for my desktop', infobar:null};
	return {label:'Wallpaper for ' + workspace.name, infobar:'Move this dialog to the workspace you want to edit the settings for.'};
}

export function xfdesktop_settings_generate_per_workspace_binding_string(background_settings: BackgroundTarget, property: string): string {
	const {screen, monitor, workspace, monitor_name} = background_settings;
	const raw = '/backdrop/screen' + screen + '/monitor' + (monitor_name ?? monitor) + '/workspace' + workspace + '/' + property;
	// xfdesktop_remove_whitspaces removes spaces and tabs, not all Unicode whitespace.
	const buf = monitor_name === null ? raw : raw.replace(/[ \t]/g, '');
	background_settings.xf_debug?.(822, 'xfdesktop_settings_generate_per_workspace_binding_string', 'name ' + buf);
	return buf;
}

export function xfdesktop_settings_generate_old_binding_string(background_settings: BackgroundTarget, property: string): string {
	const buf = '/backdrop/screen' + background_settings.screen + '/monitor' + background_settings.monitor + '/' + property;
	background_settings.xf_debug?.(836, 'xfdesktop_settings_generate_old_binding_string', 'name ' + buf);
	return buf;
}

const normalizeBackdropPath = (value: string | null | undefined): string | null => {
	if (!value) return null;
	if (value.startsWith('/wallpapers/')) {
		try {
			const rel = value.slice('/wallpapers/'.length).split('/').map(decodeURIComponent).join('/');
			return '/usr/share/wallpapers/' + rel;
		} catch {
			return '/usr/share/wallpapers/' + value.slice('/wallpapers/'.length);
		}
	}
	return value;
};

export async function xfdesktop_settings_get_backdrop_image(background_settings: BackgroundTarget, channel: XfconfChannel): Promise<string> {
	const property = xfdesktop_settings_generate_per_workspace_binding_string(background_settings, 'last-image');
	let last_image = normalizeBackdropPath(await channel.getProperty<string>(property));
	if (!last_image) {
		const old_property = xfdesktop_settings_generate_old_binding_string(background_settings, 'image-path');
		last_image = normalizeBackdropPath(await channel.getProperty<string>(old_property, DEFAULT_BACKDROP));
	}
	return last_image || DEFAULT_BACKDROP;
}

export async function cb_image_selection_changed(background_settings: XfdesktopBackgroundSettings): Promise<void> {
	if (background_settings.image_list_loaded) return;
	const filename = background_settings.selected_items[0];
	if (filename === undefined) return;
	const {settings} = background_settings;
	settings.setView('btn_folder_apply', 'visible', false);
	// Snapshot target before awaiting the old image, so moving the settings
	// window during the lookup does not redirect the write.
	const target: BackgroundTarget = {...background_settings};
	const current_filename = await xfdesktop_settings_get_backdrop_image(target, settings.channel);
	if (current_filename !== filename) {
		if (target.monitor_name === null) target.xf_debug?.(900, 'cb_image_selection_changed', 'got ' + filename + ', applying to screen ' + target.screen + ' monitor ' + target.monitor + ' workspace ' + target.workspace);
		else target.xf_debug?.(903, 'cb_image_selection_changed', 'got ' + filename + ', applying to screen ' + target.screen + ' monitor ' + target.monitor_name + ' workspace ' + target.workspace);
		const buf = xfdesktop_settings_generate_per_workspace_binding_string(target, 'last-image');
		target.xf_debug?.(910, 'cb_image_selection_changed', 'Saving to ' + buf + '/' + filename);
		await settings.channel.setProperty(buf, filename, 's');
	}
}

export function update_backdrop_random_order_chkbox(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const sensitive = settings.get('combo_cycle_backdrop_period', 'sensitive') === true
		&& settings.get('combo_cycle_backdrop_period') !== Period.Chronological;
	settings.setView('chk_random_backdrop_order', 'sensitive', sensitive);
}

export function update_backdrop_cycle_spinbox(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const period = settings.get('combo_cycle_backdrop_period');
	const sensitive = settings.get('combo_cycle_backdrop_period', 'sensitive') === true
		&& (period === Period.Seconds || period === Period.Minutes || period === Period.Hours);
	settings.setView('spin_backdrop_time', 'sensitive', sensitive);
}

export function cb_combo_backdrop_cycle_period_change(background_settings: XfdesktopBackgroundSettings): void {
	update_backdrop_cycle_spinbox(background_settings);
	update_backdrop_random_order_chkbox(background_settings);
}

export function cb_xfdesktop_chk_cycle_backdrop_toggled(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const sensitive = settings.get('chk_cycle_backdrop') === true;
	settings.setView('combo_cycle_backdrop_period', 'sensitive', sensitive);
	update_backdrop_cycle_spinbox(background_settings);
	update_backdrop_random_order_chkbox(background_settings);
	if (!sensitive) settings.setView('btn_folder_apply', 'visible', false);
	else if (!background_settings.selected_items.length) settings.setView('btn_folder_apply', 'visible', true);
}

export function cb_xfdesktop_combo_image_style_changed(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	if (settings.get('combo_style') === ImageStyle.None) {
		settings.setView('iconview_imagelist', 'sensitive', false);
		settings.setView('iconview_imagelist', 'tooltip-column', -1);
		settings.setView('iconview_imagelist', 'tooltip-text', 'Image selection is unavailable while the image style is set to None.');
	} else {
		settings.setView('iconview_imagelist', 'sensitive', true);
		if (settings.get('iconview_imagelist', 'tooltip-column') === -1) {
			settings.setView('iconview_imagelist', 'tooltip-text', '');
			settings.setView('iconview_imagelist', 'tooltip-column', 2); // COL_NAME
		}
	}
}

export function cb_xfdesktop_combo_color_changed(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const color = settings.get('combo_colors');
	if (color === ColorStyle.Solid) {
		settings.setView('color1_btn', 'sensitive', true);
		settings.setView('color2_btn', 'sensitive', false);
	} else if (color === ColorStyle.Transparent) {
		settings.setView('color1_btn', 'sensitive', false);
		settings.setView('color2_btn', 'sensitive', false);
	} else {
		settings.setView('color1_btn', 'sensitive', true);
		settings.setView('color2_btn', 'sensitive', true);
	}
}

// C xfdesktop_settings_background_tab_change_bindings, lines 1219-1443.
// Per-target legacy fallback and connection order are retained. The view
// applies sensitivity callbacks on snapshot/change, not on xfconf I/O.
export async function xfdesktop_settings_background_tab_change_bindings(background_settings: XfdesktopBackgroundSettings, remove_binding: boolean, lastImageChanged: () => void = () => {}): Promise<void> {
	const {settings} = background_settings;
	const channel = settings.channel;
	const target: BackgroundTarget = {...background_settings};
	const path = (property: string) => xfdesktop_settings_generate_per_workspace_binding_string(target, property);
	const old = (property: string) => xfdesktop_settings_generate_old_binding_string(target, property);
	const widgets = [
		['combo_style','active'], ['combo_colors','active'], ['color1_btn','rgba'], ['color2_btn','rgba'],
		['chk_cycle_backdrop','active'], ['combo_cycle_backdrop_period','active'], ['spin_backdrop_time','value'],
		['chk_random_backdrop_order','active'],
	] as const;
	if (remove_binding) {
		for (const [widget, property] of widgets) settings.unbind(widget, property);
		if (background_settings.last_image_signal_id !== undefined) {
			channel.disconnect(background_settings.last_image_signal_id);
			background_settings.last_image_signal_id = undefined;
		}
		return;
	}

	const oldStyle = await channel.getProperty(old('image-style'), ImageStyle.Zoomed) ?? ImageStyle.Zoomed;
	// xfce_translate_image_styles() in common/xfdesktop-common.c.
	const image_style = oldStyle <= 0 || oldStyle > ImageStyle.SpanningScreens ? ImageStyle.Stretched : oldStyle;
	await settings.bind({widget:'combo_style',property:'active',path:path('image-style'),signature:'i',fallback:image_style});
	cb_xfdesktop_combo_image_style_changed(background_settings);

	background_settings.last_image_signal_id = channel.connect('property-changed::' + path('last-image'), lastImageChanged);

	const oldColor = await channel.getProperty(old('color-style'), ColorStyle.Solid) ?? ColorStyle.Solid;
	const color_style = oldColor < 0 || oldColor > ColorStyle.Transparent ? ColorStyle.Solid : oldColor;
	await settings.bind({widget:'combo_colors',property:'active',path:path('color-style'),signature:'i',fallback:color_style});
	cb_xfdesktop_combo_color_changed(background_settings);

	const defaultColor = [0.5,0.5,0.5,1];
	await settings.bind({widget:'color1_btn',property:'rgba',path:path('rgba1'),signature:'av',fallback:await channel.getProperty(old('rgba1'),defaultColor) ?? defaultColor});
	await settings.bind({widget:'color2_btn',property:'rgba',path:path('rgba2'),signature:'av',fallback:await channel.getProperty(old('rgba2'),defaultColor) ?? defaultColor});

	await settings.boolean('chk_cycle_backdrop',path('backdrop-cycle-enable'),false);
	await settings.bind({widget:'combo_cycle_backdrop_period',property:'active',path:path('backdrop-cycle-period'),signature:'i',fallback:Period.Minutes});
	cb_combo_backdrop_cycle_period_change(background_settings);
	await settings.bind({widget:'spin_backdrop_time',property:'value',path:path('backdrop-cycle-timer'),signature:'u',fallback:10});
	await settings.boolean('chk_random_backdrop_order',path('backdrop-cycle-random-order'),false);
	cb_xfdesktop_chk_cycle_backdrop_toggled(background_settings);
}

export async function xfdesktop_settings_get_active_workspace(channel: XfconfChannel, windowWorkspace: number | null, active_workspace: number, n_workspaces: number, disableSingleWorkspace: () => void | Promise<void>): Promise<number> {
	const workspace_num = windowWorkspace ?? active_workspace;
	if (await channel.getProperty(SINGLE_WORKSPACE_MODE, true)) {
		const single_workspace_num = await channel.getProperty(SINGLE_WORKSPACE_NUMBER, 0) ?? 0;
		if (single_workspace_num < n_workspaces) return single_workspace_num;
		await disableSingleWorkspace();
	}
	return workspace_num;
}

export function combobox_allow_only_supported_image_styles(target: BackgroundTarget, n_monitors: number): boolean[] {
	const sensitive = [true,true,true,true,true,true,true];
	sensitive[ImageStyle.SpanningScreens] = target.monitor === 0 && n_monitors > 1;
	return sensitive;
}

export function show_only_supported_settings(target: BackgroundTarget, n_monitors: number): boolean[] {
	return combobox_allow_only_supported_image_styles(target, n_monitors);
}

export function get_monitor_name_from_gtk_widget(monitor: MonitorInfo | undefined): string {
	// Match port-xfdesktop's current compatibility mapping until DisplayInfo
	// supplies the actual connector. The host's only synthetic monitor is viewport.
	return monitor ? (monitor as MonitorInfo & {connector?: string}).connector ?? (monitor.id === 'viewport' ? 'Broadway-0' : monitor.id) : 'default';
}

// GTK 3.24.53 gdk/gdkdisplay.c gdk_display_get_monitor_at_window: the
// monitor with the largest intersection area, the first on a tie, else
// the fallback (primary, then the first monitor).
export function gdk_display_get_monitor_at_window(monitors: readonly MonitorInfo[], win: {x:number;y:number;width:number;height:number}): MonitorInfo {
	let area = 0, best: MonitorInfo | undefined;
	for (const mon of monitors) {
		const width = Math.min(win.x + win.width, mon.x + mon.width) - Math.max(win.x, mon.x);
		const height = Math.min(win.y + win.height, mon.y + mon.height) - Math.max(win.y, mon.y);
		const overlap = width > 0 && height > 0 ? width * height : 0;
		if (overlap > area) { area = overlap; best = mon; }
	}
	return best ?? monitors.find(m => m.primary) ?? monitors[0];
}

export async function cb_xfdesktop_chk_apply_to_all(background_settings: XfdesktopBackgroundSettings, active: boolean, activeWorkspace: () => Promise<number>, updateBackgroundTab: () => void | Promise<void>, updateFrameName: () => void): Promise<void> {
	const {settings} = background_settings;
	await settings.channel.setProperty(SINGLE_WORKSPACE_MODE, active, 'b');
	if (active) {
		if (background_settings.workspace < 0) background_settings.workspace = await activeWorkspace();
		if (background_settings.workspace >= 0) await settings.channel.setProperty(SINGLE_WORKSPACE_NUMBER, background_settings.workspace, 'i');
	} else {
		await updateBackgroundTab();
	}
	updateFrameName();
}

// Worker translation of asynchronous GIO enumeration and preview callbacks.
// Each directory load owns its generation and leases. A canceled result
// cannot replace the selected folder or write a different workspace.
export interface WallpaperRow {
	filename: string;
	name: string;
	mime: string;
	size: number;
	tooltip: string;
	url?: string;
}
export interface BackgroundSnapshot {
	folder: string;
	folders: string[];
	rows: WallpaperRow[];
	selected: string | null;
	label: string;
	infobar: string | null;
	styles: boolean[];
}
const markupEscape = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function formatSize(size: number): string {
	if (size < 1000) return size + (size === 1 ? ' byte' : ' bytes');
	const n = Math.min(4, Math.floor(Math.log(size)/Math.log(1000)));
	return (size / 1000**n).toFixed(1) + ' ' + ['','kB','MB','GB','TB'][n];
}
const collator = new Intl.Collator(undefined,{numeric:true,sensitivity:'variant'});
export class BackgroundSettings implements XfdesktopBackgroundSettings {
	xf_debug?:(line:number,func:string,message:string)=>void;
	screen=0;
	monitor=0;
	workspace=-1;
	monitor_name: string | null=null;
	image_list_loaded=false;
	selected_items: string[]=[];
	last_image_signal_id?: number;
	private selected_folder='';
	private folders: string[]=[];
	private preview_model: WallpaperRow[]=[];
	private preview_queue: WallpaperRow[]=[];
	private leases: {release:()=>void}[]=[];
	// color1_btn_id || color2_btn_id in cb_update_background_tab
	private workspace_bound=false;
	private generation=0;
	private stopped=false;
	private subscriptions: Unsubscribe[]=[];
	private queue: Promise<void>=Promise.resolve();
	// label_header has no text in the glade file; it stays empty until
	// cb_window_opened finds the dialog's window.
	private label='';
	private infobar: string|null=null;
	private styles: boolean[]=[];
	private xfw_window: string|undefined;
	constructor(readonly settings: SettingsBindings, private readonly services: PlatformServices, private readonly owner: {pid:number; title:string},
		private readonly publish:(snapshot:BackgroundSnapshot)=>void, private readonly error:(message:string)=>void,
		private readonly show_error:(primary:string,secondary:string)=>void=()=>{}) {}

	private send():void {
		if(!this.stopped)this.publish({folder:this.selected_folder,folders:this.folders,rows:this.preview_model,
			selected:this.selected_items[0]??null,label:this.label,infobar:this.infobar,styles:this.styles});
	}
	private schedule(fn:()=>Promise<void>):Promise<void>{
		const work=this.queue.then(()=>this.stopped?undefined:fn());
		this.queue=work.catch(error=>this.error(String(error)));
		return work;
	}
	cb_folder_selection_changed(folder:string):Promise<void>{return this.schedule(()=>this.update_icon_view_model(folder));}
	// create_file_chooser_button is implemented in the view with vgtk.
	xfdesktop_settings_free_pdata(release:()=>void):void{release();}
	async xfdesktop_settings_do_single_preview(row:WallpaperRow,generation:number):Promise<void>{
		let file:FileUrl|undefined;
		let release:()=>void=()=>{};
		const scale=this.services.display.monitors()[this.monitor]?.scale??1;
		try{
			try {file=await this.services.thumbnails.lookup(row.filename,144,scale);}catch{/* no thumbnailer */}
			let blob:Blob;
			if(file){
				const id=file.releaseId;release=()=>this.services.thumbnails.release(id);
				if(generation!==this.generation||this.stopped){release();return;}
				blob=await (await fetch(file.url)).blob();
			}else{
				const bytes=await this.services.fs.readFile(row.filename);
				if(generation!==this.generation||this.stopped)return;
				blob=new Blob([new Uint8Array(bytes)],{type:row.mime||'application/octet-stream'});
			}
			// GdkPixbuf new_from_file_at_scale preserves aspect ratio. Browser
			// decoder is the platform equivalent, not yet pixel-proven.
			const bitmap=await createImageBitmap(blob);
			let url:string;
			try{
				const factor=Math.min(144*scale/bitmap.width,96*scale/bitmap.height);
				const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*factor)),Math.max(1,Math.round(bitmap.height*factor)));
				const ctx=canvas.getContext('2d');if(!ctx)throw Error('Preview context unavailable');
				ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
				url=URL.createObjectURL(await canvas.convertToBlob({type:'image/png'}));
			}finally{bitmap.close();release();release=()=>{};}
			if(generation!==this.generation||this.stopped){URL.revokeObjectURL(url);return;}
			row.url=url;this.leases.push({release:()=>URL.revokeObjectURL(url)});this.send();
		}catch{release();}
	}
	async xfdesktop_settings_create_previews(generation:number):Promise<void>{
		const selected=this.selected_items[0];
		if(selected){
			const idx=this.preview_queue.findIndex(r=>r.filename===selected);
			if(idx>0){const [hit]=this.preview_queue.splice(idx,1);this.preview_queue.unshift(hit);}
		}
		const workers=Math.min(4,this.preview_queue.length);
		await Promise.all(Array.from({length:workers},async()=>{
			while(generation===this.generation&&!this.stopped&&this.preview_queue.length){
				const row=this.preview_queue.shift()!;
				await this.xfdesktop_settings_do_single_preview(row,generation);
			}
		}));
	}
	xfdesktop_settings_add_file_to_queue(row:WallpaperRow):void{this.preview_queue.push(row);}
	async cb_thumbnail_ready(row:WallpaperRow,generation:number):Promise<void>{await this.xfdesktop_settings_do_single_preview(row,generation);}
	xfdesktop_settings_queue_preview(row:WallpaperRow):void{this.xfdesktop_settings_add_file_to_queue(row);}
	image_list_compare(a:string,b:WallpaperRow):number{return collator.compare(a,b.name);}
	async xfdesktop_settings_image_iconview_add(folder:string,name:string):Promise<WallpaperRow|undefined>{
		const filename=childPath(folder,name),info=await this.services.fs.stat(filename);
		if(info.directory)return;
		const mime=await image_mime_type(this.services.fs,filename,info.mimeType);
		if(!mime)return;
		const row={filename,name,mime,size:info.size,tooltip:'<b>'+markupEscape(name)+'</b>\nType: '+mime+'\nSize: '+formatSize(info.size)};
		const position=this.preview_model.findIndex(other=>this.image_list_compare(name,other)<=0);
		this.preview_model.splice(position<0?this.preview_model.length:position,0,row);
		this.xfdesktop_settings_queue_preview(row);return row;
	}
	dir_data_free():void{/* GC owns enumeration data; generation owns cancellation. */}
	async cb_enumerator_file_ready(entries:string[],folder:string,last_image:string,generation:number):Promise<void>{
		for(let i=0;i<entries.length;i+=5){
			for(const name of entries.slice(i,i+5)){
				if(generation!==this.generation||this.stopped)return;
				try{await this.xfdesktop_settings_image_iconview_add(folder,name);}catch{/* file removed */}
			}
		}
		if(generation!==this.generation||this.stopped)return;
		this.selected_items=this.preview_model.some(row=>row.filename===last_image)?[last_image]:[];
		this.settings.setView('btn_folder_apply','visible',!this.selected_items.length&&this.settings.get('chk_cycle_backdrop')===true);
		this.send();this.dir_data_free();
		await this.xfdesktop_settings_create_previews(generation);
	}
	async xfdesktop_image_list_add_dir(folder:string,generation:number):Promise<void>{
		let entries:string[];
		try{entries=await this.services.fs.readDir(folder);}
		catch(error){
			const fallback=dirname(DEFAULT_BACKDROP);
			if(!this.selected_folder&&folder!==fallback){
				try{
					entries=await this.services.fs.readDir(fallback);
					folder=fallback;
				}catch{
					this.send();
					if(generation===this.generation&&!this.stopped)this.show_error('Unable to load images from folder "'+folder+'"',error instanceof Error?error.message:String(error));
					return;
				}
			}else{
				// The chooser goes back to the selected folder (the snapshot
				// keeps it), then xfce_dialog_show_error names the new one.
				this.send();
				if(generation===this.generation&&!this.stopped)this.show_error('Unable to load images from folder "'+folder+'"',error instanceof Error?error.message:String(error));
				return;
			}
		}
		if(generation!==this.generation||this.stopped)return;
		this.selected_folder=folder;this.preview_model=[];this.selected_items=[];
		const last_image=await xfdesktop_settings_get_backdrop_image(this,this.settings.channel);
		await this.cb_enumerator_file_ready(entries,folder,last_image,generation);
	}
	stop_image_loading():void{
		this.xf_debug?.(987,'stop_image_loading','xfdesktop_settings_stop_image_loading');
		this.generation++;this.preview_queue=[];
		for(const lease of this.leases)this.xfdesktop_settings_free_pdata(lease.release);
		this.leases=[];
	}
	async update_icon_view_model(folder:string):Promise<void>{
		if(folder===this.selected_folder){
			const current=dirname(await xfdesktop_settings_get_backdrop_image(this,this.settings.channel));
			if(current===folder){this.xf_debug?.(1037,'update_icon_view_model',"folder didn't change");return;}
			folder=current;
		}
		this.stop_image_loading();
		await this.xfdesktop_image_list_add_dir(folder,this.generation);
	}
	async cb_folder_apply_clicked():Promise<void>{
		if(!this.selected_items.length&&this.preview_model[0])await this.select(this.preview_model[0].filename);
		this.settings.setView('btn_folder_apply','visible',false);
	}
	async select(filename:string):Promise<void>{
		if(!this.preview_model.some(row=>row.filename===filename)||this.settings.get('combo_style')===ImageStyle.None)return;
		this.selected_items=[filename];await cb_image_selection_changed(this);this.send();
	}
	async xfdesktop_settings_update_iconview_folder():Promise<void>{
		const current_folder=await xfdesktop_settings_get_backdrop_image(this,this.settings.channel);
		this.xf_debug?.(1161,'xfdesktop_settings_update_iconview_folder','current_folder '+current_folder+', dirname '+dirname(current_folder));
		await this.update_icon_view_model(dirname(current_folder));
	}
	async last_image_changed():Promise<void>{
		const filename=await xfdesktop_settings_get_backdrop_image(this,this.settings.channel);
		if(dirname(filename)!==this.selected_folder)await this.update_icon_view_model(dirname(filename));
		else{this.selected_items=this.preview_model.some(row=>row.filename===filename)?[filename]:[];this.send();}
	}
	// is_our_window, Broadway branch of the settings-broadway-window patch:
	// the toplevel of this process with the dialog's title.
	is_our_window(window:WindowInfo):boolean{
		return window.pid===this.owner.pid&&window.title===this.owner.title;
	}
	private our_window():WindowInfo|undefined{
		return this.xfw_window===undefined?undefined:this.services.windows.list().find(window=>window.id===this.xfw_window);
	}
	// cb_window_opened, and broadway_find_listed_window over the screen's
	// list: nothing is bound until the dialog's own window is known.
	async cb_window_opened():Promise<void>{
		if(this.xfw_window!==undefined)return;
		const window=this.services.windows.list().find(w=>this.is_our_window(w));
		if(!window)return;
		this.xf_debug?.(1751,'cb_window_opened','Found our window');
		this.xfw_window=window.id;
		await this.cb_update_background_tab();
	}
	async cb_update_background_tab():Promise<void>{
		const window=this.our_window();
		if(!window)return;
		const monitors=this.services.display.monitors();if(!monitors.length)return;
		const active=this.services.windows.getWorkspace(),workspaces=this.services.windows.listWorkspaces();
		const chosen=gdk_display_get_monitor_at_window(monitors,window);
		const nextMonitor=monitors.indexOf(chosen),name=get_monitor_name_from_gtk_widget(chosen);
		const workspace=await xfdesktop_settings_get_active_workspace(this.settings.channel,window.sticky?null:window.workspace,active,workspaces.length,async()=>{
			await this.settings.channel.setProperty(SINGLE_WORKSPACE_MODE,false,'b');
			this.settings.setView('chk_apply_to_all','active',false);
		});
		const changed=this.workspace!==workspace||this.monitor_name!==name||this.monitor!==nextMonitor;
		if(changed){
			// the bindings exist once a previous tab update made them
			if(this.workspace_bound)this.xf_debug?.(1592,'cb_update_background_tab','removing old bindings');
			this.workspace_bound=true;
			await xfdesktop_settings_background_tab_change_bindings(this,true);
			this.workspace=workspace;this.monitor=nextMonitor;this.monitor_name=name;
			this.styles=show_only_supported_settings(this,monitors.length);
			await xfdesktop_settings_background_tab_change_bindings(this,false,()=>void this.schedule(()=>this.last_image_changed()).catch(()=>{}));
			await this.xfdesktop_settings_update_iconview_folder();
		}
		const current=workspaces.find(w=>w.id===(window.sticky?active:window.workspace));
		if(current){const frame=xfdesktop_settings_update_iconview_frame_name(this,current,monitors.length,workspaces.length,this.settings.get('chk_apply_to_all')===true);this.label=frame.label;this.infobar=frame.infobar;}
		this.send();
	}
	cb_workspace_changed():Promise<void>{
		this.xf_debug?.(1634,'cb_workspace_changed','active_workspace now '+this.services.windows.getWorkspace());
		return this.schedule(()=>this.xfw_window===undefined?this.cb_window_opened():this.cb_update_background_tab());
	}
	cb_monitor_changed():Promise<void>{return this.schedule(()=>this.xfw_window===undefined?this.cb_window_opened():this.cb_update_background_tab());}
	async apply_to_all(active:boolean):Promise<void>{
		this.settings.setView('chk_apply_to_all','active',active);
		await cb_xfdesktop_chk_apply_to_all(this,active,async()=>this.services.windows.getWorkspace(),()=>this.cb_update_background_tab(),()=>{});
		await this.cb_update_background_tab();
	}
	xfdesktop_settings_setup_image_iconview():void{/* model properties set by vgtk view */}
	cb_workspace_group_created():Promise<void>{return this.cb_workspace_changed();}
	cb_workspace_count_changed():Promise<void>{return this.cb_workspace_changed();}
	workspace_tracking_init():void{
		// window-opened, name-changed and class-changed of any window look
		// for ours until it is found; afterwards geometry and workspace
		// changes of ours, and workspace and monitor changes, rebind.
		this.subscriptions.push(this.services.windows.subscribe(event=>{
			if(this.xfw_window===undefined){if('window' in event)void this.schedule(()=>this.cb_window_opened()).catch(()=>{});return;}
			if(event.type==='workspace-changed'||event.type==='workspaces-changed'||(('window' in event)&&event.window.id===this.xfw_window))void this.cb_workspace_changed().catch(()=>{});
		}),this.services.display.subscribe(()=>void this.cb_monitor_changed().catch(()=>{})));
	}
	async xfdesktop_background_settings_init():Promise<void>{
		this.workspace_tracking_init();
		this.folders=await find_background_directories(this.services.fs,this.services.env);
		this.settings.setView('chk_apply_to_all','active',await this.settings.channel.getProperty(SINGLE_WORKSPACE_MODE,true)??true);
		this.send();
		// broadway_find_listed_window runs from an idle once the tab exists.
		setTimeout(()=>void this.schedule(()=>this.cb_window_opened()).catch(()=>{}),0);
	}
	async xfdesktop_background_settings_destroy():Promise<void>{
		this.stopped=true;for(const unsubscribe of this.subscriptions)unsubscribe();this.subscriptions=[];
		this.stop_image_loading();await this.queue;await xfdesktop_settings_background_tab_change_bindings(this,true);
	}
}
