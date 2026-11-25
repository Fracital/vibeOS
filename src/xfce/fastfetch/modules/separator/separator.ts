// fastfetch 2.71.0 src/modules/separator/separator.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, unsupported } from "../types";
export const ffPrintSeparator: Module = ({guest,uname},options) => unsupported([{key:null,text:String(options.string??'-').repeat(guest.identity.userName.length+1+uname.nodename.split('.')[0].length),kind:'separator'}]);
