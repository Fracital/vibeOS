// Exact raw Pixman A1/A8 trap coverage, including additive overlap.
export function checkTrapezoids(module,rasterizer,scale){
	let seed=0x5abced;
	const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
	const fixed=n=>Math.round(n*256*scale);
	const b={x:0,y:0,width:32*scale,height:26*scale};
	const edge=(x,y,u,v)=>({p1:{x:fixed(x),y:fixed(y)},p2:{x:fixed(u),y:fixed(v)}});
	const fixture=(a,c,t,h)=>({left:a,right:c,top:fixed(t),bottom:fixed(h)});
	const corpus=[
		[fixture(edge(-2,-2,14,24),edge(20,-2,31,24),0,22)],
		[fixture(edge(2.5,1.5,2.5,22.5),edge(21.5,1.5,21.5,22.5),1.5,22.5)],
		[fixture(edge(-4,-4,28,30),edge(8,-4,36,30),-2,27)],
		[fixture(edge(15,0,2,24),edge(15,0,30,24),0,24)]
	];
	for(let i=0;i<128;i++){
		const traps=[];
		for(let j=0;j<1+i%4;j++){
			const l=(rand()%6500)/256-4, r=l+(rand()%3000)/256+1;
			const u=(rand()%6500)/256-4, v=u+(rand()%3000)/256+1;
			const t=(rand()%700)/256-2,h=22+(rand()%1200)/256;
			traps.push(fixture(edge(l,-3,u,28),edge(r,-3,v,28),t,h));
		}
		corpus.push(traps);
	}
	let cases=0,pixels=0;
	for(const traps of corpus)for(const mono of [false,true]){
		const values=traps.flatMap(t=>[t.top,t.bottom,t.left.p1.x,t.left.p1.y,t.left.p2.x,t.left.p2.y,t.right.p1.x,t.right.p1.y,t.right.p2.x,t.right.p2.y].map(x=>x*256));
		const ip=module._malloc(values.length*4),op=module._malloc(b.width*b.height);
		try{
			module.HEAP32.set(values,ip>>>2);
			if(!module.ccall('vgtk_test_trapezoids','number',['number','number','number','number','number','number'],[b.width,b.height,+mono,ip,traps.length,op]))throw Error('native allocation');
			const native=module.HEAPU8.slice(op,op+b.width*b.height),ts=rasterizer.rasterizeTrapezoids(traps,b,mono);
			for(let i=0;i<native.length;i++)if(native[i]!==ts[i])throw Error(JSON.stringify({scale,mono,cases,x:i%b.width,y:Math.floor(i/b.width),native:native[i],ts:ts[i],traps}));
			cases++;pixels+=native.length;
		}finally{module._free(ip);module._free(op);}
	}
	return {cases,pixels};
}
