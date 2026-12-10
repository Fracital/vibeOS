// Thunar 4.21.7 c5787ce8, thunar/thunar-chooser-model.c, with the GIO 2.86
// GAppInfo calls thunar-chooser-dialog.c makes (gio/gappinfo.c and
// g_app_info_create_from_commandline in gio/gdesktopappinfo.c).
// GPL-2.0-or-later; see THUNAR.LICENSE. GLib parts LGPL-2.1-or-later.
// The applications come from the guest's association service
// (PlatformServices.appInfo where a session installs one). A service that
// lacks one of the optional methods behaves as a GAppInfo implementation
// whose GAppInfoIface lacks that vfunc: GIO's own NOT_SUPPORTED error, or
// FALSE for the can_* queries.
import type { AppInfo } from '../../dom/appInfoModel';
import type { DesktopEntry, Garcon } from '../../vgtk/platform/types';
import { GioError } from './thunar-file';

export interface ChooserAppInfoService {
	// g_app_info_get_default_for_type and g_app_info_get_all_for_type
	defaultForType(mime:string,mustSupportUris?:boolean):Promise<AppInfo|null>;
	allForType(mime:string):Promise<AppInfo[]>;
	defaultForUri?(uri:string,mime?:string|null,mustSupportUris?:boolean):Promise<AppInfo|null>;
	recommendedForUri?(uri:string,mime?:string|null):Promise<AppInfo[]>;
	// g_app_info_launch with the URIs of the files
	launchAppInfo(app:AppInfo,uris:readonly string[]):Promise<boolean>;
	// g_app_info_get_all
	getAll?():Promise<AppInfo[]>;
	// GDesktopAppInfo set_as_default_for_type, set_as_last_used_for_type and
	// remove_supports_type; each saves an id-less (custom) application first
	// (g_desktop_app_info_ensure_saved) and may reject with its GError
	setAsDefaultForType?(app:AppInfo,mime:string):Promise<void>;
	setAsLastUsedForType?(app:AppInfo,mime:string):Promise<void>;
	removeSupportsType?(app:AppInfo,mime:string):Promise<void>;
	canRemoveSupportsType?(app:AppInfo):boolean;
	// g_app_info_can_delete and g_app_info_delete (do_delete)
	canDelete?(app:AppInfo):boolean;
	delete?(app:AppInfo):Promise<boolean>;
}

// g_desktop_app_info_equal: an application without a desktop id (one made
// by g_app_info_create_from_commandline) only equals itself
export const chooserAppInfoEqual=(a:AppInfo,b:AppInfo):boolean=>a.id===''||b.id===''?a===b:a.id===b.id;

// g_app_info_get_default_for_type; without a service no application is known
export async function appInfoGetDefaultForType(service:ChooserAppInfoService|undefined,mime:string,mustSupportUris:boolean):Promise<AppInfo|null>{
	return service?await service.defaultForType(mime,mustSupportUris):null;
}
export async function appInfoGetAllForType(service:ChooserAppInfoService|undefined,mime:string):Promise<AppInfo[]>{
	return service?[...await service.allForType(mime)]:[];
}
export async function appInfoGetAll(service:ChooserAppInfoService|undefined):Promise<AppInfo[]>{
	return service?.getAll?[...await service.getAll()]:[];
}
// g_app_info_set_as_default_for_type (gappinfo.c:358)
export async function appInfoSetAsDefaultForType(service:ChooserAppInfoService|undefined,app:AppInfo,mime:string):Promise<void>{
	if(!service?.setAsDefaultForType)throw new GioError('NOT_SUPPORTED','Setting default applications not supported yet');
	await service.setAsDefaultForType(app,mime);
}
// g_app_info_set_as_last_used_for_type (gappinfo.c:390)
export async function appInfoSetAsLastUsedForType(service:ChooserAppInfoService|undefined,app:AppInfo,mime:string):Promise<void>{
	if(!service?.setAsLastUsedForType)throw new GioError('NOT_SUPPORTED','Setting application as last used for type not supported yet');
	await service.setAsLastUsedForType(app,mime);
}
// g_app_info_remove_supports_type (gappinfo.c:660)
export async function appInfoRemoveSupportsType(service:ChooserAppInfoService|undefined,app:AppInfo,mime:string):Promise<void>{
	if(!service?.removeSupportsType)throw new GioError('NOT_SUPPORTED','g_app_info_remove_supports_type not supported yet');
	await service.removeSupportsType(app,mime);
}
// g_app_info_can_remove_supports_type, g_app_info_can_delete and g_app_info_delete
export const appInfoCanRemoveSupportsType=(service:ChooserAppInfoService|undefined,app:AppInfo):boolean=>service?.canRemoveSupportsType?.(app)??false;
export const appInfoCanDelete=(service:ChooserAppInfoService|undefined,app:AppInfo):boolean=>service?.canDelete?.(app)??false;
export async function appInfoDelete(service:ChooserAppInfoService|undefined,app:AppInfo):Promise<boolean>{
	try{return service?.delete?await service.delete(app):false;}catch{return false;}
}

