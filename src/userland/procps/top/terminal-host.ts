// procps-ng 4.0.4 top.c foreground terminal boundary. No separate tty.
// The byte transport is the authenticated child endpoint of GuestPty.
import {capsmk,show_special,utf8_delta,utf8_embody,type RCW,type Wcwidth,type TopCaps,type TopTerminfo,type BottomPanel,type display_fields} from './top.ts';

export interface GuestTermios {
	iflag:number;oflag:number;cflag:number;lflag:number;line:number;cc:Uint8Array;ispeed:number;ospeed:number;
}
export interface TopTerminalEndpoint {
	isatty():Promise<boolean>;
	tcgetattr():Promise<GuestTermios>;
	tcsetattr(t:GuestTermios,when:'now'|'drain'|'flush'):Promise<void>;
	size():Promise<{rows:number;columns:number}>;
	// null is EOF; empty array is EAGAIN/EINTR. Never read from the master.
	read(wait:boolean,max:number):Promise<Uint8Array|null>;
	write(bytes:Uint8Array):Promise<number>;
}
const E='\x1b', clear=E+'[H'+E+'[2J',home=E+'[H',clrEos=E+'[J',hide=E+'[?25l',
	normal=E+'[?12l'+E+'[?25h',huge=E+'[?12;25h',keypad=E+'[?1h'+E+'=',local=E+'[?1l'+E+'>';
const cup=(x:number,y:number)=>E+'['+(y+1)+';'+(x+1)+'H';
const encoder=new TextEncoder();
const clone=(t:GuestTermios)=>({...t,cc:t.cc.slice()});

// Verified against devbox infocmp -1 xterm-256color. Reject other TERM values
// until their real terminfo capabilities are supplied; no ANSI fallback.
export const xterm256:TopTerminfo={
	norm:E+'(B'+E+'[m',bold:E+'[1m',reverse:E+'[7m',origPair:E+'[39;49m',clrEol:E+'[K',colors:256,
	setaf:n=>E+'['+(n<8?'3'+n:n<16?'9'+(n-8):'38;5;'+n)+'m',
};

export function whack_terminal(t:GuestTermios):GuestTermios {
	const n=clone(t);
	n.lflag|=1;n.lflag&=~(2|8|16|0x200|0x80);
	n.oflag&=~0x1800;n.iflag=(n.iflag|2)&~1;
	n.cc[6]=1;n.cc[5]=0;return n;
}

const keys:Record<string,string>={ '\x1bOA':'UP','\x1bOB':'DOWN','\x1bOC':'RIGHT','\x1bOD':'LEFT',
	'\x1bOH':'HOME','\x1bOF':'END','\x1b[2~':'INS','\x1b[3~':'DEL','\x1b[5~':'PGUP','\x1b[6~':'PGDN',
	'\x1b[Z':'BTAB','\x1b\t':'BTAB','\x1bh':'LEFT','\x1bj':'DOWN','\x1bk':'UP','\x1bl':'RIGHT',
	'\x1b\b':'HOME','\x1b\n':'PGDN','\x1b\v':'PGUP','\x1b\f':'END',
	'\u00e8':'LEFT','\u00ea':'DOWN','\u00eb':'UP','\u00ec':'RIGHT',
	'\u0088':'HOME','\u008a':'PGDN','\u008b':'PGUP','\u008c':'END',
	'\x1b[A':'UP','\x1b[B':'DOWN','\x1b[C':'RIGHT','\x1b[D':'LEFT','\x1b[H':'HOME','\x1b[F':'END',
	'\x1b':'ESC','\x7f':'BKSP','\b':'BKSP','\n':'ENTER','\r':'ENTER'};

