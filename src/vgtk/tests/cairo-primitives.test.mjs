// Test actual guest Cairo/pixman, not an emulation of the reference.
export function checkCairoPrimitives(module, combine, fixed, color, inlines) {
	const call=(name,args)=>module.ccall('vgtk_test_'+name,'number',args.map(()=> 'number'),args);
	let seed=0x817c25da,checks=0;
	const rand=()=>{
		seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
		return seed>>>0;
	};
	const pixel=()=>{
		const a=rand()&255;
		return ((a<<24)|((rand()%(a+1))<<16)|((rand()%(a+1))<<8)|(rand()%(a+1)))>>>0;
	};
	const assert=(actual,expected,context)=>{
		if(actual!==expected)throw Error(context+': '+actual.toString(16)+' != '+expected.toString(16));
		checks++;
	};
	const count=4096;
	const source=Uint32Array.from({length:count},pixel);
	const dest=Uint32Array.from({length:count},pixel);
	const mask=Uint32Array.from({length:count},rand);
	// Explicit transparent/opaque and half coverage cases, then random data.
	source.set([0,0xffffffff,0x80800000,0x01010101,0xff000000]);
	dest.set([0xffffffff,0,0x80ffffff&0x80808080,0x01010101,0xff00ff00]);
	mask.set([0,0xffffffff,0x80808080,0x01010101,0xff00ff00]);
	const p=module._malloc(count*12);
	if(!p)throw Error('Oracle allocation failed');
	try{
		const srcPtr=p+count*4,maskPtr=p+count*8;
		module.HEAP32.set(source,srcPtr/4);
		module.HEAP32.set(mask,maskPtr/4);
		for(const op of Object.values(combine.PixmanOperator)){
			for(const mode of [0,1]){
				module.HEAP32.set(dest,p/4);
				assert(call('combine32',[op,mode,p,srcPtr,maskPtr,count]),1,'pixman image creation');
				const expected=module.HEAP32.subarray(p/4,p/4+count);
				for(let i=0;i<count;i++)
					assert(combine.combine32(op,dest[i],source[i],mode?mask[i]>>>24:255),expected[i]>>>0,'op '+op+' mode '+mode+' pixel '+i);
			}
		}
		module.HEAP32.set(dest,p/4);
		assert(call('combine32',[3,2,p,srcPtr,maskPtr,count]),1,'component alpha oracle');
		const expected=module.HEAP32.subarray(p/4,p/4+count);
		for(let i=0;i<count;i++)
			assert(combine.combineOverComponentAlpha(dest[i],source[i],mask[i]),expected[i]>>>0,'component alpha '+i);
	}finally{module._free(p);}
	for(let i=-1024;i<=1024;i++){
		const x=i/512;
		assert(fixed.cairoFixedFromDouble(x),call('fixed',[x]),'fixed tie '+x);
	}
	for(let i=0;i<1024;i++){
		const x=(rand()|0)/0x100000;
		assert(fixed.cairoFixedFromDouble(x),call('fixed',[x]),'fixed random '+x);
		const rgba=Array.from({length:4},()=>rand()/0xffffffff);
		assert(color.cairoSolidArgb32(...rgba),call('solid',rgba)>>>0,'solid '+i);
	}
	// One fixed four-pixel source across every 7-bit phase, including
	// fractions below the quantization boundary; compare native transform.
	const samples=[0x80800000,0xff00ff00,0x40004040,0x20000020];
	for(let x=0;x<128;x++)for(let y=0;y<128;y++){
		const dx=(x<<9)+(rand()&511),dy=(y<<9)+(rand()&511);
		const actual=inlines.bilinearInterpolation(...samples,
			inlines.pixmanFixedToBilinearWeight(dx),inlines.pixmanFixedToBilinearWeight(dy));
		assert(actual,call('bilinear',[...samples,dx,dy])>>>0,'bilinear '+x+','+y);
	}
	return checks;
}
