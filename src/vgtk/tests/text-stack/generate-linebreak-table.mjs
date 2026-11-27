// Extract the actual pinned GLib Unicode line break property table.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const lines=[];
const m=await (await import(pathToFileURL(resolve(process.argv[2])).href)).default({print:s=>lines.push(s)});
try{m.ccall('vgtk_test_linebreak_data',null,[],[]);}finally{m.PThread?.terminateAllThreads();}
const classes='BK CR LF CM SG ZW IN GL CB SP BA BB B2 HY NS OP CL QU EX ID NU IS SY AL PR PO SA AI XX NL WJ JL JV JT H2 H3 CP CJ HL RI EB EM ZWJ AK AP AS VF VI'.split(' ');
console.log('// Generated from pinned guest GLib g_unichar_break_type. See GLib COPYING.\nexport type LB='+classes.map(s=>"'"+s+"'").join('|')+';\nconst names:readonly LB[]='+JSON.stringify(classes)+';\nconst ranges:readonly (readonly [number,number,number])[]=[');
for(const l of lines){const [a,b,c]=l.split(' ');if(!classes[Number(c)])throw Error(l);console.log(' [0x'+a.toLowerCase()+',0x'+b.toLowerCase()+','+c+'],');}
console.log('];\nexport function lineBreakType(cp:number):LB{let lo=0,hi=ranges.length;while(lo<hi){const mid=(lo+hi)>>>1,[a,b,c]=ranges[mid];if(cp<a)hi=mid;else if(cp>b)lo=mid+1;else return names[c];}return "XX";}');
