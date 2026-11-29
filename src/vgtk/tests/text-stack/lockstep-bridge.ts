// Test-only lockstep differential, copied into a private stage by
// stage-lockstep.sh. Every vgtk_text_* call the live session makes on the
// TypeScript module is replayed with the same inputs on the shipping wasm
// module (and cursor calls on the native cursor oracle build), and every
// Cairo surface operation runs on a TS and a wasm surface. Outputs (return
// value, layout extents, metrics, drawn BGRA, Cairo readback) are compared
// byte for byte. The page keeps using the TS result, so the session behaves
// exactly as with vgtk-text=js.
import type {TextModule} from './guestText';
import type {CairoSurfaceFactory} from './cairoRasterizer';
import {CairoRasterizer} from './cairoRasterizer';
import {TsCairoRasterizer} from './cairoRasterizerTs';

type Stat={total:number;exact:number};
type Diff=Record<string,unknown>;
interface State{stats:Record<string,Stat>;diffs:Diff[];phase:string;errors:string[];oracle:boolean;cell:string}
const top=globalThis as typeof globalThis&{__vgtkLockstep?:State};
const state=():State=>top.__vgtkLockstep??=({stats:{},diffs:[],phase:'boot',errors:[],oracle:false,cell:''});
const maxDiffs=400;
const record=(name:string,ok:boolean,diff?:()=>Diff)=>{
	const s=state(),key=s.phase+'|'+name,st=s.stats[key]??={total:0,exact:0};
	st.total++;if(ok){st.exact++;return;}
	if(s.diffs.length<maxDiffs)s.diffs.push({phase:s.phase,name,...diff?.()});
};
// Out-buffer argument index and byte length per entry.
type Ptr=[number,(args:readonly (number|string)[])=>number];
const ptrs:Record<string,Ptr[]>={
	vgtk_text_font_metrics:[[1,()=>8]],
	vgtk_text_context_metrics:[[1,()=>12]],
	vgtk_text_layout:[[9,()=>40]],
	vgtk_text_layout_units:[[9,()=>40]],
	vgtk_text_cursor:[[2,()=>32]],
	vgtk_text_draw:[[1,a=>Number(a[4])*Number(a[3])]],
};
const mapArg=new Set(['vgtk_text_new','vgtk_text_font_map_free']);
const layoutEntries=new Set(['vgtk_text_free','vgtk_text_font_metrics','vgtk_text_context_metrics','vgtk_text_layout','vgtk_text_layout_units','vgtk_text_cursor','vgtk_text_draw']);
const int32=(bytes:Uint8Array)=>Array.from(new Int32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)));

class Mirror{
	readonly maps=new Map<number,number>();
	readonly layouts=new Map<number,number>();
	readonly addresses=new Map<number,number>();
	constructor(readonly module:TextModule,readonly label:'wasm'|'oracle'){}
}
function pixelDiff(a:Uint8Array,b:Uint8Array,width:number,height:number,stride:number){
	let count=0,minX=width,minY=height,maxX=-1,maxY=-1,maxDelta=0;
	for(let y=0;y<height;y++)for(let x=0;x<width;x++){
		const i=y*stride+x*4;let d=0;
		for(let k=0;k<4;k++)d=Math.max(d,Math.abs(a[i+k]-b[i+k]));
		if(d){count++;maxDelta=Math.max(maxDelta,d);minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}
	}
	return {pixels:count,maxDelta,bbox:count?[minX,minY,maxX+1,maxY+1]:null};
}

