// GLib 2.86 gfileutils.c: g_file_set_contents_full with
// CONSISTENT|ONLY_EXISTING. Use the same VKFILES descriptor operations as
// the WASM libc, with one descriptor from open through fchmod/write/fsync.
// No re-opening the temporary name after it has been reserved.
const OP={MKNOD:4,UNLINK:7,RENAME:9,OPEN:11,CLOSE:12,WRITE:14,HSETATTR:17,FSYNC:21};
const encoder=new TextEncoder(),decoder=new TextDecoder();
const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const errnoOf=error=>typeof error?.errno==='number'?Math.abs(error.errno):({E2BIG:1,EACCES:2,EAGAIN:6,EBADF:8,EBUSY:10,EDQUOT:19,EEXIST:20,EFBIG:22,EINTR:27,EINVAL:28,EIO:29,EISDIR:31,ELOOP:32,EMFILE:33,ENAMETOOLONG:37,ENFILE:41,ENOENT:44,ENOMEM:48,ENOSPC:51,ENOSYS:52,ENOTDIR:54,ENOTEMPTY:55,ENOTSUP:58,EOPNOTSUPP:58,ENOTTY:59,EPERM:63,EROFS:69,EXDEV:75})[error?.code??/^E[A-Z0-9]+\b/.exec(error?.message??'')?.[0]]??29;
const kernelError=errno=>Object.assign(Error('guest filesystem errno '+errno),{errno});
const byteArray=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]';
const mutableFilesystem=new Set(['opfs','tmpfs','idb-home']);

export async function setGFileContents(files,path,bytes,pid,home){
	if(!byteArray(bytes)||!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid GFile write request');
	const parent=path.slice(0,path.lastIndexOf('/'))||'/',name=path.slice(path.lastIndexOf('/')+1);
	const under=(p,b)=>p===b||p.startsWith(b+'/');
	const request=async(op,args={},a=0,b=0,data)=>{
		const json=encoder.encode(JSON.stringify(args)),payload=new Uint8Array(4+json.length+(data?.length??0));
		new DataView(payload.buffer).setUint32(0,json.length,true);
		payload.set(json,4);if(data)payload.set(data,4+json.length);
		const result=await files.request(pid,op,a,b,payload);
		if(result.value<0)throw kernelError(-result.value);
		return result;
	};
	const retry=async(...args)=>{for(;;){try{return await request(...args);}catch(error){if(errnoOf(error)!==27)throw error;}}};
	const suffix=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>letters[n%letters.length]).join('');
	let temp='',tempName='',dir,handle,owned=false,phase='create',sync=false;
	const failure=error=>({phase,temp,errno:errnoOf(error)});
	const close=async h=>{
		try{await request(OP.CLOSE,{},h);}
		catch(error){if(errnoOf(error)!==27)throw error;} // GLib g_close ignores EINTR.
	};
	try{
		for(let attempt=0;attempt<100;attempt++){
			tempName=name+'.'+suffix();temp=parent+'/'+tempName;
			try{
				if(!name||!(under(parent,home)||under(parent,'/tmp')))throw kernelError(69);
				const attr=await files.page('stat',parent,{follow:true});
				if(!mutableFilesystem.has(attr.filesystemId))throw kernelError(69);
				if((attr.mode&0o170000)!==0o040000)throw kernelError(54);
				dir=attr.ino;
				// Both host providers apply umask 022; standalone's MKNOD
				// consumes the permission bits already masked by its caller.
				const entry=await request(OP.MKNOD,{dir,name:tempName,mode:0o100644});
				owned=true;
				const ino=JSON.parse(decoder.decode(entry.bytes)).ino;
				handle=(await request(OP.OPEN,{ino},0,2)).value;
				break;
			}catch(error){
				if(owned||errnoOf(error)!==20||attempt===99)throw error;
			}
		}
		let previous;
		try{previous=await files.page('stat',path,{follow:true});}catch{}
		if(previous){
			phase='chmod';
			await request(OP.HSETATTR,{mode:previous.mode&0o7777},handle);
		}
		try{sync=(await files.page('lstat',path)).size>0;}
		catch(error){sync=errnoOf(error)!==44;}
		phase='write';
		for(let at=0;at<bytes.length;){
			const result=await retry(OP.WRITE,{},handle,0,bytes.subarray(at));
			if(result.value<=0||result.value>bytes.length-at)throw kernelError(29);
			at+=result.value;
		}
		if(sync){phase='sync';await retry(OP.FSYNC,{},handle);}
		phase='close';
		const h=handle;handle=undefined;
		await close(h);
		phase='rename';
		await request(OP.RENAME,{odir:dir,oname:tempName,ndir:dir,nname:name});
		owned=false;
		// GLib's rename_file attempts a containing-directory fsync but
		// deliberately ignores open/fsync/close errors for that directory.
		if(sync){
			let directory;
			try{directory=(await request(OP.OPEN,{ino:dir},0,0)).value;await retry(OP.FSYNC,{},directory);}
			catch{}finally{if(directory!==undefined)await close(directory).catch(()=>{});}
		}
		return null;
	}catch(error){
		const result=failure(error);
		if(handle!==undefined)await close(handle).catch(()=>{});
		if(owned)await request(OP.UNLINK,{dir,name:tempName}).catch(()=>{});
		return result;
	}
}
