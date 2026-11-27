// procps-ng 4.0.4 top.c inspection utility, 2965-3504.
// File and pipe reads are delegated exclusively to the guest invocation.
import {fmtmk,utf8_embody,utf8_delta,type TopKeyHost,type TopInteractive} from './top.ts';
import {Norm_nlstab as N,Uniq_nlstab as U} from './top_nls.ts';
const enc=new TextEncoder(),dec=new TextDecoder();
export interface InspectSpan {text:string;kind:'normal'|'control'|'match'}
const merge=(spans:InspectSpan[])=>{const out:InspectSpan[]=[];for(const s of spans){const last=out.at(-1);if(last?.kind===s.kind)last.text+=s.text;else out.push({...s});}return out;};
const safe=(s:string)=>s.replace(/[\x00-\x1f\x7f]/g,c=>'^'+String.fromCharCode(c.charCodeAt(0)^64));
const safeMarkup=(s:string)=>safe(s).replace(/~[0-8]/g,'~?');
export function insp_cnt_nl(bytes:Uint8Array):Uint8Array[]{
	const rows:Uint8Array[]=[];let start=0;
	for(let i=0;i<bytes.length;i++)if(bytes[i]===10){rows.push(bytes.subarray(start,i));start=i+1;}
	if(start<bytes.length)rows.push(bytes.subarray(start));
	return rows;
}
export function insp_find_ofs(row:Uint8Array,needle:Uint8Array,col:number):number{
	if(!needle.length)return Infinity;
	for(let i=col;i+needle.length<=row.length;i++)if(needle.every((b,j)=>row[i+j]===b))return i;
	return Infinity;
}
export function insp_mkrow_raw(row:Uint8Array,col:number,cols:number,needle:Uint8Array):InspectSpan[]{
	const out:InspectSpan[]=[];let used=0;
	for(let i=col;i<row.length&&used<cols;i++){
		if(needle.length&&insp_find_ofs(row,needle,i)===i){
			const v=safe(dec.decode(needle)).slice(0,cols-used);out.push({text:v,kind:'match'});used+=v.length;i+=needle.length-1;continue;
		}
		const b=row[i],v=b<32?'^'+String.fromCharCode(b+64):b>126?'<'+b.toString(16).toUpperCase().padStart(2,'0')+'>':String.fromCharCode(b);
		const x=v.slice(0,cols-used);out.push({text:x,kind:b<32||b>126?'control':'normal'});used+=x.length;
	}
	return merge(out);
}
export function insp_mkrow_utf8(row:Uint8Array,col:number,cols:number,needle:Uint8Array,width:(cp:number)=>number):InspectSpan[]{
	let start=Math.min(col,row.length);while(start<row.length&&(row[start]&192)===128)start++;
	const value=dec.decode(row.subarray(start)),search=dec.decode(needle);
	const out:InspectSpan[]=[];let used=0;
	for(let i=0;i<value.length&&used<cols;){
		if(search&&value.startsWith(search,i)){
			const v=safe(dec.decode(enc.encode(search).subarray(0,utf8_embody(search,cols-used,width))));out.push({text:v,kind:'match'});used+=enc.encode(v).length-utf8_delta(v,width);i+=search.length;continue;
		}
		const cp=value.codePointAt(i)!,c=String.fromCodePoint(cp);i+=c.length;
		const v=cp<32?'^'+String.fromCharCode(cp+64):cp===127?' ':c;
		const n=cp<32?2:Math.max(0,width(cp));if(used+n>cols)break;
		out.push({text:v,kind:cp<32?'control':'normal'});used+=n;
	}
	return merge(out);
}
// Render payload separately from show_special syntax; literal "~1" must
// never be mistaken for an attribute delimiter in arbitrary guest files.
export interface InspectPage {header:string;status:string;rows:string[];spans?:InspectSpan[][]}
export async function inspection_utility(s:TopInteractive,host:TopKeyHost,pid:number){
	const proc=s.tasks?.find(p=>Number(p.PIDS_ID_PID)===pid);
	if(!proc){s.message=fmtmk(N.YINSP_pidbad_fmt,pid);return;}
	const entries=s.rc.inspect??[];
	const command=safeMarkup(String(proc.PIDS_CMD??'?'));
	let sel=Math.min(s.inspectIndex??0,entries.length-1);
	const searches=s.inspectSearch??(s.inspectSearch=new Map());
	for(;;){
		const options=entries.map((e,i)=>' '+safeMarkup(e.name)+' '+(i===sel?'~4':'~1')).join('');
		await host.showText(fmtmk(U.YINSP_hdsels_fmt,pid,command,options));
		const key=await host.readKey();
		if(key===null||key==='q'||key==='ESC')return;
		if(key==='LEFT'||key==='END')sel=key==='END'?entries.length-1:(sel+entries.length-1)%entries.length;
		else if(key==='RIGHT'||key==='HOME')sel=key==='HOME'?0:(sel+1)%entries.length;
		else if(key==='ENTER'){
			s.inspectIndex=sel;const entry=entries[sel];
			let bytes:Uint8Array;
			try{
				const target=fmtmk(entry.fmts,pid);
				if(!host.inspectRead)throw Error('Function not implemented');
				bytes=await host.inspectRead(entry.type[0].toLowerCase()==='f'?'file':'pipe',target);
			}catch(e){bytes=enc.encode(fmtmk(N.YINSP_failed_fmt,String((e as Error).message)));}
			const rows=insp_cnt_nl(bytes);
			let row=0,col=0,found=false,search=searches.get(sel)??'';
			for(;;){
				const size=await host.size(),max=Math.max(1,size.rows-4);
				row=Math.max(0,Math.min(row,rows.length-1));col=Math.max(0,col);
				const hdr=fmtmk(U.YINSP_hdview_fmt,String(pid).slice(0,5),command.slice(0,63),search?safeMarkup(search.length<22?search:search.slice(0,19)+'...'):' N/A ');
				const status=fmtmk(N.YINSP_status_fmt,safe(entry.name),String(rows.length).length,bytes.length?row+1:0,String(rows.length).length,rows.length,String(col+size.columns).length,col+1,String(col+size.columns).length,col+size.columns,bytes.length);
				const needle=enc.encode(search);
				const width=host.inspectWcwidth??(()=>1);
				// Raw binary remains visible byte-by-byte. Valid multibyte
				// input uses cell width; never interpret arbitrary ANSI bytes.
				const utf8=bytes.some(b=>b>=128)&&!dec.decode(bytes).includes('\ufffd');
				const spans=rows.slice(row,row+max).map(r=>utf8?insp_mkrow_utf8(r,col,size.columns,needle,width):insp_mkrow_raw(r,col,size.columns,needle));
				const lines=spans.map(r=>r.map(v=>v.text).join(''));
				if(host.showInspection)await host.showInspection({header:hdr,status,rows:lines,spans});
				else await host.showText(hdr+status+'\n'+lines.map(l=>l.replace(/~[0-8]/g,'~?')).join('\n'));
				const k=await host.readKey();
				if(k===null||k==='q'||k==='ESC')return;
				if(k==='ENTER')break;
				if(k==='LEFT')col-=8;else if(k==='RIGHT')col+=8;
				else if(k==='UP')row--;else if(k==='DOWN')row++;
				else if(k==='PGUP'||k==='b')row-=max-1;else if(k==='PGDN'||k===' ')row+=max-1;
				else if(k==='HOME'||k==='g')row=col=0;else if(k==='END'||k==='G'){col=0;row=rows.length-max;}
				else if(k==='='){await (host.promptKey??host.prompt).call(host,entry.type+': '+entry.fmts);}
				else if(['L','/','&','n'].includes(k)){
					if(k==='L'||k==='/'){const v=await host.prompt(N.GET_find_str_txt);if(v===null)continue;search=v;searches.set(sel,v);found=false;}
					if(!search){s.message=N.FIND_no_next_txt;continue;}
					const needle=enc.encode(search);let match=false;
					for(let r=row;r<rows.length;r++){
						const c=insp_find_ofs(rows[r],needle,r===row?col+1:0);
						if(Number.isFinite(c)){row=r;col=c;found=match=true;break;}
					}
					if(!match)s.message=fmtmk(N.FIND_no_find_fmt,found?N.WORD_another_txt:'',search);
				}
			}
		}
		s.inspectIndex=sel;
	}
}