export class TopTerminal {
	readonly terminfo=xterm256;
	private original:GuestTermios|null=null;
	private caps:TopCaps|null=null;
	private msgRow=0;
	private first=true;
	private previousRows:string[]=[];
	private previousSize='';
	private interrupted=false;
	private lastKeyAt=0;
	invalidate(){this.first=true;this.previousRows=[];}
	interruptInput(){this.interrupted=true;}
	private savedKeys:string[]=[];
	private readonly decoder=new TextDecoder();
	private history:string[]=[];
	private overwrite=false;
	private readonly endpoint:TopTerminalEndpoint;
	private readonly wcwidth:Wcwidth;
	private readonly aborted:()=>boolean;
	constructor(endpoint:TopTerminalEndpoint,term:string,wcwidth:Wcwidth,aborted:()=>boolean=()=>false){
		this.endpoint=endpoint;this.wcwidth=wcwidth;this.aborted=aborted;
		if(term!=='xterm-256color')throw Error('Unsupported terminfo: '+term);
	}
	configureWindow(q:RCW){this.caps=capsmk(q,this.terminfo);}
	size=()=>this.endpoint.size();
	isatty=()=>this.endpoint.isatty();
	private async put(s:string){
		const b=encoder.encode(s);
		for(let at=0;at<b.length;){
			const n=await this.endpoint.write(b.subarray(at));
			if(n<=0||n>b.length-at)throw Error('Invalid terminal write count');
			at+=n;
		}
	}
	async enter(){
		if(this.original)throw Error('Terminal already entered');
		this.original=clone(await this.endpoint.tcgetattr());
		try{await this.endpoint.tcsetattr(whack_terminal(this.original),'flush');await this.put(keypad+hide);this.invalidate();}
		catch(e){await this.restore();throw e;}
	}
	async restore(){
		const t=this.original;if(!t)return;this.original=null;
		await this.endpoint.tcsetattr(t,'flush');
		const {rows}=await this.size();
		await this.put(local+cup(0,rows)+'\n'+normal+this.terminfo.clrEol);
	}
	private translate(b:Uint8Array,editing:boolean):string{
		const text=this.decoder.decode(b);
		if(!text)return '';
		if(editing&&text.charCodeAt(0)>=32&&text.charCodeAt(0)!==127&&!keys[text]){
			const all=[...text].map(c=>keys[c]??c);this.savedKeys.push(...all.slice(1));return all[0];
		}
		const last=text.lastIndexOf(E);
		const tail=last<0?text:text.slice(last>0&&text[last-1]===E?last-1:last);
		if(this.original&&tail===String.fromCharCode(this.original.cc[2]))return 'BKSP';
		return keys[tail]??(text.startsWith(E)&&text.length>1?'':text[0]);
	}
	private async read(editing:boolean,ms:number):Promise<{kind:'key';key:string}|{kind:'refresh'}|{kind:'eof'}|{kind:'interrupt'}>{
		if(editing&&this.savedKeys.length)return {kind:'key',key:this.savedKeys.shift()!};
		this.savedKeys=[];
		const start=Date.now(),size=await this.size();
		let lastSizeCheck=start;
		for(;;){
			if(this.interrupted){this.interrupted=false;return {kind:'interrupt'};}
			if(this.aborted())return {kind:'eof'};
			const b=await this.endpoint.read(false,255);
			if(b===null)return {kind:'eof'};
			if(b.length){this.lastKeyAt=Date.now();return {kind:'key',key:this.translate(b,editing)};}
			const now=Date.now();
			if(now-start>=ms)return {kind:'refresh'};
			if(now-lastSizeCheck>=250){
				lastSizeCheck=now;
				const next=await this.size();
				if(next.rows!==size.rows||next.columns!==size.columns)return {kind:'refresh'};
			}
			const pollMs=(editing||now-this.lastKeyAt<1000)?4:16;
			await new Promise<void>(r=>setTimeout(r,Math.min(pollMs,Math.max(1,ms-(Date.now()-start)))));
		}
	}
	async waitInput(ms:number){const r=await this.read(false,ms);return r.kind==='interrupt'?{kind:'refresh' as const}:r;}
	async readKey():Promise<string|null>{
		for(;;){const r=await this.read(false,Infinity);if(r.kind==='eof'||r.kind==='interrupt')return null;if(r.kind==='key')return r.key;}
	}
	private width(s:string){return encoder.encode(s).length-utf8_delta(s,this.wcwidth);}
	private clip(s:string,cols:number){return this.decoder.decode(encoder.encode(s).subarray(0,utf8_embody(s,Math.max(0,cols),this.wcwidth)));}
	async promptKey(text:string):Promise<string|null>{
		const {columns}=await this.size(),c=this.caps;
		await this.put(cup(0,this.msgRow)+(c?.prompt??'')+this.clip(text,columns-2)+' '+(c?.off??'')+this.terminfo.clrEol+huge);
		try{return await this.readKey();}finally{await this.put(hide);}
	}
	async prompt(text:string):Promise<string|null>{
		const {columns}=await this.size(),c=this.caps;
		const p=this.clip(text,columns-2),beg=this.width(p)+1;
		await this.put(cup(0,this.msgRow)+(c?.prompt??'')+p+' '+(c?.off??'')+this.terminfo.clrEol+(this.overwrite?huge:normal));
		let chars:string[]=[],cur=0,h=-1;
		for(;;){
			const r=await this.read(true,Infinity);if(r.kind==='refresh')continue;
			if(r.kind==='eof'||r.kind==='interrupt'||r.key==='ESC'){await this.put(hide);return null;}
			const key=r.key;
			if(key==='ENTER'){
				const val=chars.join('');
				if(val)this.history=[val,...this.history.filter(v=>v!==val)].slice(0,50);
				await this.put(hide);return val;
			}
			switch(key){
				case 'INS':this.overwrite=!this.overwrite;await this.put(this.overwrite?huge:normal);break;
				case 'DEL':chars.splice(cur,1);break;
				case 'BKSP':if(cur)chars.splice(--cur,1);break;
				case 'LEFT':cur=Math.max(0,cur-1);break;
				case 'RIGHT':cur=Math.min(chars.length,cur+1);break;
				case 'HOME':cur=0;break;
				case 'END':cur=chars.length;break;
				case 'UP':if(h+1<this.history.length){chars=[...this.history[++h]];cur=chars.length;}break;
				case 'DOWN':if(h>=0){chars=[...(this.history[--h]??'')];cur=chars.length;}break;
				default:if([...key].length===1&&key.charCodeAt(0)>=32&&encoder.encode(chars.join('')).length<251&&beg+this.width(chars.join(''))+2<columns)chars.splice(cur++,this.overwrite?1:0,key);
			}
			await this.put(cup(beg,this.msgRow)+this.terminfo.clrEol+chars.join('')+cup(beg+this.width(chars.slice(0,cur).join('')),this.msgRow));
		}
	}
	async showText(text:string,mode?:"help"|"color-first"|"color-next"){
		const {columns}=await this.size(),c=this.caps;
		const prefix=mode==="color-next"?home:mode==="color-first"?huge+clear+home:mode==="help"?huge+clear:clear;
		await this.put(prefix+show_special(text,columns,this.wcwidth,c?.captab,c?.off,this.terminfo.clrEol)+clrEos);
		this.invalidate();
	}
	async showInspection(page:import('./inspection.ts').InspectPage){
		await this.showText(page.header);
		const c=this.caps,{columns}=await this.size();
		this.msgRow=3;
		await this.put(cup(0,3)+(c?.header??'')+this.clip(page.status,columns).padEnd(columns)+(c?.off??'')+this.terminfo.clrEol);
		for(const [i,line] of page.rows.entries()){
			const spans=page.spans?.[i],rendered=spans?spans.map(v=>(v.kind==='control'?c?.message??'':v.kind==='match'?c?.header??'':this.terminfo.norm)+v.text+(c?.off??'')).join(''):line;
			await this.put(cup(0,i+4)+rendered+this.terminfo.clrEol);
		}
	}
	async showFields(header:string,view:ReturnType<typeof display_fields>){
		await this.showText(header);
		const c=this.caps;
		if(view.error){await this.put(cup(0,4)+view.error);return;}
		for(const cell of view.cells){
			const e=cell.extended?c?.header??'':'',bold=c?.captab[2]??this.terminfo.bold,norm=this.terminfo.norm;
			await this.put(cup(cell.x,cell.y)+(cell.active?'*':' ')+(cell.active?bold:norm)+e+' '+(cell.focused?c?.header??'':'')+cell.label+norm+(cell.active?bold:'')+e+' '+cell.suffix+norm);
		}
		await this.put(c?.off??'');
	}
	async showFrame(text:string,summaryRows:number,_header:string,message:string,bottom?:BottomPanel|null){
		this.msgRow=summaryRows;
		const c=this.caps,{rows,columns}=await this.size();
		const key=rows+'x'+columns+':'+(bottom?.reserved??0);
		if(key!==this.previousSize){this.invalidate();this.previousSize=key;}
		// PUFF: unchanged complete rows advance with newline only.
		// Msg_row is never cached, as prompts/messages can overwrite it.
		const lines=text.split('\n');
		const limit=rows-(bottom?.reserved??0),visible=lines.slice(0,limit);
		let output=(this.first?clear:home)+hide;
		for(let i=0;i<visible.length;i++){
			const line=visible[i];
			if(this.first||i===summaryRows||this.previousRows[i]!==line)output+=line;
			if(i<visible.length-1)output+='\n';
		}
		if(visible.length<limit)output+='\n'+clrEos;
		await this.put(output);
		this.previousRows=visible;
		this.first=false;
		if(bottom){
			const y=Math.max(0,rows-bottom.reserved);
			await this.put(cup(0,y)+(c?.header??'')+this.clip(bottom.header,columns).padEnd(columns)+(c?.off??'')+cup(0,y+1)+clrEos);
			for(const [i,part] of bottom.parts.entries())await this.put((i?bottom.separator:'')+(i===bottom.focus?this.terminfo.reverse:this.terminfo.norm)+part+this.terminfo.norm);
		}
		if(message)await this.put(cup(0,this.msgRow)+(c?.message??'')+' '+this.clip(message,columns-2)+' '+(c?.off??'')+this.terminfo.clrEol);
	}
}

