// Public Cairo fill oracle for the TOR polygon scan converter.
export function checkCairoTor(module, tor, polygon, dpr, modes=[0,2,3,5,6]) {
	const width=48*dpr,height=36*dpr,pixelCount=width*height;
	const fixtures=[
		[[[1.25,2.5],[44.75,4.25],[19.375,33.625]]],
		[[[3.5,3.75],[41.125,1.25],[46,29.5],[20.25,20.875],[2.5,34]]],
		[[[4,3],[44,30],[5,30],[40,3]]],
		[[[2.5,2.75],[45.75,4.25],[40.25,33],[1.5,29]],
		 [[8.25,9.5],[11.5,25.25],[33.125,25.5],[36.5,10.5]]],
		[[[2.5,2.75],[45.75,4.25],[40.25,33],[1.5,29]],
		 [[8.25,9.5],[36.5,10.5],[33.125,25.5],[11.5,25.25]]],
		[[[-8.5,1.25],[37.75,-4.5],[57.625,29.125],[-4.75,39.5]]],
		[[[1,1],[43,1],[38,33],[29,4],[12,34],[11,5]]],
		[[[3.5,4],[42.5,3.5],[32.75,31.5]],[[3.5,4],[30.5,34],[42.5,3.5]]],
	];
	let seed=0x981fb013;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	for(let i=0;i<120;i++){
		const contour=[];
		for(let j=0;j<3+rand()%9;j++)contour.push([(rand()%(48*256))/256,(rand()%(36*256))/256]);
		fixtures.push([contour]);
	}
	let checks=0,comparisons=0;
	const mismatch=(index,rule,aa,p,expected,actual,contours)=>{
		throw Error(JSON.stringify({fixture:index,rule,aa,dpr,x:p%width,y:Math.floor(p/width),expected,actual,contours}));
	};
	for(const [index,contours] of fixtures.entries()){
		const points=[],edges=[];
		for(const contour of contours){
			const fixed=contour.map(([x,y])=>({x:Math.round(x*256*dpr),y:Math.round(y*256*dpr)}));
			for(let i=0;i<fixed.length;i++){
				points.push(i?1:0,fixed[i].x,fixed[i].y);
				edges.push({p1:fixed[i],p2:fixed[(i+1)%fixed.length]});
			}
			points.push(2,0,0);
		}
		const ptr=module._malloc(points.length*4),out=module._malloc(pixelCount);
		if(!ptr||!out)throw Error('oracle allocation failed');
		try{
			module.HEAP32.set(points,ptr/4);
			for(const rule of [0,1]){
				const clipped=polygon.clipPolygonEdges(edges,[{p1:{x:0,y:0},p2:{x:width*256,y:height*256}}]);
				for(const aa of modes){
					const actual=tor.torScanConvert(clipped,{x:0,y:0,width,height},rule,aa);
					if(!module.ccall('vgtk_test_polygon','number',Array(7).fill('number'),[width,height,rule,aa,ptr,points.length/3,out]))
						throw Error('native polygon fill failed');
					const expected=module.HEAPU8.subarray(out,out+pixelCount);
					for(let p=0;p<pixelCount;p++)if(actual[p]!==expected[p])mismatch(index,rule,aa,p,expected[p],actual[p],contours);
					comparisons+=pixelCount;checks++;
				}
			}
		}finally{module._free(ptr);module._free(out);}
	}
	return {checks,comparisons};
}
