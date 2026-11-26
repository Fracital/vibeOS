// GNU coreutils 9.7 src/link.c. GPL-3.0-or-later.
// Copyright (C) 2001-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
export interface LinkIO {link(source:string,destination:string):Promise<void>}
const usage=()=> 'Usage: link FILE1 FILE2\n  or:  link OPTION\nCall the link function to create a link named FILE2 to an existing FILE1.\n\n'+ancillary('link');
export async function main(args:readonly string[],io:LinkIO,env:Record<string,string>={}):Promise<CommandResult>{
 const a=parseOptions('link',args,usage,'Michael Stone',[],env);if(!Array.isArray(a))return a;
 if(a.length<2)return failure('link',a.length?'missing operand after '+forcedQuote(a[0]):'missing operand',true);
 if(a.length>2)return failure('link','extra operand '+forcedQuote(a[2]),true);
 try{await io.link(a[0],a[1]);return success();}catch(e){return failure('link','cannot create link '+forcedQuote(a[1])+' to '+forcedQuote(a[0])+': '+errorReason(e));}
}
