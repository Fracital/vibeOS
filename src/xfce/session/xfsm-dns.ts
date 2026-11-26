// xfsm-dns.c, f6e8535b. Emscripten getaddrinfo in the Broadway guest
// maps hostnames to synthetic addresses; this is not real network DNS.
import type { WorkerContext } from '../../vgtk/shell';
import type { SessionHostExtension, SessionBootModal } from './session-launch-seam.ts';

export interface GuestResolver {
	gethostname():string|null;
	getaddrinfo(hostname:string):Promise<number>;
}
export function queryHostname(resolver:GuestResolver,readable:boolean):string|null {
	const hostname=resolver.gethostname();
	if(hostname!==null)return new TextDecoder().decode(new TextEncoder().encode(hostname).slice(0,255));
	return readable?'(Unknown)':null;
}
export async function checkForDns(resolver:GuestResolver):Promise<boolean>{
	const hostname=queryHostname(resolver,false);
	// Upstream g_ascii_strncasecmp(..., 0) compares zero bytes.
	return hostname!==null && await resolver.getaddrinfo(hostname)===0;
}
export const broadwayResolver:GuestResolver={
	gethostname:()=> 'vibeos', // proc-kernel.mjs virtual uname default
	getaddrinfo:async()=>0, // Emscripten DNS.lookup_name synthetic alias
};
export async function dnsCheck(resolver:GuestResolver,ask:(message:string)=>Promise<boolean>):Promise<void>{
	let message:string|undefined;
	while(!await checkForDns(resolver)){
		if(message===undefined){
			const hostname=queryHostname(resolver,true);
			message='Could not look up internet address for '+hostname+'.\nThis will prevent Xfce from operating correctly.\nIt may be possible to correct the problem by adding\n'+hostname+' to the file /etc/hosts on your system.';
		}
		if(!await ask(message))break;
	}
}
export async function askDnsRetry(host:Pick<SessionHostExtension,'openBootModal'>,ctx:WorkerContext,message:string):Promise<boolean>{
	let settle!:(retry:boolean)=>void;
	const result=new Promise<boolean>(resolve=>{settle=resolve;});
	let modal:SessionBootModal|undefined;
	try{
		modal=await host.openBootModal({title:'Session Manager',modal:true,kind:'popup',resizable:false},{
			receive:msg=>{if(msg.type==='ready')ctx.send('dns-model',message);else if(msg.type==='dns-retry')settle(true);else if(msg.type==='dns-continue')settle(false);},
			cancel:()=>settle(false),
		});
		return await result;
	}finally{await modal?.close();}
}
