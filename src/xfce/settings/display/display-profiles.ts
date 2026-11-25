// xfce4-settings/common/display-profiles.c, aacc6077e924fc94.
// GPL-2.0-or-later. Profile queries on the caller's real xfconf channel.
// Native monitor EDIDs and mode application are not provided by DisplayInfo.
import type {XfconfChannel} from '../../../vgtk/platform';
export async function isUserProfile(channel:XfconfChannel,property:string):Promise<boolean>{
	const props=await channel.getProperties(property);
	if(Object.keys(props).length<=1||!/^\/[^/]+$/.test(property))return false;
	for(const key of Object.keys(props)){
		if(key.split('/').length===3&&await channel.getProperty<string>(key+'/EDID')!==undefined)return true;
	}
	return false;
}
export async function profileNameExists(channel:XfconfChannel,name:string):Promise<boolean>{
	for(const key of Object.keys(await channel.getProperties('/'))){
		if(await isUserProfile(channel,key)&&await channel.getProperty<string>(key)===name)return true;
	}
	return false;
}
export async function profileMatches(profile:string,displayInfos:readonly string[],channel:XfconfChannel):Promise<boolean>{
	const props=await channel.getProperties('/'+profile);
	let count=0,match=false;
	for(const key of Object.keys(props)){
		if(key.split('/').length!==3)continue;
		if(++count>displayInfos.length)break;
		const edid=await channel.getProperty<string>(key+'/EDID');
		match=edid!==undefined&&displayInfos.includes(edid);
		if(!match)break;
	}
	return match&&count===displayInfos.length;
}
export async function getProfiles(displayInfos:readonly string[],channel:XfconfChannel,matchingOnly:boolean):Promise<string[]>{
	const result:string[]=[];
	for(const key of Object.keys(await channel.getProperties('/'))){
		if(await isUserProfile(channel,key)){
			const profile=key.slice(1);
			if(!matchingOnly||await profileMatches(profile,displayInfos,channel))result.unshift(profile);
		}
	}
	return result;
}
