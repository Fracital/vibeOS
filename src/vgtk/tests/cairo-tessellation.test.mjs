export function checkTessellation(module,api,scale){
	const b={x:0,y:0,width:36*scale,height:32*scale};
	let seed=0xdac5;
	const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
	const fixed=n=>Math.round(n*256*scale);
	const fixtures=[
		[[[2.25,3.125],[30.5,12.5],[10,29.25]]],
		[[[3,3],[28,3],[28,26],[3,26]],[[10,9],[19,9],[19,21],[10,21]]],
		[[[4,5],[29,28],[4,28],[29,5]]],
		[[[-4,-1],[24,4],[32,31],[4,27]],[[9,5],[20,12],[8,25]]]
	];
	for(let i=0;i<128;i++){
		const p=[];
		for(let j=0;j<3+i%6;j++)p.push([(rand()%9000)/256-2,(rand()%8000)/256-1]);
		fixtures.push([p]);
	}
	let cases=0,pixels=0;
	for(const fixture of fixtures){
		const raw=fixture.flatMap(p=>p.map((v,i)=>({p1:{x:fixed(v[0]),y:fixed(v[1])},p2:{x:fixed(p[(i+1)%p.length][0]),y:fixed(p[(i+1)%p.length][1])}})));
		const edges=api.clipPolygonEdges(raw,[]);
		const values=edges.flatMap(e=>[e.p1.x,e.p1.y,e.p2.x,e.p2.y,e.dir,e.top,e.bottom]);
		const ip=module._malloc(values.length*4),op=module._malloc(b.width*b.height);
		try{
			module.HEAP32.set(values,ip>>>2);
			for(const rule of [0,1])for(const mono of [false,true]){
				if(!module.ccall('vgtk_test_tessellate','number',['number','number','number','number','number','number','number'],[b.width,b.height,rule,+mono,ip,edges.length,op]))throw Error('native tessellation failed');
				const first=api.tessellateTrapezoids(edges,rule);
				const traps=api.tessellateTrapezoids(first.flatMap(t=>[t.left,t.right]),0);
				const native=module.HEAPU8.slice(op,op+b.width*b.height),ts=api.rasterizeTrapezoids(traps,b,mono);
				for(let i=0;i<native.length;i++)if(native[i]!==ts[i])throw Error(JSON.stringify({scale,rule,mono,cases,x:i%b.width,y:Math.floor(i/b.width),native:native[i],ts:ts[i],fixture}));
				cases++;pixels+=native.length;
			}
		}finally{module._free(ip);module._free(op);}
	}
	return {cases,pixels};
}
