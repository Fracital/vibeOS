import {setGFileContents} from './gfileContents.mjs';
// The kernel supplies the packed-root + writable mount page facade.
// Only caller-scoped procfs paths are resolved here; all normal file
// operations, including atomic copy and metadata, belong to that facade.
const under=(path,base)=>path===base||path.startsWith(base+'/');
// The supplied page facade is in the native iframe, so Uint8Array
// instanceof checks in page widgets (Fontconfig mirror) need our realm.
const localBytes=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]'&&!(value instanceof Uint8Array)?new Uint8Array(value):value;
const clean=path=>{
	if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))throw Error('Invalid guest path');
	const parts=[];for(const part of path.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
	return '/'+parts.join('/');
};
export function createSessionFiles(rootfs,files,kernel,home){
	const links=new Map(rootfs.index.links);
	const mutable=path=>under(path,home)||under(path,'/tmp');
	const proc=(op,path,callerPid)=>{
		if(typeof kernel.readProc==='function')return kernel.readProc(op,path,callerPid);
		const service=kernel.procfs;
		if(typeof service?.readPage==='function')return service.readPage(op,path,callerPid);
		if(!service?.mounts)throw Error('Guest procfs page access unavailable');
		const mount=service.mounts().find(([p])=>under(path,p));
		if(!mount)throw Error('ENOENT: '+path);
		let node=service.node(mount[1],callerPid);
		for(const part of path.slice(mount[0].length).split('/').filter(Boolean))node=service.lookup(node,part,callerPid);
		if(op==='stat')return service.attr(node,callerPid);
		if(op==='list'&&node.kind==='dir')return node.entries().map(([n])=>n);
		if(op==='read'&&node.kind==='file')return new TextEncoder().encode(node.text(callerPid));
		throw Error('Unsupported procfs operation: '+op+' '+path);
	};
	const resolve=(path,followFinal=true)=>{
		for(let count=0;count<40;count++){
			const parts=path.split('/').filter(Boolean);let changed=false;
			for(let i=0;i<parts.length;i++){
				const name='/'+parts.slice(0,i+1).join('/');
				const link=links.get(name);
				if(!link||(!followFinal&&i===parts.length-1))continue;
				if(mutable(name))return path;
				const target=link.startsWith('/')?link:name.slice(0,name.lastIndexOf('/'))+'/'+link;
				path=clean(target+'/'+parts.slice(i+1).join('/'));changed=true;break;
			}
			if(!changed)return path;
		}
		throw Object.assign(Error('ELOOP: '+path),{code:'ELOOP',errno:32,path});
	};
	return async(op,requested,data,callerPid=0)=>{
		const path=clean(requested);
		if(op==='g-file-contents')return setGFileContents(files,path,data,callerPid,home);
		const procRead=['read','text','list','stat','lstat','readlink','exists'].includes(op);
		// Do not independently follow the final symlink for lstat/legacy stat.
		// A packed alias such as /etc/mtab may lead into caller-local procfs.
		const resolved=procRead?resolve(path,op!=='lstat'&&op!=='readlink'&&(op!=='stat'||data?.follow===true)):path;
		if(procRead&&(under(resolved,'/proc')||under(resolved,'/sys'))){
			if(op==='exists'){try{await proc('stat',resolved,callerPid);return true;}catch(error){if(error?.errno===44||error?.code==='ENOENT')return false;throw error;}}
			if(op==='text')return new TextDecoder().decode(await proc('read',resolved,callerPid));
			return localBytes(await proc(op==='lstat'?'stat':op,resolved,callerPid));
		}
		return localBytes(await files.page(op,path,data));
	};
}
