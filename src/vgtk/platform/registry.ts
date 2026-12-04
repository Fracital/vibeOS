/// <reference types="vite/client" />
// Vite expands these lazy imports at build time. An absent component has
// no entry and can never cause a wasm binary or service to be suppressed.
import { NativePortRegistry, enabledNativePorts, type NativePortDescriptor } from './nativePorts';
const modules = import.meta.glob('../../xfce/**/port.ts') as Record<string,()=>Promise<{port:NativePortDescriptor}>>;
export async function loadRegistry(search:string):Promise<NativePortRegistry>{
	const enabled=new Set(enabledNativePorts(search));
	const targets=Object.entries(modules).filter(([path])=>{
		const id=path.split('/').at(-2);
		return Boolean(id&&enabled.has(id as NativePortDescriptor['id']));
	});
	const descriptors=await Promise.all(targets.map(async([path,load])=>{
		const id=path.split('/').at(-2);
		const {port}=await load();
		if(!port||port.id!==id)throw Error('Invalid native descriptor at '+path);
		return port;
	}));
	const registry=new NativePortRegistry(descriptors);
	registry.select(search);
	return registry;
}
