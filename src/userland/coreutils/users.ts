// GNU coreutils 9.7 src/users.c. GPL-3.0-or-later.
// Copyright (C) 1992-2025 Free Software Foundation, Inc.
import {ancillary,quote,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
import {UTMP_FILE,WTMP_FILE,isUserProcess,extract_trimmed_name,type UtmpIO,type UtmpEntry} from './readutmp';
const usage=()=> 'Usage: users [OPTION]... [FILE]\nOutput who is currently logged in according to FILE.\nIf FILE is not specified, use '+UTMP_FILE+'.  '+WTMP_FILE+' as FILE is common.\n\n'+ancillary('users');
const encoder=new TextEncoder();
function userid_compare(a:string,b:string):number{
 const x=encoder.encode(a),y=encoder.encode(b);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;
}
function list_entries_users(entries:UtmpEntry[]):string{
 const names=entries.filter(isUserProcess).map(extract_trimmed_name).sort(userid_compare);
 return names.length?names.join(' ')+'\n':'';
}
export async function main(args:readonly string[],io:UtmpIO,env:Record<string,string>={}):Promise<CommandResult>{
 const a=parseOptions('users',args,usage,'Joseph Arceneaux and David MacKenzie',[],env);if(!Array.isArray(a))return a;
 if(a.length>1)return failure('users','extra operand '+forcedQuote(a[1]),true);
 const path=a[0]??UTMP_FILE;
 try{return success(list_entries_users(await io.readUtmp(path,a.length===0)));}
 catch(e){return failure('users',quote(path)+': '+errorReason(e));}
}
