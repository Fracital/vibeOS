// Vertical metrics of the actual guest SFNT face. This is the font-size
// scaling step of PangoFc; it does not implement FreeType glyph hinting.
export interface SfntVerticalMetrics { unitsPerEm: number; ascender: number; descender: number; lineGap: number }
export function readSfntVerticalMetrics(bytes: Uint8Array, faceIndex=0): SfntVerticalMetrics {
	const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
	const tag=(at:number)=>String.fromCharCode(...bytes.subarray(at,at+4));
	let offset=0;
	if(tag(0)==='ttcf'){
		if(faceIndex<0||faceIndex>=view.getUint32(8))throw Error('Invalid font face index');
		offset=view.getUint32(12+faceIndex*4);
	}else if(faceIndex!==0)throw Error('Invalid font face index');
	const count=view.getUint16(offset+4);
	const tables=new Map<string,{offset:number,length:number}>();
	for(let i=0;i<count;i++){
		const at=offset+12+i*16,start=view.getUint32(at+8),length=view.getUint32(at+12);
		if(start+length>bytes.length)throw Error('Invalid SFNT table bounds');
		tables.set(tag(at),{offset:start,length});
	}
	const head=tables.get('head'),hhea=tables.get('hhea');
	if(!head||head.length<20||!hhea||hhea.length<10)throw Error('Missing SFNT vertical metrics');
	const unitsPerEm=view.getUint16(head.offset+18),ascender=view.getInt16(hhea.offset+4),
		descender=view.getInt16(hhea.offset+6),lineGap=view.getInt16(hhea.offset+8);
	if(!unitsPerEm||ascender<0||descender>0)throw Error('Invalid SFNT vertical metrics');
	return {unitsPerEm,ascender,descender,lineGap};
}
export function pangoPixelMetrics(metrics:SfntVerticalMetrics,size:number,dpi=96,absolute=false){
	if(!Number.isFinite(size)||size<=0||!Number.isFinite(dpi)||dpi<=0)throw Error('Invalid font size or DPI');
	const px=absolute?size:size*dpi/72,scale=px/metrics.unitsPerEm;
	const ascent=Math.ceil(metrics.ascender*scale),descent=Math.ceil(-metrics.descender*scale);
	return {ascent,descent,height:ascent+descent,px};
}

// PangoFontMetrics values use PANGO_SCALE=1024. GTK cellrenderertext's
// ellipsized minimum is the shorter of logical text width and three
// rounded approximate characters, with xpad added by its renderer.
export interface PangoFontWidthMetrics {
	approximateCharWidth:number;
	approximateDigitWidth:number;
}
export function pangoEllipsizedMinimum(textWidth:number,metrics:PangoFontWidthMetrics,widthChars=-1):number {
	return Math.min(Math.ceil(textWidth),Math.floor((metrics.approximateCharWidth+512)/1024)*Math.max(widthChars,3));
}
export function pangoEntryCharPixels(metrics:PangoFontWidthMetrics):number {
	return Math.ceil(Math.max(metrics.approximateCharWidth,metrics.approximateDigitWidth)/1024);
}
