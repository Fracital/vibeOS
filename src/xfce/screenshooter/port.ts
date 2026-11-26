// Native xfce4-screenshooter, on demand, one process per launch.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { CloneValue } from '../../vgtk/shell';
import type { DesktopEntry } from '../../vgtk/platform/types';
import { main } from './main';
import { screenshooterTakeScreenshot,type ActionServices } from './screenshooter-actions';
import { screenshooterCustomActionExecute,screenshooterCustomActionLoad,screenshooterCustomActionSave,shellParseArgv } from './screenshooter-custom-actions';
import { screenshooterGetImageFormats,screenshooterImageFormatMatchExtension } from './screenshooter-format';
import type { ScreenshotData } from './screenshooter-global';
import type { RcEntries } from './screenshooter-utils';
import { createView } from './screenshooter.view';
const encode=new TextEncoder(),decode=new TextDecoder();
const uri=(path:string)=>'file://'+path.split('/').map(encodeURIComponent).join('/');
const pathOf=(value:string)=>{if(!value.startsWith('file:'))throw Error('Remote GIO transfer not available: '+value);return decodeURIComponent(new URL(value).pathname);};
const parent=(path:string)=>path.slice(0,path.lastIndexOf('/'))||'/';
const data=(sd:ScreenshotData)=>{const {finalizeCallback,...rest}=sd;return rest;};
function parseRc(text:string):RcEntries{
	const entries:RcEntries=Object.create(null);
	let group=false;
	for(const line of text.split('\n')){
		const trimmed=line.trim();if(trimmed.startsWith('[')){group=true;continue;}
		if(group||!trimmed||trimmed.startsWith('#'))continue;
		const i=line.indexOf('=');if(i>0)entries[line.slice(0,i).trim()]=line.slice(i+1);
	}
	return entries;
}
export const port:NativePortDescriptor={
	id:'screenshooter',replaces:['xfce4-screenshooter'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',view:createView,
	async start(host,context){
		await host.openView({kind:'popup'});
		let dead=false,next=1;
		const pending=new Map<number,{resolve(value:any):void;reject(error:Error):void}>();
		const request=<T>(type:string,...args:CloneValue[]):Promise<T>=>new Promise((resolve,reject)=>{
			if(dead){reject(Error('Screenshooter closed'));return;}
			const id=next++;pending.set(id,{resolve,reject});context.send(type,{id,args});
		});
		const services=context.services,fs=services.fs,env=services.env,home=env.HOME||'/home/user';
		const rcPath=(env.XDG_CONFIG_HOME||home+'/.config')+'/xfce4/xfce4-screenshooter';
		const channel=services.xfconf.channel('xfce4-screenshooter');
		const formats:[]=[];
		const fileQueries={
			async queryDirectory(u:string){try{const f=await fs.stat(pathOf(u));return {exists:true,directory:f.directory,writable:!f.readonly,executable:Boolean(f.executable)};}catch{return {exists:false,directory:false,writable:false,executable:false};}},
			async exists(u:string){try{await fs.stat(pathOf(u));return true;}catch{return false;}}
		};
		const help=async()=>{await services.launcher.openUri('https://docs.xfce.org/apps/screenshooter/start');};
		const error=(title:string,detail:unknown)=>request<void>('error',title,String(detail));
		let apps:DesktopEntry[]=[];
		let preferencesWrite=Promise.resolve();
		async function applications(){
			apps=[];
			for(const entry of await services.garcon.listApplications()){
				try{const text=decode.decode(await fs.readFile(entry.path));if(/^MimeType=.*(?:^|;)image\/png(?:;|$)/m.test(text)||/^MimeType=image\/png(?:;|$)/m.test(text))apps.push(entry);}catch{/* disappeared */}
			}
			return apps.map(app=>({id:app.id,name:app.name,command:shellParseArgv(app.exec??'')?.[0]??'',icon:app.icon}));
		}
		const defaultUri=uri(home+'/Pictures');
		const saveTo=async(png:Uint8Array,destination:string|null):Promise<string|null>=>{
			if(!destination)return null;
			try{
				const path=pathOf(destination);
				const format=screenshooterGetImageFormats(formats).find(f=>f.supported&&screenshooterImageFormatMatchExtension(f,path));
				const bytes=await request<Uint8Array>('encode',png,format?.type??'png');
				await fs.writeFile(path,bytes);return path;
			}catch(e){await error('The screenshot could not be saved.',e);return null;}
		};
		const actions:ActionServices={
			async actionsDialog(sd){const apps=await applications(),custom=await screenshooterCustomActionLoad(channel);
				const result=await request<{response:number;data:ReturnType<typeof data>}>('actions-dialog',data(sd) as unknown as CloneValue,apps as unknown as CloneValue,custom as unknown as CloneValue);
				Object.assign(sd,result.data);return result.response;},
			async regionDialogShow(sd){
				for(;;){
					const custom=await screenshooterCustomActionLoad(channel);
					const icons:Record<string,string>={};
					for(const name of ['dialog-information','list-add-symbolic','list-remove-symbolic']){
						try{const icon=await services.icons.lookup(name,name==='dialog-information'?32:16);if(icon)icons[name]=icon.url;}catch{}
					}
					const result=await request<{response:number;data:ReturnType<typeof data>;actions:typeof custom}>('region-dialog',data(sd) as unknown as CloneValue,custom as unknown as CloneValue,icons);
					Object.assign(sd,result.data);
					await preferencesWrite;
					if(result.response===-11){await help();continue;}
					if(result.response===-5)await screenshooterTakeScreenshot(sd,false,actions);
					else sd.finalizeCallback(false);
					return;
				}
			},
			help,
			copyToClipboard:png=>request<void>('clipboard',png),
			saveScreenshotTo:saveTo,
			async saveScreenshot(png,directory,filename,extension,dialog,preview){
				let target=directory.replace(/\/$/,'')+'/'+encodeURIComponent(filename);
				if(dialog){
					try{const result=await request<string|null>('save-dialog',directory,filename,extension,preview);if(!result)return null;target=result;}
					catch(e){await error('Save screenshot as...',e);return null;}
				}
				return saveTo(png,target);
			},
			defaultUri,tempUri:uri(env.TMPDIR||'/tmp'),files:fileQueries,
			async showFileInFolder(path){if(path)await services.bus.call('org.freedesktop.FileManager1','/org/freedesktop/FileManager1','org.freedesktop.FileManager1','ShowItems','ass',[[uri(path)],'xfce4-screenshooter-'+Math.floor(performance.now()/1000)]);},
			async openScreenshot(path,application,appInfo){
				if(application==='none')return;
				try{const app=apps.find(a=>a.id===appInfo);if(app)await services.launcher.launch(app,{files:[path]});
					else{const argv=shellParseArgv(application+' "'+path+'"');if(argv)await services.launcher.spawn(argv);}}
				catch(e){await error('The application could not be launched.',e);}
			},
			async customActionExecute(path,name,command){
				await screenshooterCustomActionExecute(path,name,command,{env,home,async homeForUser(user){try{return decode.decode(await fs.readFile('/etc/passwd')).split('\n').map(line=>line.split(':')).find(row=>row[0]===user)?.[5];}catch{return undefined;}},
					async spawn(argv,env){await services.launcher.spawn(argv,{env});},warning:(title,detail)=>error(title,detail),error});
			},
			formats,
			async capture(region,delay,mouse,border){try{return await request<Uint8Array|null>('capture',region,delay,mouse,border);}catch(e){await error('Unable to capture the screenshot',e);return null;}},
			sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))
		};
		// Do not hold the NativePortRuntime serial launch queue while a dialog waits
		// for page input. The handle must be registered before view replies arrive.
		setTimeout(()=>{
			void main(context.argv.slice(1),{
				stdout:s=>console.log(s),stderr:s=>console.error(s),help:()=>console.log('xfce4-screenshooter --help'),formats,
				async readRc(){try{return parseRc(decode.decode(await fs.readFile(rcPath)));}catch{return {};}},
				async writeRc(rc){await fs.mkdir(parent(rcPath),true);await fs.writeFileAtomic(rcPath,encode.encode(Object.entries(rc).map(([k,v])=>k+'='+v).join('\n')+'\n'));},
				defaultUri,fileQueries,commandlineUri:path=>path.startsWith('file:')?path:uri(path.startsWith('/')?path:home+'/'+path),
				async isDirectory(path){try{return (await fs.stat(path)).directory;}catch{return false;}},
				takeScreenshot:(sd,immediate)=>screenshooterTakeScreenshot(sd,immediate,actions),regionDialogShow:actions.regionDialogShow
			}).catch(e=>{if(!dead)console.error('Screenshooter:',e);}).finally(()=>{if(!dead)context.send('finished');});
		},0);
		return {
			receive(message){
				if(message.type==='preferences-saved'){
					const list=message.payload as unknown as import('./screenshooter-custom-actions').CustomAction[];
					preferencesWrite=preferencesWrite.then(()=>screenshooterCustomActionSave(list,channel));
					void preferencesWrite.catch(e=>{if(!dead)console.error('Screenshooter preferences:',e);});
					return;
				}
				if(message.type!=='result')return;const result=message.payload as unknown as {id:number;error?:string;value:any};
				const callback=pending.get(result.id);if(!callback)return;pending.delete(result.id);if(result.error)callback.reject(Error(result.error));else callback.resolve(result.value);},
			dispose(){dead=true;for(const callback of pending.values())callback.reject(Error('Screenshooter closed'));pending.clear();}
		};
	}
};
