export function checkImagePattern(module,pattern,composite,dpr){
	const width=27*dpr,height=23*dpr,n=width*height,sw=15,sh=13;
	let seed=0xf210a0ac;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const image={width:sw,height:sh,pixels:Uint32Array.from({length:sw*sh},()=>{const a=rand()&255;return ((a<<24)|((rand()%(a+1))<<16)|((rand()%(a+1))<<8)|(rand()%(a+1)))>>>0;})};
	const matrices=[
		[1,0,0,1,0,0],[1,0,0,1,-2,-3],[1,0,0,1,-2.25,-3.5],
		[.5,0,0,.5,-2.125,-1.75],[2,0,0,2,-4,-3],[2,0,0,2,-4.25,-3.5],
		[.75,0,0,.8,-2.25,-3.125],[1.25,0,0,1.4,-2.25,-3.125],
		[1.6,0,0,1.9,-2.3,-3.23],[3.2,0,0,2.3,-4.3,-3.23],
		[-1,0,0,1,sw+2,-3.125],[1,0,0,-1,-2.3,sh+2],
		[.333,0,0,.777,-3.142,-2.431],[.9,.15,-.15,.9,-2.34,-1.48],
		[0,1,-1,0,sw,0],[.6,1.2,-1.4,.7,sw+1,-2.71],
	];
	const sourcePtr=module._malloc(sw*sh*4),matrixPtr=module._malloc(48),out=module._malloc(n*4);
	let checks=0,pixels=0;
	try{
		module.HEAP32.set(image.pixels,sourcePtr/4);
		for(const [xx,yx,xy,yy,x0,y0] of matrices){
			const m={xx:xx/dpr,yx:yx/dpr,xy:xy/dpr,yy:yy/dpr,x0,y0};
			const view=new DataView(module.HEAPU8.buffer,matrixPtr,48);
			[m.xx,m.yx,m.xy,m.yy,m.x0,m.y0].forEach((v,i)=>view.setFloat64(i*8,v,true));
			for(const op of [1,2,19,22,25,28]){
				const bounds={x:0,y:0,width,height},source=pattern.imagePattern(image,m,bounds,op);
				const bg=composite.solidSource([.18,.36,.57,.47]).word(0);
				const actual=new Uint32Array(n).fill(op===1?0:bg);
				composite.compositeImage(actual,source,op,undefined,op===1);
				if(!module.ccall('vgtk_test_image_pattern','number',Array(9).fill('number'),[width,height,dpr,sw,sh,sourcePtr,matrixPtr,op,out]))throw Error('Cairo image pattern oracle failed');
				const expected=module.HEAP32.subarray(out/4,out/4+n);
				for(let i=0;i<n;i++)if(actual[i]!==expected[i]>>>0)throw Error(JSON.stringify({dpr,m,op,x:i%width,y:Math.floor(i/width),filter:pattern.analyzeGoodFilter(m),actual:actual[i].toString(16),expected:(expected[i]>>>0).toString(16)}));
				checks++;pixels+=n;
			}
		}
	}finally{module._free(sourcePtr);module._free(matrixPtr);module._free(out);}
	return {checks,pixels};
}
