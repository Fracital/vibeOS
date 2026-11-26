// GNU coreutils 9.7 src/logname.c. GPL-3.0-or-later.
// Copyright (C) 1990-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
export interface LognameIO {getlogin():Promise<string|null>}
const usage=()=> "Usage: logname [OPTION]\nPrint the user's login name.\n\n"+ancillary('logname');
export async function main(args:readonly string[],io:LognameIO,env:Record<string,string>={}):Promise<CommandResult>{
 const a=parseOptions('logname',args,usage,'FIXME: unknown',[],env);if(!Array.isArray(a))return a;
 if(a.length)return failure('logname','extra operand '+forcedQuote(a[0]),true);
 // POSIX forbids falling back to getenv(LOGNAME) or effective UID.
 try{const name=await io.getlogin();return name?success(name+'\n'):failure('logname','no login name');}
 catch(e){return failure('logname',errorReason(e));}
}
