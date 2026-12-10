// Thunar 4.21.7, thunar-file.c: thunar_file_get_default_handler and
// thunar_file_list_get_applications. The association provider is the
// guest GAppInfo-equivalent ABI owned by port-appfinder. No host MIME fallback.
import type { ThunarFile } from './thunar-file';

import type { AppInfo } from '../../dom/appInfoModel';
import {appInfoEqual,thunarAppInfoShouldShow} from '../../dom/appInfoModel';
import type {AppInfoService} from '../../vgtk/platform/types';
import {GioError} from './thunar-file';
export type {AppInfo};

export function associationSource(service:AppInfoService):AppInfoSource{
	return {
		defaultForType:(mime,uris)=>service.defaultForType(mime,uris),
		allForType:mime=>service.allForType(mime),
		queryDefaultHandler:uri=>service.queryDefaultHandler(uri),
		...(service.defaultForUri?{defaultForUri:(uri:string,mime:string|null,uris?:boolean)=>service.defaultForUri!(uri,mime,uris)}:{}),
		...(service.recommendedForUri?{recommendedForUri:(uri:string,mime:string|null)=>service.recommendedForUri!(uri,mime)}:{}),
		appInfoEqual,
		appInfoShouldShow:thunarAppInfoShouldShow,
	};
}

export interface AppInfoSource {
	defaultForType(mime:string,mustSupportUris?:boolean):Promise<AppInfo|null>;
	allForType(mime:string):Promise<AppInfo[]>;
	queryDefaultHandler(uri:string):Promise<AppInfo|null>;
	defaultForUri?(uri:string,mime:string|null,mustSupportUris?:boolean):Promise<AppInfo|null>;
	recommendedForUri?(uri:string,mime:string|null):Promise<AppInfo[]>;
	appInfoEqual(a:AppInfo,b:AppInfo):boolean;
	appInfoShouldShow(app:AppInfo):boolean;
}

export interface AssociationContentTypes {
	contentType(file:ThunarFile):Promise<string|null>;
	contentTypeEquals(a:string,b:string):boolean;
}

export async function getDefaultHandler(file:ThunarFile,source:AppInfoSource,types:AssociationContentTypes):Promise<AppInfo|null>{
	const mime=await types.contentType(file);
	if(source.defaultForUri){
		const uriApp=await source.defaultForUri(file.uri,mime,file.path===null);
		if(uriApp!==null)return uriApp;
	}
	const app=mime===null?null:await source.defaultForType(mime,file.path===null);
	return app??await source.queryDefaultHandler(file.uri);
}

export async function fileListGetApplications(files:readonly ThunarFile[],source:AppInfoSource,types:AssociationContentTypes):Promise<AppInfo[]>{
	let applications:AppInfo[]|null=null;
	let previousType:string|null=null;
	for(const file of files){
		const currentType=await types.contentType(file);
		if(!source.recommendedForUri&&currentType!==null&&previousType!==null&&types.contentTypeEquals(previousType,currentType))continue;
		previousType=currentType;
		let list:AppInfo[]=[];
		if(source.recommendedForUri){
			list=[...await source.recommendedForUri(file.uri,currentType)];
			const preferred=source.defaultForUri
				?await source.defaultForUri(file.uri,currentType,false)
				:(currentType!==null?await source.defaultForType(currentType,false):null);
			if(preferred!==null){
				const index=list.findIndex(app=>source.appInfoEqual(app,preferred));
				if(index>=0)list.splice(index,1);
				list.unshift(preferred);
			}
		}else if(currentType!==null){
			list=[...await source.allForType(currentType)];
			const preferred=await source.defaultForType(currentType,false);
			if(preferred!==null){
				const index=list.findIndex(app=>source.appInfoEqual(app,preferred));
				if(index>=0)list.splice(index,1);
				list.unshift(preferred);
			}
		}
		applications=applications===null?list:applications.filter(app=>list.some(other=>source.appInfoEqual(app,other)));
		if(applications.length===0)break;
	}
	// Thunar's provider predicate includes MIME-only NoDisplay helpers,
	// subject to desktop visibility. Do not filter against the app menu.
	return (applications??[]).filter(app=>source.appInfoShouldShow(app));
}

export async function launchDefaultHandler(file:ThunarFile,service:AppInfoService,types:AssociationContentTypes):Promise<void>{
	const app=await getDefaultHandler(file,associationSource(service),types);
	if(!app)throw new GioError('NOT_SUPPORTED','No application is registered for '+file.displayName);
	if(!await service.launchAppInfo(app,[file.uri]))throw new GioError('FAILED','Failed to open '+file.displayName+' with '+app.displayName);
}
