// Compare undashed generic stroke masks to the public Cairo image backend.
export function checkStrokePolygon(module,paths,arcs,stroke,scan,dpr){
	const width=48*dpr,height=36*dpr,pixels=width*height;
	const cases=[
		[[0,3,5],[1,35,22]],
		[[0,3,5],[1,35,22],[1,10,30]],
		[[0,3,5],[1,35,22],[1,10,30],[3]],
		[[0,3,5],[2,35,2,8,34,40,30]],
		[[7,24,18,12,0,2*Math.PI],[3]],
		[[0,3,5],[1,35,22],[1,3,5],[1,10,30]],
		[[0,10,10],[1,10,10],[0,8,8],[1,30,25]],
		[[5,2,3],[6,1.25,0.75],[0,3,5],[2,25,1,6,35,30,25],[1,3,5],[3]],
		[[5,45,0],[6,-1,1],[0,3,5],[1,35,22],[1,10,30],[3]],
	];
	let seed=0xa84f9d37;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const coord=n=>2+(rand()%((n-4)*256))/256;
	for(let i=0;i<23;i++){
		const c=[[0,coord(48),coord(36)]];
		for(let j=0;j<3;j++)c.push(i%3===0?[2,coord(48),coord(36),coord(48),coord(36),coord(48),coord(36)]:[1,coord(48),coord(36)]);
		if(i%2)c.push([3]);
		cases.push(c);
	}
	let checks=0,comparisons=0,edgeWords=0;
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
			case 5:ctm=paths.multiplyMatrix({...paths.identityMatrix(),x0:a,y0:b},ctm);break;
			case 6:ctm=paths.multiplyMatrix({...paths.identityMatrix(),xx:a,yy:b},ctm);break;
			case 7:arcs.appendArc(sink,ctm,tol,a,b,c,d,e);break;
		}
		const input=module._malloc(commands.length*56),out=module._malloc(pixels);
		try{
			const view=new DataView(module.HEAPU8.buffer,input,commands.length*56);
			commands.forEach((c,i)=>{for(let j=0;j<7;j++)view.setFloat64(i*56+j*8,c[j]??0,true);});
			for(const lw of [0.75,2.25,5])for(const ml of [1.25,10])for(let cap=0;cap<3;cap++)for(let join=0;join<3;join++){
				const edges=stroke.strokePolygon(path,{width:lw,cap,join,miterLimit:ml},paths.multiplyMatrix(ctm,device),tol);
				const bounds={x:0,y:0,width,height};
				const clipped=scan.clipPolygonEdges(edges,[{p1:{x:0,y:0},p2:{x:width*256,y:height*256}}]);
				if(index===5&&dpr===2&&cap===2&&join===0&&lw===2.25&&ml===10){
					const ep=module._malloc(65536);
					try{
						const n=module.ccall('vgtk_test_stroke_edges','number',Array(13).fill('number'),[width,height,dpr,cap,join,tol,lw,ml,input,commands.length,ep,16384,0]);
						const native=module.HEAP32.subarray(ep/4,ep/4+n*7);
						const actual=scan.clipPolygonEdges(edges,[]).flatMap(e=>[e.p1.x,e.p1.y,e.p2.x,e.p2.y,e.dir,e.top,e.bottom]);
						if(n<0||actual.length!==native.length||actual.some((v,i)=>v!==native[i]))throw Error('Native stroke outline mismatch');
						edgeWords+=actual.length;
					}finally{module._free(ep);}
				}
				for(let aa=0;aa<7;aa++){
					const actual=(aa===1?scan.monoScanConvert:aa===4?scan.tor22ScanConvert:scan.torScanConvert)(clipped,bounds,0);
					if(!module.ccall('vgtk_test_stroke','number',Array(12).fill('number'),[width,height,dpr,cap,join,aa,tol,lw,ml,input,commands.length,out]))throw Error('Cairo stroke error');
					const expected=module.HEAPU8.subarray(out,out+pixels);
					for(let p=0;p<pixels;p++)if(actual[p]!==expected[p])throw Error(JSON.stringify({index,dpr,cap,join,aa,lw,ml,x:p%width,y:Math.floor(p/width),expected:expected[p],actual:actual[p],commands}));
					checks++;comparisons+=pixels;
				}
			}
		}finally{module._free(input);module._free(out);}
	}
	return {checks,comparisons,edgeWords};
}
