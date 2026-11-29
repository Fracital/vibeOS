// SPDX-License-Identifier: LGPL-2.1-or-later
// GdkPixbuf 2.44.8 gdk-pixbuf/gdk-pixbuf-io.c (Copyright (C) 1999 The Free
// Software Foundation, Miguel de Icaza, Federico Mena-Quintero): module
// selection and gdk_pixbuf_new_from_file for the loaders the wasm build has.
// The wasm GdkPixbuf is configured with -Dpng=enabled -Dgif=enabled
// -Dbuiltin_loaders=png,gif, every other loader disabled, and
// -Dgio_sniffing=false (xfce-demo build/gdk-pixbuf-wasm-devbox, the
// INCLUDE_png and INCLUDE_gif defines), so format_check over the builtin
// signatures picks the module.
//
// Skipped from gdk-pixbuf-io.c: the module registry, loaders.cache, the GIO
// content-type path, savers, resources and streams; the file read is the
// caller's (guest filesystem bytes).
import type {Pixbuf} from './pixbufPaint';
import {gdkPixbufPngImageLoad,gdkPixbufPngImageInfo} from './ioPng';
import {gdkPixbufGifImageLoad,gdkPixbufGifImageInfo} from './ioGif';

export type PixbufFormatName='png'|'gif';
// io-png.c and io-gif.c fill_info signatures, both anchored, relevance 100
const modules:{name:PixbufFormatName;prefix:number[]}[]=[
	{name:'png',prefix:[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]},
	{name:'gif',prefix:[0x47,0x49,0x46,0x38]},
];
const SNIFF_BUFFER_SIZE=4096;

// _gdk_pixbuf_get_module without GIO sniffing: format_check of each module
// in registration order (gdk_pixbuf_io_init_builtin: png, then gif)
export function gdkPixbufGetModule(bytes:Uint8Array):PixbufFormatName|undefined{
	const size=Math.min(bytes.length,SNIFF_BUFFER_SIZE);
	for(const m of modules){
		let j=0;
		while(j<m.prefix.length&&j<size&&bytes[j]===m.prefix[j])j++;
		if(j===m.prefix.length)return m.name;
	}
	return undefined;
}

// gdk_pixbuf_new_from_file over the file's bytes
export async function gdkPixbufNewFromBytes(bytes:Uint8Array,options:{maxPixels?:number}={}):Promise<Pixbuf>{
	const name=gdkPixbufGetModule(bytes);
	if(!name)throw Error("Couldn't recognize the image file format");
	return name==='png'?gdkPixbufPngImageLoad(bytes,options):gdkPixbufGifImageLoad(bytes,options);
}

// gdk_pixbuf_get_file_info: the size the loader reports to size_func
export function gdkPixbufGetFileInfo(bytes:Uint8Array):{format:PixbufFormatName;width:number;height:number}|undefined{
	const name=gdkPixbufGetModule(bytes);
	if(!name)return undefined;
	try{
		const size=name==='png'?gdkPixbufPngImageInfo(bytes):gdkPixbufGifImageInfo(bytes);
		return size?{format:name,...size}:undefined;
	}catch{return undefined;}
}
