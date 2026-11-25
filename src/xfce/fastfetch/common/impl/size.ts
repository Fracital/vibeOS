// fastfetch 2.71.0 src/common/impl/size.c
export interface SizeOptions { binaryPrefix?: 'iec' | 'si' | 'jedec' | 'bytes'; maxPrefix?: number; ndigits?: number; spaceBeforeUnit?: string }
function appendNum(bytes: number, base: number, prefixes: string[], options: SizeOptions): string {
	let size = bytes, counter = 0;
	while (size >= base && counter < (options.maxPrefix ?? 8) && prefixes[counter + 1]) { size /= base; counter++; }
	return (counter === 0 ? String(bytes) : size.toFixed(options.ndigits ?? 2)) + (options.spaceBeforeUnit === 'never' ? '' : ' ') + prefixes[counter];
}
export function ffSizeAppendNum(bytes: number, options: SizeOptions = {}): string {
	switch (options.binaryPrefix) {
		case 'si': return appendNum(bytes, 1000, ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'], options);
		case 'jedec': return appendNum(bytes, 1024, ['B', 'KB', 'MB', 'GB', 'TB'], options);
		case 'bytes': return appendNum(bytes, 1024, ['B'], options);
		default: return appendNum(bytes, 1024, ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'], options);
	}
}
