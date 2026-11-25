// Test-only real guest adapters for isolated behavior comparison. No
// production registration, no synthetic filesystem or settings data.
import { main } from '/compiled/xfce/settings/appearance/main.js';
import { createAppearanceView } from '/compiled/xfce/settings/appearance/main.view.js';
export async function mount(){
	const s=window.vibeosSession;
	const channels=new Map();
	// The standalone page FS API covers the shared home and /tmp mounts,
	// not the immutable rootfs passed to each guest process. Read that exact
	// staged rootfs index and bytes for system resources.
	const [index,bytes]=await Promise.all([
		fetch('/rootfs.json').then(r=>{if(!r.ok)throw Error('rootfs index');return r.json();}),
		fetch('/rootfs.data').then(r=>{if(!r.ok)throw Error('rootfs bytes');return r.arrayBuffer();})
	]);
	assertRootfs();
	function assertRootfs(){if(bytes.byteLength!==index.size)throw Error('rootfs length mismatch');}
	const files=new Map(index.files.map(entry=>[entry[0],entry]));
	const dirs=new Map(index.dirs);
	const links=new Map(index.links);
	const systemPath=path=>!path.startsWith('/home/')&&!path.startsWith('/tmp/');
	function rootPath(path,depth=0){
		if(depth>40)throw Error('rootfs symlink loop');
		const parts=path.split('/').filter(Boolean);
		for(let i=1;i<=parts.length;i++){
			const p='/'+parts.slice(0,i).join('/');
			if(!links.has(p))continue;
			const target=links.get(p);
			const resolved=new URL(target,'http://guest'+p).pathname;
			return rootPath(resolved.replace(/\/$/,'')+'/'+parts.slice(i).join('/'),depth+1).replace(/\/$/,'');
		}
		return path;
	}
	const services={
		env:{HOME:'/home/user',PATH:'/usr/local/bin:/usr/bin:/bin'},
		fs:{
			async readDir(path){
				try{return await s.fs('list',path);}catch(e){if(!systemPath(path))throw e;}
				path=rootPath(path);if(!dirs.has(path))throw Error(path);
				const prefix=path+'/';
				return [...new Set([...dirs.keys(),...files.keys(),...links.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]))].sort();
			},
			async readFile(path){
				try{return await s.fs('read',path);}catch(e){if(!systemPath(path))throw e;}
				const entry=files.get(rootPath(path));if(!entry)throw Error(path);
				return new Uint8Array(bytes,entry[2],entry[3]-entry[2]);
			},
			async stat(path){
				try{const v=await s.fs('stat',path);if(!v||v.error)throw Error(path);return {...v,directory:v.type==='dir',executable:!!(v.mode&0o111)};}catch(e){if(!systemPath(path))throw e;}
				path=rootPath(path);const directory=dirs.has(path),mode=directory?dirs.get(path):files.get(path)?.[1];
				if(mode===undefined)throw Error(path);
				return {mode,directory,executable:!!(mode&0o111)};
			}
		},
		// Icon preview adapter not under test: no fabricated images.
		icons:{async lookup(){return undefined;}},
		launcher:{async spawn(argv){return s.spawn(argv).pid;}},
		xfconf:{channel(name){
			if(channels.has(name))return channels.get(name);
			const signals=new Map();let id=0;
			const channel={
				async getProperty(path,fallback){const r=await s.xfconfQuery(['-c',name,'-p',path]);if(r.code!==0)return fallback;const value=r.stdout.trim();return typeof fallback==='boolean'?value==='true':value;},
				async setProperty(path,value,signature){
					const old=await s.xfconfQuery(['-c',name,'-p',path]);
					const args=['-c',name,'-p',path,...(old.code===0?[]:['-n','-t',signature==='b'?'bool':'string']),'-s',String(value)];
					const r=await s.xfconfQuery(args);if(r.code!==0)throw Error(r.stderr);
					for(const fn of signals.values())fn(channel,path,value);
				},
				connect(_signal,fn){signals.set(++id,fn);return id;},
				disconnect(id){signals.delete(id);}
			};
			channels.set(name,channel);return channel;
		}}
	};
	let view,handle;let pending=Promise.resolve();
	const root=document.createElement('div');
	root.id='appearance-candidate';
	Object.assign(root.style,{position:'fixed',left:'100px',top:'70px',width:'400px',height:'540px',background:'#eee',color:'#111',zIndex:'2147483647',font:'13px sans-serif'});
	document.body.append(root);
	// Layout styling for an interaction fixture only, not pixel parity.
	const css=document.createElement('style');css.textContent='#appearance-candidate .g-row{cursor:pointer} #appearance-candidate .g-row td{white-space:pre-line;padding:5px} #appearance-candidate .g-row.selected{background:#bedafa} #appearance-candidate .g-switch{min-width:44px;min-height:24px}';root.append(css);
	const context={id:'settings-test',root,requestClose(){root.remove();},send(type,payload){pending=pending.then(()=>handle?.receive?.({type,payload}));}};
	handle=await main({async openView(){view=createAppearanceView(context);}},{id:'settings-test',services,send(type,payload){view?.receive({type,payload});},argv:['xfce4-appearance-settings']});
	await pending;
	window.appearanceCandidate={
		idle:()=>pending,
		point(name){
			const selector=name==='sync'?'[role=switch]':name==='link'?'.g-button':'.g-row';
			const el=[...root.querySelectorAll(selector)].find(e=>e.getClientRects().length&&(name==='sync'||name==='link'&&e.textContent.trim()==='Xfwm4 theme'||name!=='link'&&e.textContent.split('\n')[0]===name));
			if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};
		}
	};
}
