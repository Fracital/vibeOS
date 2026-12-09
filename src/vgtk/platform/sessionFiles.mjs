import {setGFileContents} from './gfileContents.mjs';
import {
	WALLPAPER_GUEST_DIR,
	WALLPAPER_ROOTS,
	WALLPAPER_SHARE_DIR,
	WALLPAPER_USER_DIR,
	WALLPAPER_USER_PARENT,
	getBuiltinWallpaperFile,
	isBuiltinWallpaperEntry,
	isBuiltinWallpaperSubdir,
	listBuiltinWallpaperDir,
	prefetchDefaultWallpaper,
	readBuiltinWallpaperBytes,
} from '../../dom/builtinWallpapers.mjs';
// The kernel supplies the packed-root + writable mount page facade.
// Only caller-scoped procfs paths and lazy built-in wallpapers are resolved here;
// all other file operations, including atomic copy and metadata, belong to that facade.
const under=(path,base)=>path===base||path.startsWith(base+'/');
const hashPath=path=>{
	let h=0x811c9dc5;
	for(let i=0;i<path.length;i++)h=Math.imul(h^path.charCodeAt(i),0x01000193)>>>0;
	return (h||1)|0x20000000;
};
const wallpaperStat=(path,entry)=>{
	const now=Date.now();
	const ino=hashPath(path);
	const isDir=!entry;
	return {
		ino,
		inode:ino,
		mode:isDir?0o040755:0o100644,
		nlink:isDir?2:1,
		uid:0,
		gid:0,
		size:isDir?0:entry.size,
		atime:now,
		mtime:now,
		ctime:now,
		type:isDir?'dir':'file',
		filesystemId:'rootfs',
	};
};
// The supplied page facade is in the native iframe, so Uint8Array
// instanceof checks in page widgets (Fontconfig mirror) need our realm.
const localBytes=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]'&&!(value instanceof Uint8Array)?new Uint8Array(value):value;
const clean=path=>{
	if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))throw Error('Invalid guest path');
	const parts=[];for(const part of path.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
	return '/'+parts.join('/');
};
export function createSessionFiles(rootfs,files,kernel,home){
	prefetchDefaultWallpaper();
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
		if(op==='list'&&(resolved===WALLPAPER_USER_PARENT||resolved==='/usr/share')){
			let base=[];
			try{base=await files.page('list',resolved,data);}catch(error){if(error?.errno!==44&&error?.code!=='ENOENT')throw error;}
			return [...new Set([...base,'wallpapers'])].sort();
		}
		if(WALLPAPER_ROOTS.some(root=>under(resolved,root))){
			if(op==='list'){
				if(resolved===WALLPAPER_GUEST_DIR){
					let base=[];
					try{base=await files.page('list',resolved,data);}catch(error){if(error?.errno!==44&&error?.code!=='ENOENT')throw error;}
					const extra=listBuiltinWallpaperDir(resolved)??[];
					return [...new Set([...base,...extra])].sort();
				}
				if(isBuiltinWallpaperSubdir(resolved))return listBuiltinWallpaperDir(resolved);
			}
			const wpFile=getBuiltinWallpaperFile(resolved);
			if(wpFile){
				if(op==='read')return await readBuiltinWallpaperBytes(resolved);
				if(op==='text')return new TextDecoder().decode(await readBuiltinWallpaperBytes(resolved));
				if(op==='stat'||op==='lstat')return wallpaperStat(resolved,wpFile);
				if(op==='exists')return true;
				if(op==='copy'&&data&&typeof data.destination==='string'){
					const bytes=await readBuiltinWallpaperBytes(resolved);
					return localBytes(await files.page('create',data.destination,{exclusive:true,bytes,mode:data.mode??0o644}));
				}
			}
			if(isBuiltinWallpaperSubdir(resolved)){
				if(op==='stat'||op==='lstat')return wallpaperStat(resolved,null);
				if(op==='exists')return true;
			}
			if(resolved===WALLPAPER_GUEST_DIR||resolved===WALLPAPER_SHARE_DIR||resolved===WALLPAPER_USER_DIR){
				if(op==='exists')return true;
				if(op==='stat'||op==='lstat'){
					try{return localBytes(await files.page(op,path,data));}
					catch(error){if(error?.errno===44||error?.code==='ENOENT')return wallpaperStat(resolved,null);throw error;}
				}
			}
			if(isBuiltinWallpaperEntry(resolved)&&['write','append','create','mkdir','symlink','unlink','rmdir','rename'].includes(op)){
				throw Object.assign(Error('EROFS: '+resolved),{code:'EROFS',errno:69,path:resolved});
			}
		}
		return localBytes(await files.page(op,path,data));
	};
}
