export function checkImageComposite(module,paths,fill,composite,dpr){
	const width=16*dpr,height=14*dpr,n=width*height;
	const colors=[
		[[.91,.89,.87,1],[.25,.67,.13,.3]],
		[[.18,.36,.57,.47],[.9,.25,.43,.8]],
		[[0,0,0,0],[.12,.65,.93,.7]],
		[[.18,.36,.57,.47],[.31,.47,.53,1]],
		[[.45,.81,.73,.67],[.11,.81,.92,0]],
		[[.11,.81,.92,1],[.43,.71,.21,.997]],
	];
	const out=module._malloc(n*4),input=module._malloc(64);
	let checks=0,pixels=0;
	try{
		for(const [bg,fg] of colors){
			const data=new DataView(module.HEAPU8.buffer,input,64);
			[...bg,...fg].forEach((v,i)=>data.setFloat64(i*8,v,true));
			for(const shape of [0,1,2,3])for(const aa of shape===0?[0]:[0,1,4])for(const opacity of shape===0?[1,.5,.13,0]:[1]){
				const path=new paths.CairoFixedPath(),p=(x,y)=>({x:Math.round(x*dpr*256),y:Math.round(y*dpr*256)});
				if(shape===1||shape===3){
					const [x,y,w,h]=shape===1?[1.25,2.375,11.5,8.125]:[1,2,11,8];
					path.moveTo(p(x,y));path.lineTo(p(x+w,y));path.lineTo(p(x+w,y+h));path.lineTo(p(x,y+h));path.closePath();
				}else if(shape===2){path.moveTo(p(1.125,1.375));path.lineTo(p(14.25,4.5));path.lineTo(p(5.125,12.625));path.closePath();}
				const maskless=shape===2?new Uint8Array(n):undefined;
				const coverage=shape?fill.fillCoverage(path,{x:0,y:0,width,height},0,aa,0.1,maskless):undefined;
				for(let op=0;op<=28;op++){
					const dest=new Uint32Array(n).fill(composite.solidSource(bg).word(0));
					const {source,alpha}=composite.solidWithPaintAlpha(composite.solidSource(fg),op,opacity);
					composite.compositeImage(dest,source,op,coverage,bg[3]===0,alpha,width,aa===1||shape===3,maskless);
					if(!module.ccall('vgtk_test_image_composite','number',Array(9).fill('number'),[width,height,dpr,op,shape,aa,opacity,input,out]))throw Error('Cairo composite oracle failed');
					const expected=module.HEAP32.subarray(out/4,out/4+n);
					for(let i=0;i<n;i++)if(dest[i]!==expected[i]>>>0)throw Error(JSON.stringify({dpr,bg,fg,op,shape,aa,opacity,x:i%width,y:Math.floor(i/width),mask:coverage?.[i],actual:dest[i].toString(16),expected:(expected[i]>>>0).toString(16)}));
					checks++;pixels+=n;
				}
			}
		}
	}finally{module._free(input);module._free(out);}
	return {checks,pixels};
}
