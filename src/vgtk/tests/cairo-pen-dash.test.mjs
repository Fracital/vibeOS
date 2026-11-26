// Compare private C pen and dash outputs; no duplicate oracle arithmetic.
export function checkPenDash(module,pen,dash,dpr){
	let checks=0,words=0,seed=0x991e1c03;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const vectors=[[0,0],[1,0],[0,1],[-1,0],[0,-1],[2,1],[-2,1],[-2,-1],[2,-1]];
	for(let i=0;i<30;i++)vectors.push([(rand()|0)%8192,(rand()|0)%8192]);
	const pairs=vectors.map((v,i)=>[...v,...vectors[(i*13+7)%vectors.length]]);
	const mat=module._malloc(48),vec=module._malloc(pairs.length*16),out=module._malloc(524288);
	try{
		const doubles=(ptr,n)=>new Float64Array(module.HEAPU8.buffer,ptr,n);
		const compare=(actual,n,expected,details)=>{
			if(n!==actual.length||actual.some((v,i)=>!Object.is(v,expected[i])&&v!==expected[i])){
				const index=actual.findIndex((v,i)=>v!==expected[i]);
				throw Error(JSON.stringify({details,n,actualLength:actual.length,index,actual:actual.slice(Math.max(0,index-3),index+5),expected:Array.from(expected.slice(Math.max(0,index-3),index+5))}));
			}
			checks++;words+=n;
		};
		module.HEAP32.set(pairs.flat(),vec/4);
		const matrices=[[1,0,0,1,0,0],[0,1,-1,0,2,4],[1.003,0,0,0.999,0,0],[-1.5,0,0,0.75,8,3],[1.5,0.25,0.75,1,2,7]];
		for(let i=0;i<35;i++)matrices.push([0.25+rand()%16/8,(rand()|0)%16/32,(rand()|0)%16/32,0.25+rand()%16/8,0,0]);
		for(const a of matrices)for(const radius of [0.01,0.25,0.75,1,2.25,8.75])for(const tol of [0.02,0.1,0.5]){
			const values=a.map((v,i)=>i<4?v*dpr:v);
			const [xx,yx,xy,yy,x0,y0]=values,m={xx,yx,xy,yy,x0,y0};
			doubles(mat,6).set(values);
			const vertices=pen.createPen(radius,tol,m),actual=[vertices.length];
			for(const v of vertices)actual.push(v.point.x,v.point.y,v.cw.dx,v.cw.dy,v.ccw.dx,v.ccw.dy);
			for(const [ax,ay,bx,by] of pairs){
				const input={dx:ax,dy:ay},output={dx:bx,dy:by};
				actual.push(pen.activeCwVertex(vertices,input),pen.activeCcwVertex(vertices,input),
					...pen.activeCwVertices(vertices,input,output),...pen.activeCcwVertices(vertices,input,output));
			}
			const n=module.ccall('vgtk_test_pen','number',Array(7).fill('number'),[radius,tol,mat,vec,pairs.length,out,131072]);
			compare(actual,n,module.HEAP32.subarray(out/4,out/4+Math.max(n,0)),{type:'pen',m,radius,tol,dpr});
		}
		const ds=module._malloc(4096),ss=module._malloc(4096);
		try{
			const patterns=[[],[1],[0,1],[1,0],[1,0,2,3],[1,2,0,3,4],[0,1,0,2,0],[1,1/2048],[0],[1,0,0,1],[2,3,4]];
			for(let i=0;i<100;i++)patterns.push(Array.from({length:1+rand()%8},()=>rand()%6===0?0:(rand()%4096)/256));
			for(const pattern of patterns)for(const offset of [-123.75,-1.375,0,0.125,1,3.75,123.75]){
				let normalized;
				try{normalized=dash.normalizeDash(pattern,offset);}catch{}
				doubles(ds,pattern.length).set(pattern);
				const steps=Array.from({length:32},()=>rand()%16/256);
				// Drive exactly as the stroker does: never exceed dash_remain.
				const state=normalized?new dash.CairoStrokeDash(normalized):undefined;
				const actual=normalized?[normalized.dashes.length,normalized.offset,...normalized.dashes]:[];
				if(state?.dashed){
					for(let i=0;i<=steps.length;i++){
						if(i){steps[i-1]=Math.min(steps[i-1],Math.max(0,state.remain));state.step(steps[i-1]);}
						actual.push(state.index,+state.on,+state.startsOn,state.remain);
					}
				}
				doubles(ss,steps.length).set(steps);
				const n=module.ccall('vgtk_test_dash','number',Array(7).fill('number'),[ds,pattern.length,offset,ss,steps.length,out,65536]);
				if(!normalized){if(n!==-1)throw Error('Invalid dash not rejected');checks++;continue;}
				compare(actual,n,doubles(out,Math.max(n,0)),{type:'dash',pattern,offset,dpr});
			}
		}finally{module._free(ds);module._free(ss);}
	}finally{module._free(mat);module._free(vec);module._free(out);}
	return {checks,words};
}