// g_path_get_basename
export function pathGetBasename(fileName:string):string{
	if(fileName==='')return '.';
	const trimmed=fileName.replace(/\/+$/,'');
	if(trimmed==='')return '/';
	return trimmed.slice(trimmed.lastIndexOf('/')+1);
}
// binary_from_exec (gdesktopappinfo.c:1822)
const binaryFromExec=(exec:string)=>exec.replace(/^ */,'').split(' ')[0];

// Convert a Garcon DesktopEntry to an AppInfo for "Other Applications" when
// the session has no GAppInfo getAll() implementation.
export function desktopEntryToAppInfo(entry:DesktopEntry,desktops:readonly string[]):AppInfo|null{
	if(entry.hidden||entry.noDisplay)return null;
	const exec=entry.exec?.trim();
	if(!exec)return null;
	const showInDesktop=
		(!entry.onlyShowIn?.length||entry.onlyShowIn.some(d=>desktops.includes(d)))&&
		!entry.notShowIn?.some(d=>desktops.includes(d));
	if(!showInDesktop)return null;
	return {
		id:entry.id,name:entry.name,displayName:entry.name,description:entry.comment??'',
		icon:entry.icon??'',executable:binaryFromExec(exec),commandline:exec,
		supportsFiles:/(?:^|[^%])(?:%%)*%[fF]/.test(exec),
		supportsUris:/(?:^|[^%])(?:%%)*%[uU]/.test(exec),
		shouldShow:true,thunarShouldShow:true,
	};
}
// g_app_info_create_from_commandline (gdesktopappinfo.c:4359) with
// G_APP_INFO_CREATE_NONE: an unsaved GDesktopAppInfo without a desktop id;
// GIO 2.86 never fails here, so the dialog's "Failed to add new
// application" branch is unreachable
export function appInfoCreateFromCommandline(commandline:string,applicationName:string|null):AppInfo{
	const exec=commandline+' %f';
	let name=applicationName;
	if(name===null){
		// upstream FIXME: the first space-separated word, not g_shell_parse_argv
		const first=commandline.split(' ',1)[0];
		name=pathGetBasename(first);
	}
	return {
		id:'',name,displayName:name,description:'Custom definition for '+name,icon:'',
		executable:binaryFromExec(exec),commandline:exec,supportsFiles:true,supportsUris:false,
		// NoDisplay=true, no OnlyShowIn or NotShowIn
		shouldShow:false,thunarShouldShow:true,
	};
}

// THUNAR_CHOOSER_MODEL_COLUMN_*: name, icon (a themed icon name or the
// application's Icon value), application, style and weight
export interface ChooserModelRow {
	name:string;
	icon:string|null;
	app:AppInfo|null;
	italic:boolean;
	// PANGO_WEIGHT_BOLD or PANGO_WEIGHT_NORMAL
	weight:700|400;
	children:ChooserModelRow[];
}

// sort_app_infos: g_utf8_collate in the guest C.UTF-8 locale compares
// NFKC-normalized code points; g_list_sort is a stable merge sort
export function utf8Collate(a:string,b:string):number{
	const left=Array.from(a.normalize('NFKC'),c=>c.codePointAt(0)!),right=Array.from(b.normalize('NFKC'),c=>c.codePointAt(0)!);
	for(let i=0;i<Math.min(left.length,right.length);i++)if(left[i]!==right[i])return left[i]<right[i]?-1:1;
	return Math.sign(left.length-right.length);
}
const sortAppInfos=(list:AppInfo[])=>list.sort((a,b)=>utf8Collate(a.name,b.name));

