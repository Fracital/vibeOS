// Doubles for the worker tests, confined to them: a session bus broker, a
// guest PTY service, a guest file tree and a native port host/context.
// Never imported by the build.

// A message bus with name ownership (RequestName flags 0 queue), method
// call routing, error replies and per-peer close.
export function busDouble(){
	const owners=new Map(),queues=new Map(),peers=new Set(),log=[];let serial=1;
	const bodies=new WeakMap();
	const readBody=message=>bodies.get(message)??[];
	function connect(){
		const listeners=new Set(),pending=new Map(),id=':1.'+serial++;
		let closed=false;
		const peer={
			id,
			async busCall(member,signature,values){
				log.push({peer:id,member,values});
				if(member==='RequestName'){
					const [name,flags]=values;
					if(!owners.has(name)){owners.set(name,peer);return [1];}
					if(owners.get(name)===peer)return [4];
					if(flags&4)return [3];
					(queues.get(name)??queues.set(name,[]).get(name)).push(peer);return [2];
				}
				if(member==='ReleaseName'){
					const [name]=values;
					if(owners.get(name)!==peer)return [3];
					release(name);return [1];
				}
				throw Error('unexpected bus call '+member);
			},
			call(options){
				log.push({peer:id,call:options});
				const owner=owners.get(options.destination);
				if(!owner)return Promise.reject(Object.assign(Error('The name '+options.destination+' was not provided by any .service files'),{name:'org.freedesktop.DBus.Error.ServiceUnknown'}));
				const message={type:1,flags:options.flags??0,serial:serial++,fields:new Map([[1,{signature:'o',value:options.path}],[2,{signature:'s',value:options.interface}],[3,{signature:'s',value:options.member}],[7,{signature:'s',value:id}],[8,{signature:'g',value:options.signature??''}]])};
				bodies.set(message,structuredClone(options.values??[]));
				return new Promise((resolve,reject)=>{
					owner.pending.set(message,{resolve,reject});
					for(const f of owner.listeners)f(message);
				});
			},
			onMessage(f){listeners.add(f);return()=>listeners.delete(f);},
			onSignal(){return()=>{};},
			reply(message,signature,values,errorName){
				const p=pending.get(message);if(!p)return;
				pending.delete(message);
				if(errorName)p.reject(Object.assign(Error(values?.[0]??''),{name:errorName}));
				else p.resolve(values??[]);
			},
			signal(){},
			close(){
				if(closed)return;closed=true;peers.delete(peer);
				for(const [name,owner] of [...owners])if(owner===peer)release(name);
			},
			listeners,pending,get closed(){return closed;},
		};
		peers.add(peer);
		return peer;
	}
	function release(name){
		owners.delete(name);
		const next=queues.get(name)?.shift();
		if(next)owners.set(name,next);
	}
	return {connect,readBody,owners,log,peers};
}

// Guest PTY provider: records spawns and gives the test the handlers.
export function ptyDouble(){
	const spawns=[];let nextPid=100;
	const service={
		async spawn(argv,options,handlers){
			const job={pid:nextPid++,argv:[...argv],options,handlers,writes:[],resizes:[],closed:0,readEnabled:[],
				write:async bytes=>{job.writes.push([...bytes]);return bytes.length;},
				resize:async(...a)=>{job.resizes.push(a);},setReadEnabled:async e=>{job.readEnabled.push(e);},
				getEraseChar:async()=>127,close:async()=>{job.closed++;}};
			spawns.push(job);
			if(options.executable==='/missing')throw Error('Failed to execute child process \u201c/missing\u201d (No such file or directory)');
			return job;
		},
	};
	return {service,spawns};
}

// A guest file tree: path -> string; directories listed in dirs.
export function filesDouble(tree={},dirs=[]){
	const written=new Map();
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	return {
		written,tree,
		async readFile(path){if(!(path in tree))throw enoent(path);return new TextEncoder().encode(tree[path]);},
		async writeFile(path,data){tree[path]=new TextDecoder().decode(data);written.set(path,tree[path]);},
		async writeFileAtomic(path,data){tree[path]=new TextDecoder().decode(data);written.set(path,tree[path]);},
		async mkdir(path){if(!dirs.includes(path))dirs.push(path);},
		async stat(path){
			if(dirs.includes(path))return {directory:true,size:0,mtime:null};
			if(!(path in tree))throw enoent(path);
			return {directory:false,size:tree[path].length,mtime:null,mode:path.startsWith('/bin/')?0o100755:0o100644};
		},
		async readDir(path){return Object.keys(tree).filter(p=>p.startsWith(path+'/')).map(p=>p.slice(path.length+1));},
		async readlink(path){if(path in tree&&tree[path].startsWith('->'))return tree[path].slice(2);throw Object.assign(Error('EINVAL'),{code:'EINVAL'});},
	};
}

// xfconf channel double
export function channelDouble(initial={}){
	const state=new Map(Object.entries(initial)),handlers=new Map(),writes=[];let id=0;
	const channel={
		async getProperty(path){return state.get(path);},
		async setProperty(path,value,sig){writes.push([path,value,sig]);state.set(path,value);for(const h of handlers.values())h(channel,path,value);},
		connect(_s,h){handlers.set(++id,h);return id;},disconnect(i){handlers.delete(i);},
	};
	return {channel,state,writes};
}

// NativePortHost and NativePortContext for one xfce4-terminal process
export function processDouble({bus,pty,files,channel,argv,env={},pid=42,uid=1000,signals=[]}){
	const views=new Map(),sent=[],closedViews=[];
	files.tree['/proc/'+pid+'/status']='Name:\txfce4-terminal\nPid:\t'+pid+'\nUid:\t'+uid+'\t'+uid+'\t'+uid+'\t'+uid+'\nGid:\t'+uid+'\t'+uid+'\t'+uid+'\t'+uid+'\n';
	files.tree['/proc/'+pid+'/stat']=pid+' (xfce4-terminal) S 1 '+pid+' '+pid+' 0';
	const host={
		connectDBus:async()=>bus.connect(),
		readDBusBody:message=>bus.readBody(message),
		async openKeyedView(key,options){views.set(key,options);return 'frame-'+key;},
		async closeKeyedView(key){views.delete(key);closedViews.push(key);},
		async openView(){throw Error('xfce4-terminal opens keyed views only');},
		async closeView(){},
	};
	const ctx={
		id:'terminal:'+pid,instanceId:'terminal:'+pid,portId:'terminal',search:'',argv:['xfce4-terminal',...argv],env:{HOME:'/home/user',USER:'user',SHELL:'/bin/dsh',PWD:'/home/user',PATH:'/bin',...env},pid,
		services:{
			xfconf:{channel:()=>channel,listChannels:async()=>['xfce4-terminal']},
			fs:files,pty:pty.service,
			processes:{signal:async(target,signal)=>{signals.push([target,signal]);}},
			launcher:{openUri:async()=>{}},
		},
		send(){},
		sendView(key,type,payload){sent.push({key,type,payload:structuredClone(payload)});},
	};
	return {host,ctx,views,sent,closedViews,signals};
}
export const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
