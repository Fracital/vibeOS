// fastfetch 2.71.0 src/detection/users/users_linux.c.
// Patched detectByUtmp is a no-op. Systemd fallback reads guest files.
import { property, type Guest } from '../../guest';
export interface User {name:string;hostName:string;sessionName:string;clientIp:string;loginTime:number}
async function detectUserBySystemd(guest: Guest,path:string,users:User[]){
	const data=await guest.readText(path);
	if(!data||property(data,'STATE','=')!=='active')return false;
	const user={name:property(data,'NAME','='),hostName:'',sessionName:'',clientIp:'',loginTime:Math.floor(Number(property(data,'REALTIME','='))/1000)};
	users.push(user);
	for(const token of property(data,'ONLINE_SESSIONS','=').split(' ').filter(Boolean)){
		const data=await guest.readText('/run/systemd/sessions/'+token);
		if(!data)continue;
		const service=property(data,'SERVICE','=');
		if(service==='systemd-user')continue;
		user.hostName=property(data,'REMOTE_HOST','=').replace(/^\[|\]$/g,'')||'localhost';
		user.sessionName=property(data,'TTY','=')||service;
		const loginTime=property(data,'REALTIME','=');
		if(loginTime)user.loginTime=Math.floor(Number(loginTime)/1000);
		break;
	}
	return true;
}
async function detectBySystemd(guest: Guest,myselfOnly:boolean,users:User[]){
	const path='/run/systemd/users/';
	if(myselfOnly)await detectUserBySystemd(guest,path+guest.identity.uid,users);
	else for(const entry of await guest.readDir(path)??[])await detectUserBySystemd(guest,path+entry,users);
}
function detectByUtmp(){/* Emscripten libc has no utmp database. */}
export async function ffDetectUsers(guest: Guest,myselfOnly=false){
	const users:User[]=[];
	detectByUtmp();
	if(!users.length)await detectBySystemd(guest,myselfOnly,users);
	return users;
}
