/// <reference types="vite/client" />
// Vite expands these lazy imports at build time. An absent component has
// no entry and can never cause a wasm binary or service to be suppressed.
import { NativePortRegistry, enabledNativePorts, type NativePortDescriptor } from './nativePorts';
const modules = import.meta.glob('../../xfce/**/port.ts') as Record<string,()=>Promise<{port:NativePortDescriptor}>>;
export async function loadRegistry(search:string):Promise<NativePortRegistry>{
	const enabled=new Set(enabledNativePorts(search));
	const descriptors:NativePortDescriptor[]=[];
	for(const [path,load] of Object.entries(modules)){
		const id=path.split('/').at(-2);
		// Several directories have independent descriptors in subdirectories.
		// Only import candidates for selected switches.
		if(!id||!enabled.has(id as NativePortDescriptor['id']))continue;
		const {port}=await load();
		if(!port||port.id!==id)throw Error('Invalid native descriptor at '+path);
		descriptors.push(port);
	}
	const registry=new NativePortRegistry(descriptors);
	registry.select(search);
	return registry;
}