// Dusk's published child endpoint IPC (nativeHost.ts). Caller identity is
// bound by the provider; no caller PID or master handle crosses this seam.
export type ChildTtyIpc=(request:Record<string,unknown>)=>{value?:unknown;error?:string};
export function child_terminal_endpoint(ipc:ChildTtyIpc):TopTerminalEndpoint {
	const call=(f:string,args:Record<string,unknown>={})=>{
		const r=ipc({f,...args});if(r.error)throw Error(r.error);return r.value;
	};
	const bytes=(v:unknown,method:string)=>{
		if(!Array.isArray(v)||!v.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('Invalid '+method+' reply');
		return Uint8Array.from(v);
	};
	const ioctl=(request:number,data?:Uint8Array)=>bytes(call('vibe.pty.ioctl',{fd:0,request,...(data?{bytes:Array.from(data)}:{})}),'ioctl');
	const decode=(b:Uint8Array):GuestTermios=>{
		if(b.length!==60)throw Error('Invalid TCGETS reply');
		const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
		return {iflag:v.getUint32(0,true),oflag:v.getUint32(4,true),cflag:v.getUint32(8,true),lflag:v.getUint32(12,true),
			line:b[16],cc:b.slice(17,49),ispeed:v.getUint32(52,true),ospeed:v.getUint32(56,true)};
	};
	const encode=(t:GuestTermios)=>{
		if(t.cc.length!==32)throw Error('Invalid termios cc');
		const b=new Uint8Array(60),v=new DataView(b.buffer);
		v.setUint32(0,t.iflag,true);v.setUint32(4,t.oflag,true);v.setUint32(8,t.cflag,true);v.setUint32(12,t.lflag,true);
		b[16]=t.line;b.set(t.cc,17);v.setUint32(52,t.ispeed,true);v.setUint32(56,t.ospeed,true);return b;
	};
	return {
		async isatty(){return call('tty.isatty',{fd:0})===true&&call('tty.isatty',{fd:1})===true;},
		async tcgetattr(){return decode(ioctl(0x5401));},
		async tcsetattr(t,when){ioctl(when==='flush'?0x5404:when==='drain'?0x5403:0x5402,encode(t));},
		async size(){
			const v=call('tty.getWinSize',{fd:0});
			if(!Array.isArray(v)||v.length!==2||!v.every(n=>Number.isSafeInteger(n)&&n>0))throw Error('Invalid tty size');
			return {columns:v[0],rows:v[1]};
		},
		async read(wait,max){const r=call('vibe.pty.read',{wait,max});return r===null?null:bytes(r,'read');},
		async write(data){
			const r=call('vibe.pty.write',{fd:1,data:Array.from(data)});
			if(typeof r!=='number'||!Number.isInteger(r)||r<0||r>data.length)throw Error('Invalid tty write');
			return r;
		},
	};
}
