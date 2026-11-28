// iceauth filesystem seam: the real guest server, not an independent lock
// table. The kernel PID is verified on every operation. Paths are not
// limited to the home directory and /tmp: the server applies the guest
// user's own permissions (DESKTOP_USER is uid 1000, as the wasm iceauth
// process is), so iceauth reaches exactly what the wasm build reaches.
export interface GuestAuthorityFs {
	page(op:string,path:string,data?:unknown):Promise<unknown>;
	request(pid:number,op:number,a:number,b:number,payload:Uint8Array):Promise<{value:number;bytes?:Uint8Array}>;
}
interface AuthorityServer {
	page(op:string,path:string,data?:unknown):unknown|Promise<unknown>;
	request(pid:number,op:number,a:number,b:number,payload:Uint8Array):{value:number;bytes?:Uint8Array}|Promise<{value:number;bytes?:Uint8Array}>;
}
const denied=()=>Object.assign(Error('Guest authority operation not permitted'),{code:'EACCES',errno:2});
export function createGuestAuthorityFs(server:AuthorityServer,pid:number,_home:string,live:()=>boolean):GuestAuthorityFs {
	if(!Number.isSafeInteger(pid)||pid<=0||!live())throw denied();
	const parents=new Map<number,string>();
	const check=()=>{if(!live())throw Object.assign(Error('Guest process no longer exists'),{code:'ESRCH',errno:71});};
	const pathOf=(path:string)=>{
		if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))throw denied();
		const parts:string[]=[];
		for(const part of path.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
		return '/'+parts.join('/');
	};
	return {
		async page(op,path,data){
			check();
			path=pathOf(path);
			if(!['stat','read','write','rename','unlink'].includes(op))throw denied();
			if(op==='rename')data=pathOf(String(data));
			if(op==='write'&&!(data instanceof Uint8Array))throw denied();
			const result=await server.page(op,path,data);
			if(op==='stat'){
				const attr=result as {ino:number;mode:number};
				// ino and mode prove the path resolved to real metadata. ctime is
				// absent for read-only rootfs entries (overlay base), so it is not
				// required here; iceauth only needs it for lock files, which are
				// new upper-layer files that carry it.
				if(!Number.isSafeInteger(attr.ino)||typeof attr.mode!=='number')throw Error('Guest authority inode metadata unavailable');
				if((attr.mode&0o170000)===0o040000)parents.set(attr.ino,path);
			}
			return result;
		},
		async request(requestPid,op,a,b,payload){
			check();
			// iceauth uses only VKFILES MKNOD, regular files. Check the parent
			// inode was obtained from this capability and still names the same
			// directory. The server performs the actual exclusive create.
			if(requestPid!==pid||op!==4||a!==0||b!==0||!(payload instanceof Uint8Array)||payload.length<4)throw denied();
			const length=new DataView(payload.buffer,payload.byteOffset,4).getUint32(0,true);
			if(length!==payload.length-4)throw denied();
			let args:{dir:number;name:string;mode:number};
			try{args=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload.subarray(4)));}catch{throw denied();}
			if(!args||Object.keys(args).some(k=>!['dir','name','mode'].includes(k))||!Number.isSafeInteger(args.dir)||typeof args.name!=='string'||!args.name||args.name==='.'||args.name==='..'||/[\/\0]/.test(args.name)||!Number.isInteger(args.mode)||(args.mode&0o170000)!==0o100000||args.mode>0o100777)throw denied();
			const parent=parents.get(args.dir);if(!parent)throw denied();
			const current=await server.page('stat',parent) as {ino:number;mode:number};
			if(current.ino!==args.dir||(current.mode&0o170000)!==0o040000)throw denied();
			check();
			return await server.request(pid,op,a,b,payload);
		},
	};
}
