// Public path fill comparison exercises the rectilinear dispatch and curves.
export function checkFillCoverage(module, paths, arcs, fill, dpr){
	const width=48*dpr,height=36*dpr,pixels=width*height;
	const cases=[
		[[4,1.125,2.25,30.5,20.375]],[[4,0.125,0.375,0.25,0.25]],
		[[4,-5.1,-3.3,20.21,19.02]],[[4,30,30,30,-12]],
		[[4,2.25,3.375,17.75,14.125],[4,5.5,5.625,21.25,16.875]],
		[[4,2.25,3.375,27.75,24.125],[4,21.5,17.625,-15.25,-9.875]],
		[[4,2.25,3.375,27.75,24.125],[4,21.5,8.625,-15.25,9.875]],
		[[0,1.5,2.25],[1,20.75,2.25],[1,20.75,12.125],[1,32.5,12.125],[1,32.5,29.5],[1,1.5,29.5],[3]],
		[[0,1.5,2.25],[2,42.7,-3.125,36,38.3,5.5,30.1],[3]],
		[[7,24,18,14,0,2*Math.PI],[3]],
		[[7,0,0,25,0,2*Math.PI],[3]],
		[[5,1.5,2.75],[6,0.75,1.25],[7,24,12,10,0,5.1],[3]]
	];
	let seed=0x5b91a1d0;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const coord=n=>((rand()%(n*256))-512)/256;
	for(let i=0;i<116;i++){
		const c=[];
		if(i%4===0)c.push([5,coord(5),coord(5)],[6,0.5+rand()%4/4,0.5+rand()%4/4]);
		if(i<80){
			for(let j=0;j<1+i%7;j++)c.push([4,coord(48),coord(36),coord(35)*(j%2?-1:1),coord(30)]);
		}else{
			c.push([0,coord(48),coord(36)]);
			for(let j=0;j<3;j++)c.push([2,coord(48),coord(36),coord(48),coord(36),coord(48),coord(36)]);
			if(i%2===0)c.push([3]);
		}
		cases.push(c);
	}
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
		const input=module._malloc(commands.length*56),out=module._malloc(pixels);
		try{
			const view=new DataView(module.HEAPU8.buffer,input,commands.length*56);
			commands.forEach((c,i)=>{for(let j=0;j<7;j++)view.setFloat64(i*56+j*8,c[j]??0,true);});
			for(const rule of [0,1])for(let aa=0;aa<7;aa++){
				const actual=fill.fillCoverage(path,{x:0,y:0,width,height},rule,aa,tol);
				if(!module.ccall('vgtk_test_fill','number',Array(9).fill('number'),[width,height,dpr,rule,aa,tol,input,commands.length,out]))throw Error('Cairo fill error');
				const expected=module.HEAPU8.subarray(out,out+pixels);
				for(let p=0;p<pixels;p++)if(actual[p]!==expected[p])throw Error(JSON.stringify({index,dpr,rule,aa,x:p%width,y:Math.floor(p/width),expected:expected[p],actual:actual[p],commands}));
				checks++;comparisons+=pixels;
			}
		}finally{module._free(input);module._free(out);}
	}
	return {checks,comparisons};
}
