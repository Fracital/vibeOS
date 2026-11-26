// Worker adapter for Mousepad 0.7.0, mousepad-application.c/window.c.
// Window model and guest file I/O in the worker; actual GtkSourceBuffer
// and GtkTextView on the page. No separate editor implementation.
import type {NativePortContext,NativePortHost,NativePortHandle} from '../../vgtk/platform/nativePorts';
import type {ProgramMessage,CloneValue} from '../../vgtk/shell';
import {guestPath,listGuestDirectory} from '../../vgtk/platform/choosers';
import {MousepadApplication} from './mousepad-application';
import {loadFile,saveFile} from './mousepad-file';
export async function startMousepad(host:NativePortHost,ctx:NativePortContext):Promise<NativePortHandle>{
	const app=new MousepadApplication();
	let discard=false,dead=false;
	const win=app.createWindow(async doc=>!doc.modified||discard);
	const fs=ctx.services.fs;
	const send=(type:string,payload?:CloneValue)=>{if(!dead)ctx.send(type,payload);};
	const state=()=>send('state',{documents:win.documents.map(d=>({...d.snapshot()})),active:win.active,home:ctx.env.HOME??'/'});
	const open=async(path:string)=>{
		const full=guestPath(path.startsWith('/')?path:(ctx.env.PWD??ctx.env.HOME??'/')+'/'+path);
		const doc=win.documents.find(d=>d.path===full);
		if(doc){win.select(doc.id);return;}
		win.addDocument(app.createDocument(full,await loadFile(fs,full)));
	};
	try{
		for(const arg of ctx.argv.slice(1)){
			if(arg==='--disable-server')continue;
			if(arg.startsWith('-'))throw Error('Mousepad option not yet supported: '+arg);
			await open(arg.startsWith('file://')?decodeURIComponent(new URL(arg).pathname):arg);
		}
		if(!win.documents.length)win.addDocument(app.createDocument());
		await host.openView({title:win.getTitle(),desktopId:'org.xfce.mousepad.desktop',iconName:'org.xfce.mousepad',width:640,height:480});
		state();
	}catch(error){app.dispose();throw error;}
	return{
		async receive(message:ProgramMessage){
			if(dead)return;
			try{
				const p=(message.payload??{}) as {id?:number;path?:string;text?:string;modified?:boolean;revision?:number;generation?:number;discard?:boolean};
				const doc=win.documents.find(d=>d.id===p.id);
				switch(message.type){
					case 'edit':if(doc&&typeof p.text==='string'&&typeof p.modified==='boolean'&&typeof p.revision==='number'&&p.revision>=doc.revision){doc.text=p.text;doc.modified=p.modified;doc.revision=p.revision;}return;
					case 'select':if(doc)win.select(doc.id);break;
					case 'new':win.addDocument(app.createDocument());break;
					case 'open':if(p.path)await open(p.path);break;
					case 'save':
						if(doc&&doc.path){const revision=doc.revision;await saveFile(fs,doc.path,doc.text);if(doc.revision===revision){doc.modified=false;send('saved',{id:doc.id,revision});}}break;
					case 'directory':
						if(p.path)send('directory',{path:p.path,generation:p.generation,entries:(await listGuestDirectory(fs,p.path)).map(e=>({name:e.name,path:e.path,directory:e.directory,size:e.size,mtime:e.mtime}))});return;
					case 'close-tab':
						if(doc){discard=!!p.discard;try{await win.removeDocument(doc);}finally{discard=false;}}
						if(!app.windows.length){send('request-close');return;}break;
					case 'quit':
						discard=!!p.discard;
						try{if(await app.actionQuit()){send('request-close');return;}}
						finally{discard=false;}break;
					default:return;
				}
				state();
			}catch(error){send('error',String(error));}
		},
		async beforeClose(){
			// WM close must not silently discard modified documents. A clean
			// close is routed through the same retained action as File/Quit.
			if(!await app.actionQuit()){
				state();send('confirm-close');
				throw Error('Mousepad close requires confirmation');
			}
		},
		async dispose(){
			if(dead)return;
			dead=true;
			// Kernel processExited arrives after a signal has ended the
			// process. No GUI prompt can run then. Release the model safely.
			try{await app.actionQuit();}finally{app.dispose();}
		},
	};
}
