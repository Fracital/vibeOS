// xfce4-screenshooter 1.11.1, lib/screenshooter-format.c (GPL-2.0-or-later).
export interface ImageFormat {
	type: string;
	name: string;
	extensions: string[];
	options: Record<string, string>;
	supported: boolean;
}
const IMAGE_FORMATS: ImageFormat[] = [
	{type:'png', name:'PNG File', extensions:['png'], options:{}, supported:true},
	{type:'jpeg', name:'JPEG File', extensions:['jpg','jpeg'], options:{}, supported:true},
	{type:'bmp', name:'BMP File', extensions:['bmp'], options:{}, supported:true},
	{type:'webp', name:'WebP File', extensions:['webp'], options:{}, supported:false},
	{type:'jxl', name:'JPEG XL File', extensions:['jxl'], options:{quality:'100'}, supported:false},
	{type:'avif', name:'AVIF File', extensions:['avif'], options:{}, supported:false}
];
export interface WritableFormat { name: string; writable: boolean }
export function screenshooterIsFormatSupported(format: string, supportedFormats: readonly WritableFormat[]): boolean {
	let result = false;
	for (const entry of supportedFormats) {
		if (entry.name === format && entry.writable) {
			result = true;
			break;
		}
	}
	return result;
}
export function screenshooterGetImageFormats(supportedFormats: readonly WritableFormat[]): ImageFormat[] {
	return IMAGE_FORMATS.map(format => ({
		...format,
		supported: format.supported || screenshooterIsFormatSupported(format.type, supportedFormats)
	}));
}
export function screenshooterImageFormatMatchExtension(format: ImageFormat, filepath: string): boolean {
	for (const ext of format.extensions) {
		if (filepath.endsWith('.' + ext)) return true;
	}
	return false;
}

// lib/screenshooter-dialogs.c: cb_combo_file_extension_changed.
export function cbComboFileExtensionChanged(filename:string,extension:string):string {
	const dot=filename.lastIndexOf('.');
	return (dot<0?filename:filename.slice(0,dot))+'.'+extension;
}
