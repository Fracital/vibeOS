// fastfetch 2.71.0 src/modules/users/users.c.
// Compact and default text, JSON. Age-format arguments not translated.
import { type Module } from '../types';
import { ffDetectUsers } from '../../detection/users/users_linux';
import { ffTimeToFullStr } from '../../common/impl/time';
export const ffPrintUsers: Module=async({guest},options)=>{
	const users=await ffDetectUsers(guest,options.myselfOnly===true);
	const result=users.map(u=>({...u,loginTime:u.loginTime?ffTimeToFullStr(u.loginTime,guest.timezoneOffset(u.loginTime)):null}));
	const lines=!users.length?[]:options.compact===true?[{key:'Users',text:users.map(u=>u.name).join(', ')}]:users.map((u,i)=>({key:users.length===1?'Users':'Users '+(i+1),text:u.name+(u.hostName?'@'+u.hostName:'')+(u.loginTime?' - login time '+ffTimeToFullStr(u.loginTime,guest.timezoneOffset(u.loginTime)).slice(0,16).replace('T',' '):'')}));
	return {result,lines,textError:users.length?undefined:'Unable to detect any users'};
};
