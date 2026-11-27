// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-file.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// UTF-8 file loading/saving subset. Do not silently replace invalid bytes.
// Encoding conversion, BOM retention, newline format, backup and etag
// checks remain pending; reject non-UTF8 or non-LF input for now.
import type {FileSystem} from '../../vgtk/platform/types';
export async function loadFile(fs:Pick<FileSystem,'readFile'>,path:string):Promise<string>{
	const bytes=await fs.readFile(path);
	const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
	if(text.includes('\0')||text.includes('\r')||text.startsWith('\uFEFF'))throw Error('File encoding or newline conversion not yet supported');
	return text;
}
export async function saveFile(fs:Pick<FileSystem,'writeFileAtomic'>,path:string,text:string):Promise<void>{
	await fs.writeFileAtomic(path,new TextEncoder().encode(text.endsWith('\n')||!text?text:text+'\n'));
}
