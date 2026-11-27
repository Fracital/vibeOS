// Run against a guest module linked with cairo-path-oracle.c. The caller
// supplies the compiled TS class and actual module, in Node or a browser.
export function checkCairoPath(module, CairoRasterizer, scale) {
	const checks=[];
	const assert=(condition,name)=>{
		if(!condition)throw Error(name);
		checks.push(name);
	};
	const equal=(a,b,name)=>{
		assert(a.length===b.length&&a.every((v,i)=>v===b[i]),name);
	};
	const throws=(fn,pattern,name)=>{
		let error;
		try{fn();}catch(e){error=e;}
		assert(error&&pattern.test(String(error)),name);
	};
	const raster=new CairoRasterizer(module);
	try{
		const dest=raster.createSurface(83,47,scale);
		assert(dest.pixelWidth===83*scale&&dest.pixelHeight===47*scale,'physical dimensions');
		assert(dest.readPixels().every(v=>v===0),'fresh transparent surface');
		dest.setSourceRgb(.91,.89,.87);
		dest.paint();
		dest.rectangle(.25,.5,82.5,46);
		dest.setSourceRgba(.25,.67,.13,.3);
		dest.fillPreserve();
		dest.setSourceRgb(.12,.17,.21);
		dest.setLineWidth(.75);
		dest.stroke();
		dest.save();
		dest.setLineWidth(1);
		dest.setDash([1.5],.25);
		dest.setSourceRgba(0,0,0,.3);
		dest.moveTo(1.5,12.5);
		dest.lineTo(81.5,12.5);
		dest.stroke();
		dest.restore();

		const src=raster.createSurface(39,28);
		src.setLineCap(1);
		src.setLineJoin(1);
		src.setAntialias(0);
		src.setLineWidth(.85);
		src.moveTo(2,25);
		src.translate(3.5,-.25);
		src.lineTo(8.25,4);
		src.curveTo(10,1,16.5,20,21,7);
		src.lineTo(30,25);
		src.setSourceRgba(.9,.25,.43,.3);
		src.fillPreserve();
		src.setSourceRgba(.9,.25,.43,.8);
		src.stroke();
		src.newPath();
		src.arc(16,14,5.5,0,6.283185307179586);
		src.closePath();
		src.setSourceRgba(.12,.65,.93,.7);
		src.strokePreserve();
		src.fill();
		assert(src.readPixels().some((v,i)=>i%4===3&&v>0&&v<255),'premultiplied transparent source');

		dest.save();
		dest.rectangle(4,2,70,40);
		dest.clip();
		dest.setSourceSurface(src,17.25,8.5);
		src.dispose();
		dest.paint();
		dest.restore();
		throws(()=>src.readPixels(),/Disposed/,'source handle released, pattern retains native reference');
		const actual=dest.readPixels();
		const p=module._malloc(actual.length);
		assert(p>0,'direct oracle allocation');
		try{
			assert(module.ccall('vgtk_test_cairo_path','number',['number','number'],[scale,p])===1,'direct Cairo oracle success');
			const expected=module.HEAPU8.slice(p,p+actual.length);
			equal(actual,expected,'exact premultiplied BGRA against direct Cairo');
			const rgba=dest.readRgba();
			for(let i=0;i<expected.length;i+=4){
				const b=expected[i];expected[i]=expected[i+2];expected[i+2]=b;
			}
			equal(rgba,expected,'exact opaque straight RGBA against direct Cairo');
			const copy=dest.readPixels();copy.fill(0);
			equal(dest.readPixels(),actual,'read returns independent bytes');
			if(typeof ImageData!=='undefined'){
				const canvas=document.createElement('canvas');
				canvas.width=dest.pixelWidth;canvas.height=dest.pixelHeight;
				const context=canvas.getContext('2d');
				context.putImageData(new ImageData(rgba,canvas.width,canvas.height),0,0);
				equal(context.getImageData(0,0,canvas.width,canvas.height).data,expected,'exact canvas presentation');
			}
		}finally{module._free(p);}
		throws(()=>raster.createSurface(0,10),/dimensions/,'zero dimension rejected');
		throws(()=>raster.createSurface(1e9,1e9),/dimensions/,'oversize rejected');
		throws(()=>raster.createSurface(1,1,NaN),/coordinate/,'invalid scale rejected');
		throws(()=>dest.setDash([0,0]),/dash/,'all zero dash rejected');
		throws(()=>dest.setDash([-1]),/dash/,'negative dash rejected');
		throws(()=>dest.setSourceRgba(1,0,0,NaN),/color/,'invalid alpha rejected');
		throws(()=>dest.lineTo(NaN,0),/coordinate/,'invalid path rejected');
		throws(()=>dest.setLineCap(99),/enum/,'invalid enum rejected');
		dest.setDash([]);
		const alpha=raster.createSurface(1,1);
		alpha.setSourceRgba(1,0,0,.5);alpha.paint();
		equal(alpha.readPixels(),new Uint8Array([0,0,128,128]),'native premultiplied color');
		equal(alpha.readRgba(),new Uint8ClampedArray([255,0,0,128]),'straight alpha conversion');
		alpha.setOperator(0);alpha.paint();
		equal(alpha.readPixels(),new Uint8Array(4),'clear operator');
		alpha.setOperator(2);alpha.setSourceRgb(0,1,0);alpha.paintWithAlpha(.5);
		equal(alpha.readPixels(),new Uint8Array([0,128,0,128]),'paint with alpha');
		raster.dispose();
		throws(()=>alpha.paint(),/Disposed/,'rasterizer disposes surfaces');
		throws(()=>raster.createSurface(1,1),/Disposed/,'disposed rasterizer rejects allocation');
		raster.dispose();
		return {checks,pixels:actual.length/4};
	}finally{raster.dispose();}
}
