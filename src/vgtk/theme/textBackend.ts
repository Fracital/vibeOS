// The guest text backend for a session page query. The TypeScript Pango,
// FreeType and Cairo stack is the default. vgtk-text=wasm, or native-all=0
// without an explicit vgtk-text, keeps the guest Pango/Cairo wasm module
// for every text layout, draw and Cairo surface, as before the switch.
export type TextBackend='wasm'|'js';
export function textBackendFromSearch(search:string):TextBackend{
	const params=new URLSearchParams(search),text=params.get('vgtk-text');
	if(text==='wasm')return 'wasm';
	if(text===null&&params.get('native-all')==='0')return 'wasm';
	return 'js';
}
