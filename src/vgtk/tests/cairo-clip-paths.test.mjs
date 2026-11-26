// Exercise the two surface adapters using the actual guest Cairo bridge.
export function checkCairoClipPaths(module,CairoRasterizer,TsCairoRasterizer,scale){
	const native=new CairoRasterizer(module),ts=new TsCairoRasterizer(module);
	let cases=0,pixels=0;
	try{
		const triangle=c=>{c.moveTo(2.25,3.125);c.lineTo(39.5,12.5);c.lineTo(10,29.25);c.closePath();c.clip();};
		const circle=c=>{c.arc(21,16,13.25,0,Math.PI*2);c.closePath();c.clip();};
		const clips=[
			{draw:triangle},
			{draw:circle},
			{draw:c=>{triangle(c);circle(c);}},
			{draw:c=>{circle(c);c.rectangle(3.25,4.125,12.25,11.5);c.rectangle(22.5,9.25,16,15);c.clip();}},
			{draw:c=>{c.arc(21,16,13.25,0,Math.PI*2);c.closePath();c.moveTo(17,16);c.arc(21,16,4,Math.PI,3*Math.PI);c.closePath();c.setFillRule(1);c.clip();c.setFillRule(0);}}
		];
		const shapes=[
			c=>c.paint(),
			c=>{c.rectangle(1,3,38,24);c.fill();},
			c=>{c.rectangle(2.5,4.75,33.375,22.25);c.fill();},
			c=>{c.moveTo(1,1);c.lineTo(41,17);c.lineTo(2,28);c.closePath();c.fill();},
			c=>{c.setLineWidth(3.25);c.rectangle(2,4,34,21);c.stroke();},
			c=>{c.setLineWidth(3.25);c.moveTo(3,3);c.lineTo(35,25);c.stroke();},
		];
		for(let clip=0;clip<clips.length;clip++)for(let shape=0;shape<shapes.length;shape++)
		for(const aa of [0,1,4])for(const op of [0,1,2,3,4,8,10,12,13,14,19,22,25,28]){
			// The traps-compositor path for unbounded complex clips is a separate gate.
			if([3,4,8,10].includes(op))continue;
			const a=native.createSurface(42,32,scale),b=ts.createSurface(42,32,scale);
			try{
				for(const c of [a,b]){
					c.setSourceRgba(.22,.67,.31,.65);c.paint();
					c.save();c.setAntialias(aa);clips[clip].draw(c);
					c.setOperator(op);c.setSourceRgba(.81,.31,.55,.7);
					shapes[shape](c);c.restore();
				}
				const x=a.readPixels(),y=b.readPixels();
				for(let i=0;i<x.length;i++)if(x[i]!==y[i])throw Error(JSON.stringify({scale,clip,shape,aa,op,x:Math.floor(i/4)%a.pixelWidth,y:Math.floor(i/4/a.pixelWidth),channel:i%4,native:x[i],ts:y[i]}));
				cases++;pixels+=x.length/4;
			}finally{a.dispose();b.dispose();}
		}
	}finally{native.dispose();ts.dispose();}
	return {cases,pixels};
}