export function createLockstepModule(ts:TextModule,ref:TextModule,oracle?:TextModule):TextModule&{__lockstepCairo():CairoSurfaceFactory}{
	state().oracle=!!oracle;
	const mirrors=[new Mirror(ref,'wasm'),...(oracle?[new Mirror(oracle,'oracle')]:[])];
	const live=new Map<number,number>();
	const inputs=new Map<number,{font?:unknown;last?:unknown}>();
	const all=[ts,ref,...(oracle?[oracle]:[])];
	const env=new Proxy({} as Record<string,string>,{set(_t,key,value){
		if(typeof key!=='string')return false;
		for(const m of all)if(m.ENV)m.ENV[key]=value;
		return true;
	}});
	const fs:TextModule['FS']={
		mkdirTree(path){for(const m of all)m.FS.mkdirTree(path);},
		writeFile(path,bytes){for(const m of all)m.FS.writeFile(path,bytes);},
		symlink(target,path){for(const m of all)m.FS.symlink(target,path);},
	};
	const call=(name:string,result:'number'|null,types:readonly ('number'|'string')[],args:readonly (number|string)[]):number=>{
		const key=Number(args[0]);
		// Layout diagnostics must describe this call, not the previous text.
		if((name==='vgtk_text_layout'||name==='vgtk_text_layout_units')&&inputs.has(key))inputs.get(key)!.last={entry:name,text:args[1],options:args.slice(2,9)};
		// The wrapper writes inputs (draw backdrops) into TS heap blocks;
		// copy every live block to the mirrors before the call.
		for(const m of mirrors){
			const heap=m.module.HEAPU8,src=ts.HEAPU8;
			for(const [address,bytes] of live){const target=m.addresses.get(address);if(target)heap.set(src.subarray(address,address+bytes),target);}
		}
		let value=0,error:unknown;
		try{value=ts.ccall(name,result,types,args);}catch(e){error=e;}
		const outs=(ptrs[name]??[]).map(([i,len])=>{const a=Number(args[i]),l=len(args);return {i,a,l,bytes:ts.HEAPU8.slice(a,a+l)};});
		for(const m of mirrors){
			// The shipping module has no cursor export; the oracle answers it.
			if(name==='vgtk_text_cursor'&&m.label==='wasm')continue;
			if(m.label==='oracle'&&(name==='vgtk_text_draw'||name==='vgtk_text_font_metrics'||name==='vgtk_text_context_metrics'))continue;
			const margs=args.slice();
			if(mapArg.has(name))margs[0]=m.maps.get(key)??0;
			else if(layoutEntries.has(name))margs[0]=m.layouts.get(key)??0;
			for(const o of outs)margs[o.i]=m.addresses.get(o.a)??0;
			let mv=0,merror:unknown;
			try{mv=m.module.ccall(name,result,types,margs);}catch(e){merror=e;}
			if(name==='vgtk_text_font_map'){if(value)m.maps.set(value,mv);continue;}
			if(name==='vgtk_text_new'){if(value)m.layouts.set(value,mv);continue;}
			if(name==='vgtk_text_free'){m.layouts.delete(key);continue;}
			if(name==='vgtk_text_font_map_free'){m.maps.delete(key);continue;}
			if(name!=='vgtk_text_cursor'&&m.label==='oracle')continue;
			const mo=outs.map(o=>m.module.HEAPU8.slice(margs[o.i] as number,(margs[o.i] as number)+o.l));
			const same=!!value===!!mv&&!error===!merror&&(!value||outs.every((o,i)=>o.bytes.every((b,j)=>b===mo[i][j])));
			record(name,same,()=>{
				const info=inputs.get(key),d:Diff={ts:value,wasm:mv,tsError:error?String(error):undefined,wasmError:merror?String(merror):undefined,font:info?.font,input:info?.last};
				if(name==='vgtk_text_draw'){
					const [,,width,height,stride,scale,x,y,...color]=args.map(Number);
					Object.assign(d,{target:{width,height,stride,scale,x,y,color},...pixelDiff(outs[0].bytes,mo[0],width,height,stride)});
				}else{
					Object.assign(d,{args:args.filter((_,i)=>!outs.some(o=>o.i===i)),tsOut:outs.map(o=>int32(o.bytes)),wasmOut:mo.map(int32)});
				}
				return d;
			});
		}
		if(name==='vgtk_text_new'&&value)inputs.set(value,{font:args.slice(1)});
		if(name==='vgtk_text_free')inputs.delete(key);
		if(error)throw error;
		return value;
	};
	const module={
		get HEAPU8(){return ts.HEAPU8;},
		get HEAP32(){return ts.HEAP32;},
		_vgtk_text_cursor:ts._vgtk_text_cursor,
		_malloc(bytes:number){
			const address=ts._malloc(bytes);
			if(address){live.set(address,bytes);for(const m of mirrors)m.addresses.set(address,m.module._malloc(Math.max(bytes,1)));}
			return address;
		},
		_free(address:number){
			ts._free(address);live.delete(address);
			for(const m of mirrors){const a=m.addresses.get(address);if(a)m.module._free(a);m.addresses.delete(address);}
		},
		ccall:call,
		FS:fs,
		ENV:env,
		PThread:{terminateAllThreads(){ref.PThread?.terminateAllThreads();oracle?.PThread?.terminateAllThreads();}},
		__lockstepCairo:()=>lockstepCairo(ref),
	};
	return module as unknown as TextModule&{__lockstepCairo():CairoSurfaceFactory};
}

