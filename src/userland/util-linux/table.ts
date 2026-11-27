// C-locale, non-terminal libsmartcols output subset. Keep nulls distinct.
export type Cell=string|number|bigint|boolean|null;
const value=(v:Cell)=>v===null?'':typeof v==='boolean'?(v?'yes':'no'):String(v);
const escaped=(s:string)=>s.replace(/[\x00-\x20\x7f\\"]/g,c=>'\\x'+c.charCodeAt(0).toString(16).padStart(2,'0'));
const json=(v:Cell)=>typeof v==='bigint'?String(v):JSON.stringify(v);
export function table(name:string,cols:string[],rows:Cell[][],o:{raw?:boolean;json?:boolean;pairs?:boolean;noheadings?:boolean;right?:string[]}={}):string{
 if(o.json)return '{\n   '+JSON.stringify(name)+': [\n'+rows.map(row=>'      {\n'+row.map((v,i)=>'         '+JSON.stringify(cols[i].toLowerCase())+': '+json(v)).join(',\n')+'\n      }').join(',').replaceAll('},      {','},{')+'\n   ]\n}\n';
 if(o.pairs)return rows.map(row=>row.map((v,i)=>cols[i]+'="'+escaped(value(v))+'"').join(' ')+'\n').join('');
 if(!rows.length)return '';
 const widths=cols.map((c,i)=>Math.max(o.noheadings?0:c.length,...rows.map(r=>value(r[i]).length)));
 const line=(row:Cell[])=>row.map((v,i)=>{const s=value(v);return o.raw?escaped(s):o.right?.includes(cols[i])?s.padStart(widths[i]):i===row.length-1?s:s.padEnd(widths[i]);}).join(' ')+'\n';
 return (o.noheadings?'':line(cols))+rows.map(line).join('');
}
export function humanSize(bytes:bigint):string{
 let scale=1n,i=0;while(i<8&&bytes>=scale*1024n){scale*=1024n;i++;}
 if(!i)return String(bytes);
 const tenth=(bytes*10n+scale/2n)/scale;return String(tenth/10n)+(tenth%10n?'.'+String(tenth%10n):'')+'KMGTPEZY'[i-1];
}
