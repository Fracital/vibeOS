// Root filesystem and the live session's mutable mounts, not the browser FS.
// The packed data has the very same index the wasm guest sees.
const under=(path,base)=>path===base||path.startsWith(base+'/');
const clean=path=>{
	if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))throw Error('Invalid guest path');
	const parts=[];for(const part of path.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
	return '/'+parts.join('/');
};
export function createSessionFiles(rootfs,files,kernel,home){
	const dirs=new Map(rootfs.index.dirs),links=new Map(rootfs.index.links.map(([p,m,t])=>[p,{mode:m,target:t}]));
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
				const target=link.target.startsWith('/')?link.target:name.slice(0,name.lastIndexOf('/'))+'/'+link.target;
				path=clean(target+'/'+parts.slice(i+1).join('/'));changed=true;break;
			}
			if(!changed)return path;
		}
		throw Error('ELOOP: '+path);
	};
	return async(op,requested,data,callerPid=0)=>{
		let path=clean(requested);
		const readOnly=['read','text','list','stat','exists'].includes(op);
		if(mutable(path))return files.page(op,path,data);
		if(under(path,'/proc')||under(path,'/sys')){
			if(!readOnly)throw Error('EROFS: '+path);
			return proc(op,path,callerPid);
		}
		path=resolve(path,op!=='stat');
		if(mutable(path))return files.page(op,path,data);
		if(!readOnly)throw Error('EROFS: '+path);
		const entry=rootfs.byPath.get(path),link=links.get(path),directory=path==='/'||dirs.has(path);
		if(op==='exists')return !!entry||!!link||directory;
		if(op==='stat'){
			if(!entry&&!link&&!directory)throw Error('ENOENT: '+path);
			return {mode:entry?.[1]??link?.mode??dirs.get(path)??0o40555,size:entry?entry[3]-entry[2]:link?.target.length??0,mtime:0,uid:0,gid:0,type:directory?'dir':link?'link':'file',target:link?.target};
		}
		if(op==='list'){
			if(!directory)throw Error('ENOTDIR: '+path);
			const prefix=path==='/'?'/':path+'/';
			return [...new Set([...dirs.keys(),...rootfs.byPath.keys(),...links.keys()].filter(p=>p.startsWith(prefix)&&p!==path).map(p=>p.slice(prefix.length).split('/')[0]).filter(Boolean))].sort();
		}
		if(!entry)throw Error('ENOENT: '+path);
		const bytes=new Uint8Array(rootfs.buffer,entry[2],entry[3]-entry[2]).slice();
		return op==='text'?new TextDecoder().decode(bytes):bytes;
	};
}
