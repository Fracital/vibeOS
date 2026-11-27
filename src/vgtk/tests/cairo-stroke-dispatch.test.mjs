// Public Cairo stroke oracle covering rectilinear fast path and generic dashes.
export function checkStrokeDispatch(module,paths,arcs,stroke,dash,dpr){
	const width=48*dpr,height=36*dpr,pixels=width*height;
	const cases=[
		[[4,3.125,4.25,33.75,26.25]],
		[[4,3.125,4.25,1.5,1.25]],
		[[4,30.25,28.375,-25.5,-20.75]],
		[[0,2.5,5.25],[1,36.25,5.25],[1,36.25,25.5],[1,11.125,25.5]],
		[[0,2.5,5.25],[1,36.25,5.25],[1,2.5,5.25],[1,2.5,25.5]],
		[[0,2.5,5.25],[1,36.25,5.25],[0,2.5,15.125],[1,2.5,28.5]],
		[[0,3,5],[1,35,22],[1,10,30],[3]],
		[[0,3,5],[2,35,2,8,34,40,30]],
		[[7,24,18,12,0,2*Math.PI],[3]],
		[[5,2,3],[6,1.25,0.75],[0,3,5],[2,25,1,6,35,30,25],[1,3,5],[3]],
		[[5,45,0],[6,-1,1],[0,3,5],[1,35,22],[1,10,30],[3]],
		[[0,0,5],[1,47,5],[1,47,31],[3]],
		[[0,5,5],[1,5,5],[0,9,6],[1,35,30]],
		[[4,7,8,21,19],[4,20,10,21,18]],
		[[0,6,8],[1,6,30]],
		[[0,6,8],[1,6,30],[1,6,8]]
	];
	let checks=0,comparisons=0;
	for(const [index,commands] of cases.entries()){
		const tol=0.1,device={...paths.identityMatrix(),xx:dpr,yy:dpr};
		let ctm=paths.identityMatrix();
		const path=new paths.CairoFixedPath(),p=(x,y)=>paths.backendPoint(ctm,device,x,y);
		const sink={lineTo:(x,y)=>path.lineTo(p(x,y)),curveTo:(a,b,c,d,e,f)=>path.curveTo(p(a,b),p(c,d),p(e,f))};
		for(const [op,a,b,c,d,e,f] of commands)switch(op){
			case 0:path.moveTo(p(a,b));break;
			case 1:sink.lineTo(a,b);break;
			case 2:sink.curveTo(a,b,c,d,e,f);break;
			case 3:path.closePath();break;
			case 4:path.moveTo(p(a,b));sink.lineTo(a+c,b);sink.lineTo(a+c,b+d);sink.lineTo(a,b+d);path.closePath();break;
			case 5:ctm=paths.multiplyMatrix({...paths.identityMatrix(),x0:a,y0:b},ctm);break;
			case 6:ctm=paths.multiplyMatrix({...paths.identityMatrix(),xx:a,yy:b},ctm);break;
			case 7:arcs.appendArc(sink,ctm,tol,a,b,c,d,e);break;
		}
		const input=module._malloc(commands.length*56),out=module._malloc(pixels),dp=module._malloc(64);
		try{
			const view=new DataView(module.HEAPU8.buffer,input,commands.length*56);
			commands.forEach((c,i)=>{for(let j=0;j<7;j++)view.setFloat64(i*56+j*8,c[j]??0,true);});
			for(const [pattern,offset] of [[[],0],[[1.5],0.25],[[3,1,0,2],-1.25],[[0,3],0],[[4,2],1.5]]){
				new Float64Array(module.HEAPU8.buffer,dp,pattern.length).set(pattern);
				const normalized=dash.normalizeDash(pattern,offset);
				for(const lw of [0.75,2.25,5])for(let cap=0;cap<3;cap++)for(let join=0;join<3;join++){
					for(let aa=0;aa<7;aa++){
						const actual=stroke.strokeCoverage(path,{width:lw,cap,join,miterLimit:10},paths.multiplyMatrix(ctm,device),normalized,{x:0,y:0,width,height},aa,tol);
						if(!module.ccall('vgtk_test_stroke_dispatch','number',Array(15).fill('number'),[width,height,dpr,cap,join,aa,tol,lw,10,input,commands.length,dp,pattern.length,offset,out]))throw Error('Cairo stroke error');
						const expected=module.HEAPU8.subarray(out,out+pixels);
						for(let p=0;p<pixels;p++)if(actual[p]!==expected[p])throw Error(JSON.stringify({index,dpr,pattern,offset,cap,join,aa,lw,x:p%width,y:Math.floor(p/width),expected:expected[p],actual:actual[p],commands}));
						checks++;comparisons+=pixels;
					}
				}
			}
		}finally{module._free(input);module._free(out);module._free(dp);}
	}
	return {checks,comparisons};
}
