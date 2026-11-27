// GNU coreutils 9.7 src/unlink.c. GPL-3.0-or-later.
// Copyright (C) 2001-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
export interface UnlinkIO {unlink(path:string):Promise<void>}
const usage=()=> 'Usage: unlink FILE\n  or:  unlink OPTION\nCall the unlink function to remove the specified FILE.\n\n'+ancillary('unlink');
export async function main(args:readonly string[],io:UnlinkIO,env:Record<string,string>={}):Promise<CommandResult>{
 const a=parseOptions('unlink',args,usage,'Michael Stone',[],env);if(!Array.isArray(a))return a;
 if(!a.length)return failure('unlink','missing operand',true);
 if(a.length>1)return failure('unlink','extra operand '+forcedQuote(a[1]),true);
 try{await io.unlink(a[0]);return success();}catch(e){return failure('unlink','cannot unlink '+forcedQuote(a[0])+': '+errorReason(e));}
}