const surfaceSides=new WeakMap<object,{ts:object;wasm:object}>();
function lockstepCairo(ref:TextModule):CairoSurfaceFactory{
	const tsFactory=new TsCairoRasterizer(),wasmFactory=new CairoRasterizer(ref);
	let serial=0;
	return {
		createSurface(width:number,height:number,deviceScale=1){
			const ts=tsFactory.createSurface(width,height,deviceScale),wasm=wasmFactory.createSurface(width,height,deviceScale);
			const id=++serial,ops:string[]=[];
			const proxy=new Proxy(ts,{get(target,key){
				const value=Reflect.get(target,key,target);
				if(typeof value!=='function')return value;
				return (...args:unknown[])=>{
					const name=String(key);
					if(ops.length<96)ops.push(name+(args.length?'('+args.map(a=>typeof a==='number'?+a.toFixed(3):typeof a).join(',')+')':''));
					const targs=args.map(a=>a&&typeof a==='object'&&surfaceSides.has(a)?surfaceSides.get(a)!.ts:a);
					const margs=args.map(a=>a&&typeof a==='object'&&surfaceSides.has(a)?surfaceSides.get(a)!.wasm:a);
					let tv:unknown,te:unknown,wv:unknown,we:unknown;
					try{tv=(value as (...a:unknown[])=>unknown).apply(target,targs);}catch(e){te=e;}
					try{wv=(Reflect.get(wasm,key,wasm) as (...a:unknown[])=>unknown).apply(wasm,margs);}catch(e){we=e;}
					if(name==='readPixels'||name==='readRgba'){
						const a=tv as Uint8Array|undefined,b=wv as Uint8Array|undefined;
						const same=!te===!we&&(!a||!!b&&a.length===b.length&&a.every((v,i)=>v===b[i]));
						record('cairo.'+name,same,()=>({surface:id,size:[ts.pixelWidth,ts.pixelHeight],scale:deviceScale,ops:ops.slice(),tsError:te?String(te):undefined,wasmError:we?String(we):undefined,
							...(a&&b&&a.length===b.length?pixelDiff(a,b,ts.pixelWidth,ts.pixelHeight,ts.pixelWidth*4):{})}));
					}else if(!te!==!we)record('cairo.'+name,false,()=>({surface:id,ops:ops.slice(),tsError:te?String(te):undefined,wasmError:we?String(we):undefined}));
					if(te)throw te;
					return tv;
				};
			}});
			surfaceSides.set(proxy,{ts,wasm});
			return proxy as never;
		},
		dispose(){tsFactory.dispose();wasmFactory.dispose();},
	};
}