// ThunarChooserModel
export class ThunarChooserModel {
	readonly contentType:string;
	rows:ChooserModelRow[]=[];
	private readonly service:ChooserAppInfoService|undefined;
	private readonly garcon:Pick<Garcon,'listApplications'>|undefined;
	private readonly env:Readonly<Record<string,string>>|undefined;
	private readonly fileUri:string|undefined;
	constructor(contentType:string,service:ChooserAppInfoService|undefined,garcon?:Pick<Garcon,'listApplications'>,env?:Readonly<Record<string,string>>,fileUri?:string){
		this.contentType=contentType;this.service=service;this.garcon=garcon;this.env=env;this.fileUri=fileUri;
	}

	// thunar_chooser_model_append
	private append(title:string,iconName:string,appInfos:readonly AppInfo[]):void{
		const parent:ChooserModelRow={name:title,icon:iconName,app:null,italic:false,weight:700,children:[]};
		this.rows.push(parent);
		for(const app of appInfos){
			// thunar_g_app_info_should_show (dom/appInfoModel.ts thunarAppInfoShouldShow)
			if(!app.thunarShouldShow)continue;
			parent.children.push({name:app.name,icon:app.icon||null,app,italic:false,weight:400,children:[]});
		}
		// tell the user that we don't have any applications for this category
		if(!parent.children.length)parent.children.push({name:'None available',icon:null,app:null,italic:true,weight:400,children:[]});
	}

	// thunar_chooser_model_reload, run by thunar_chooser_model_constructed
	async reload():Promise<void>{
		this.rows=[];
		const service=this.service;
		// get default application for this type (or URI-aware default on mounted drives)
		const defaultApp=this.fileUri&&service?.defaultForUri
			?await service.defaultForUri(this.fileUri,this.contentType,false)
			:await appInfoGetDefaultForType(service,this.contentType,false);
		// if a default application was already selected, display it
		if(defaultApp)this.append('Default Application','org.xfce.settings.default-applications',[defaultApp]);
		// append the applications for this type as recommended (preserving URI-specific priority order)
		const recommended=this.fileUri&&service?.recommendedForUri
			?[...await service.recommendedForUri(this.fileUri,this.contentType)]
			:sortAppInfos(await appInfoGetAllForType(service,this.contentType));
		this.append('Recommended Applications','org.xfce.settings.default-applications',recommended);
		// g_list_prepend reverses g_app_info_get_all before the stable sort;
		// when no GAppInfo getAll() is installed, populate from Garcon's desktop entries.
		let allApps:AppInfo[];
		if(service?.getAll){
			allApps=await appInfoGetAll(service);
		}else if(this.garcon){
			const desktops=(this.env?.XDG_CURRENT_DESKTOP||'XFCE').split(':').filter(Boolean);
			const entries=await this.garcon.listApplications().catch(()=>[]);
			const seen=new Set<string>();
			allApps=[];
			for(const entry of entries){
				if(seen.has(entry.id))continue;
				seen.add(entry.id);
				const info=desktopEntryToAppInfo(entry,desktops);
				if(info)allApps.push(info);
			}
		}else{
			allApps=[];
		}
		const other:AppInfo[]=[];
		for(const app of allApps)
			if(!recommended.some(r=>chooserAppInfoEqual(app,r)))other.unshift(app);
		this.append('Other Applications','gnome-applications',sortAppInfos(other));
	}

	// gtk_tree_model_get_iter on a path the view sends back
	row(path:readonly number[]):ChooserModelRow|undefined{
		let rows=this.rows,row:ChooserModelRow|undefined;
		for(const index of path){row=rows[index];if(!row)return undefined;rows=row.children;}
		return row;
	}

	// thunar_chooser_model_remove: rejects with the GError of
	// g_app_info_remove_supports_type; the row goes away on success
	async remove(path:readonly number[],del:boolean):Promise<void>{
		const row=this.row(path);
		if(!row)throw new Error('Invalid tree iterator');
		const app=row.app;
		if(app===null)return;
		// try to remove support for this content type
		await appInfoRemoveSupportsType(this.service,app,this.contentType);
		// try to delete the file; upstream sets its "Failed to remove" error
		// when g_app_info_delete succeeds and still returns TRUE, so no
		// outcome of the deletion reaches the caller
		if(del)await appInfoDelete(this.service,app);
		// the removal was successful: delete the row from the model
		const parent=path.length>1?this.row(path.slice(0,-1)):undefined;
		(parent?parent.children:this.rows).splice(path[path.length-1],1);
	}
}
