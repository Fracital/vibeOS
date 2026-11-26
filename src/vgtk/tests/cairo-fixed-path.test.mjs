// Compare command sequences and flattened coordinates to the guest C API.
export function checkFixedPaths(module, paths, arcs, dpr) {
	const cases=[
		[[0,1,2]],[[1,2,3]],[[2,1,2,3,4,5,6]],[[0,1,2],[3],[3]],
		[[0,1,1],[1,1,1],[1,2,2],[1,3,3],[1,2,2],[1,1,1],[3]],
		[[0,1,1],[1,1,1],[2,3,1,6,2,7,8],[3],[1,9,8]],
		[[0,1,2],[1,4,5],[0,3,4],[0,9,1],[9],[1,2,6]],
		[[0,2,3],[2,2,3,5,6,5,6],[2,5,6,5,6,5,6],[3]],
		[[4,1.001,2.002,3.003,4.004],[4,4.004,2.002,-3.003,4.004]],
		[[11],[5,1.234,-2.345],[6,1.5,0.75],[0,2,3],[2,1,7,3,8,5,6],[12],[1,2,1],[3]],
		[[7,10,10,5,0,Math.PI*2],[3]],[[8,10,10,5,0,Math.PI/2],[3]],
		[[7,5,7,0,0,1]],[[0,1,2],[7,5,7,0,0,1]],
		[[5,2,1],[6,1.75,0.25],[7,10,12,8,5.6,0.3],[8,12,10,4,-2,5],[3]],
		[[0,1,1],[2,4,3,2,5,1,1],[3],[0,9,8],[1,9,8],[10],[1,2,3]],
	];
	let seed=0xc0ffee32;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const xy=()=>((rand()%8192)-2048)/127;
	for(let i=0;i<144;i++){
		const c=[[0,xy(),xy()]];
		if(i%4===0)c.unshift([5,xy(),xy()],[6,0.5+rand()%8/4,0.5+rand()%8/4]);
		for(let j=0;j<5;j++){
			if(j%2)c.push([1,xy(),xy()]);
			else c.push([2,xy(),xy(),xy(),xy(),xy(),xy()]);
		}
		if(i%3===0)c.push([7,xy(),xy(),(rand()%2048)/128,xy()/10,xy()/10]);
		if(i%2===0)c.push([3]);
		cases.push(c);
	}
	let checks=0,words=0;
	for(const [index,commands] of cases.entries())for(const tol of [0.1,0.02,0.5]){
		const device={...paths.identityMatrix(),xx:dpr,yy:dpr};
		let ctm=paths.identityMatrix();
		const path=new paths.CairoFixedPath(),stack=[];
		const p=(x,y)=>paths.backendPoint(ctm,device,x,y);
		const sink={lineTo:(x,y)=>path.lineTo(p(x,y)),curveTo:(a,b,c,d,e,f)=>path.curveTo(p(a,b),p(c,d),p(e,f))};
		for(const [op,a,b,c,d,e,f] of commands)switch(op){
			case 0:path.moveTo(p(a,b));break;
			case 1:sink.lineTo(a,b);break;
			case 2:sink.curveTo(a,b,c,d,e,f);break;
			case 3:path.closePath();break;
			case 4:path.moveTo(p(a,b));sink.lineTo(a+c,b);sink.lineTo(a+c,b+d);sink.lineTo(a,b+d);path.closePath();break;
			case 5:ctm=paths.multiplyMatrix({...paths.identityMatrix(),x0:a,y0:b},ctm);break;
			case 6:ctm=paths.multiplyMatrix({...paths.identityMatrix(),xx:a,yy:b},ctm);break;
			case 7:case 8:arcs.appendArc(sink,ctm,tol,a,b,c,d,e,op===7);break;
			case 9:path.newSubPath();break;
			case 10:path.clear();break;
			case 11:stack.push(ctm);break;
			case 12:ctm=stack.pop();break;
		}
		const input=module._malloc(commands.length*56),capacity=100000,out=module._malloc(capacity*4);
		try{
			const view=new DataView(module.HEAPU8.buffer,input,commands.length*56);
			commands.forEach((c,i)=>{for(let j=0;j<7;j++)view.setFloat64(i*56+j*8,c[j]??0,true);});
			for(const flat of [0,1]){
				const result=[];
				for(const cmd of flat?path.flatten(tol):path.commands()){
					result.push(cmd.type);
					for(const pt of cmd.type===2?cmd.points:cmd.type===3?[]:[cmd.point])result.push(pt.x,pt.y);
				}
				const n=module.ccall('vgtk_test_fixed_path','number',Array(7).fill('number'),[dpr,tol,input,commands.length,flat,out,capacity]);
				const expected=module.HEAP32.subarray(out/4,out/4+Math.max(n,0));
				if(n!==result.length||result.some((v,i)=>v!==expected[i])){
					const at=result.findIndex((v,i)=>v!==expected[i]);
					throw Error(JSON.stringify({index,dpr,tol,flat,n,actualLength:result.length,at,expected:[...expected.slice(Math.max(0,at-3),at+8)],actual:result.slice(Math.max(0,at-3),at+8),commands}));
				}
				checks++;words+=n;
			}
		}finally{module._free(input);module._free(out);}
	}
	return {checks,words};
}
