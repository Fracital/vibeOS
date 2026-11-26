// GNU coreutils 9.7 src/hostid.c. GPL-3.0-or-later.
// Copyright (C) 1997-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
export interface HostidIO {gethostid():Promise<bigint>}
const usage=()=> 'Usage: hostid [OPTION]\nPrint the numeric identifier (in hexadecimal) for the current host.\n\n'+ancillary('hostid');
export async function main(args:readonly string[],io:HostidIO,env:Record<string,string>={}):Promise<CommandResult>{
 const a=parseOptions('hostid',args,usage,'Jim Meyering',[],env);if(!Array.isArray(a))return a;
 if(a.length)return failure('hostid','extra operand '+forcedQuote(a[0]),true);
 try{return success(BigInt.asUintN(32,await io.gethostid()).toString(16).padStart(8,'0')+'\n');}
 catch(e){return failure('hostid',errorReason(e));}
}
