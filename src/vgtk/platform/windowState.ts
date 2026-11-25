import type {WindowStateProvider} from './types';

// Page-only provider slot. Identity protects against stale release on WM reset.
let provider:WindowStateProvider|undefined;
export function installWindowStateProvider(value:WindowStateProvider):()=>void{
	if(provider)throw Error('Window state provider already installed');
	provider=value;
	return ()=>{if(provider===value)provider=undefined;};
}
export function getWindowStateProvider():WindowStateProvider|undefined{return provider;}
