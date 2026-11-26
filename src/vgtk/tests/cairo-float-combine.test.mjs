// Exercise the eight floating-point operators exposed by Cairo.
export function checkFloatCombine(module,combine){
	const count=16384,ptr=module._malloc(count*12);
	let seed=0x43b8e12f,checks=0;
	const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
	const pixel=()=>{const a=rand()&255;return ((a<<24)|((rand()%(a+1))<<16)|((rand()%(a+1))<<8)|(rand()%(a+1)))>>>0;};
	const src=Uint32Array.from({length:count},pixel),dest=Uint32Array.from({length:count},pixel),mask=Uint32Array.from({length:count},rand);
	src.set([0,0xffffffff,0x80800000,0x01010101,0xff000000]);
	dest.set([0xffffffff,0,0x80808080,0x01010101,0xff00ff00]);
	mask.set([0,0xffffffff,0x80808080,0x01010101,0xff00ff00]);
	try{
		const sp=ptr+count*4,mp=ptr+count*8;
		module.HEAP32.set(src,sp/4);module.HEAP32.set(mask,mp/4);
		for(const op of [13,0x35,0x36,0x38,0x3b,0x3c,0x3d,0x3e])for(const mode of [0,1]){
			module.HEAP32.set(dest,ptr/4);
			if(!module.ccall('vgtk_test_combine32','number',Array(6).fill('number'),[op,mode,ptr,sp,mp,count]))throw Error('Pixman oracle failed');
			const expected=module.HEAP32.subarray(ptr/4,ptr/4+count);
			for(let i=0;i<count;i++){
				const actual=combine.combineFloat32(op,dest[i],src[i],mode?mask[i]>>>24:255);
				if(actual!==(expected[i]>>>0))throw Error(JSON.stringify({op,mode,i,src:src[i],dest:dest[i],mask:mask[i],actual,expected:expected[i]>>>0}));
				checks++;
			}
		}
	}finally{module._free(ptr);}
	return {checks};
}
