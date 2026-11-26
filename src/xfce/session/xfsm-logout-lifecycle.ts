// xfsm-logout-dialog.c:518-815, f6e8535b. GDK root backing is
// distinct from a composed desktop capture. Host supplies actual pixels.
import type { FileSystem } from '../../vgtk/platform/types';
import type { NativeViewOptions } from '../../vgtk/platform/nativePorts';
import { sessionFileName } from './xfsm-session-store.ts';

export interface RootScreenshot {
	width:number;
	height:number;
	rgba:Uint8Array;
	displayName:string;
}
export interface LogoutLifecycleHost {
	tryGrabLogoutKeyboard?(target:'hidden'|'view'):Promise<(()=>void|Promise<void>)|undefined>;
	captureRootWindow?():Promise<RootScreenshot|undefined>;
	encodeScaledRootPng?(image:RootScreenshot,width:number,height:number):Promise<Uint8Array>;
	openView(options:NativeViewOptions & {decorated?:boolean;keepAbove?:boolean}):Promise<unknown>;
	closeView():Promise<void>;
}
export function thumbnailDimensions(width:number,height:number):[number,number]{
	if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0)throw Error('Invalid root image dimensions');
	// rint (ties-to-even), not Math.round.
	const rint=(n:number)=>Math.floor(n)+(n%1>0.5||(n%1===0.5&&Math.floor(n)%2===1)?1:0);
	return width>=height?[256,Math.max(1,rint(height*256/width))]:[Math.max(1,rint(width*256/height)),256];
}
export async function captureLogoutScreenshot(host:LogoutLifecycleHost):Promise<RootScreenshot|undefined>{
	if(!host.captureRootWindow)throw Error('Native logout requires GDK root backing capture');
	const shot=await host.captureRootWindow();
	if(!shot)return;
	thumbnailDimensions(shot.width,shot.height);
	if(shot.rgba.length!==shot.width*shot.height*4)throw Error('Invalid root RGBA buffer');
	return {...shot,rgba:shot.rgba.slice()};
}
export async function saveLogoutScreenshot(host:LogoutLifecycleHost,fs:Pick<FileSystem,'mkdir'|'writeFileAtomic'>,
	env:Readonly<Record<string,string>>,name:string,image:RootScreenshot):Promise<void>{
	if(!host.encodeScaledRootPng)throw Error('Native logout requires shared pixbuf scaling and PNG encoding');
	const [width,height]=thumbnailDimensions(image.width,image.height);
	const base=sessionFileName(env,image.displayName).replace(/\/xfce4-session-([^/]+)$/,'/thumbs-$1');
	const path=base+'/'+name+'.png';
	const bytes=await host.encodeScaledRootPng(image,width,height);
	await fs.mkdir(path.slice(0,path.lastIndexOf('/')),true);
	await fs.writeFileAtomic(path,bytes);
}

export class LogoutLifecycle {
	private showing=false;
	private closing=false;
	private opening?:Promise<boolean>;
	private generation=0;
	private release?:()=>void|Promise<void>;
	private screenshot?:RootScreenshot;
	private readonly host:LogoutLifecycleHost;
	private readonly warn:(message:string)=>void;
	private readonly sleep:(ms:number)=>Promise<void>;
	constructor(host:LogoutLifecycleHost,warn:(message:string)=>void,sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))){
		this.host=host;this.warn=warn;this.sleep=sleep;
	}
	get active():boolean{return this.showing||this.closing;}
	async open(accessibility:boolean,showScreenshots:boolean):Promise<boolean>{
		if(this.active)return false;
		this.showing=true;
		const generation=++this.generation;
		const current=()=>this.showing&&generation===this.generation;
		const opening=this.map(accessibility,showScreenshots,current);
		this.opening=opening;
		try{return await opening;}
		catch(error){
			if(current())await this.close(false);
			throw error;
		}finally{
			if(this.opening===opening)this.opening=undefined;
		}
	}
	// xfsm_logout_dialog_grab_callback: the page host maps the hidden
	// probe or real view before attempting the WM keyboard grab.
	private async map(accessibility:boolean,showScreenshots:boolean,current:()=>boolean):Promise<boolean>{
		if(!accessibility){
			if(!this.host.tryGrabLogoutKeyboard)this.warn('Native logout requires keyboard grab host');
			else{
				let grabbed=false;
				// The C loop tries 41 times, with 40 sleeps of 50ms.
				for(let i=0;i<=40&&current();i++){
					const release=await this.host.tryGrabLogoutKeyboard('hidden');
					if(release){await release();grabbed=true;break;}
					if(i<40&&current())await this.sleep(50);
				}
				if(!grabbed&&current())this.warn('Failed to grab the keyboard for logout window');
			}
			if(!current())return false;
			if(showScreenshots){
				try{const shot=await captureLogoutScreenshot(this.host);if(current())this.screenshot=shot;}
				catch(error){this.warn(String(error));}
			}
		}
		if(!current())return false;
		await this.host.openView({title:'Log Out',modal:true,resizable:false,kind:accessibility?'window':'popup',...(accessibility?{decorated:false,keepAbove:true}:{})});
		if(!current())return false;
		// xfsm_logout_dialog_run: acquire on the mapped view, warn and
		// continue on contention, then release before the dialog is hidden.
		if(!accessibility&&this.host.tryGrabLogoutKeyboard){
			const release=await this.host.tryGrabLogoutKeyboard('view');
			if(!current()){await release?.();return false;}
			this.release=release;
			if(!release)this.warn('Failed to grab the keyboard for logout window');
		}
		return true;
	}
	async close(confirmed:boolean,wmClosed=false):Promise<RootScreenshot|undefined>{
		if(!this.showing||this.closing)return;
		this.closing=true;
		this.showing=false;this.generation++;
		try{
			// A close racing a mapped-view RPC must not leave a late grab
			// or a newly mounted popup behind. Keep the singleton occupied
			// until the opening operation has returned its token.
			await this.opening?.catch(()=>{});
			const release=this.release,shot=this.screenshot;
			this.release=undefined;this.screenshot=undefined;
			try{await release?.();}finally{if(!wmClosed)await this.host.closeView();}
			return confirmed?shot:undefined;
		}finally{this.closing=false;}
	}
}
