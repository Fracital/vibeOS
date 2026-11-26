// Page view only. The shell worker owns options, guest filesystem and actions.
import type { ViewContext,ViewProgram,ProgramMessage,CloneValue } from '../../vgtk/shell';
import { GtkDialog,GtkMessageDialog } from '../../vgtk';
import { getWmHost } from '../../dom/wmHost';
import { clipboardStore,staticSelection } from '../../dom/clipboardStore';
import { clipboardPage } from '../../dom/clipboardPage';
import { screenshotDocument,cropScreenshot,screenshotPng } from '../../dom/screenshotSnapshot';
import { screenshooterCaptureScreenshot,activeCaptureRectangle } from './screenshooter-capture';
import { getRectangleScreenshotComposited,type Rectangle } from './screenshooter-region';
import { screenshooterRegionDialogNew,screenshooterActionsDialogNew,screenshooterPreferenceDialogRun,Response,type Application,type CustomAction } from './screenshooter-dialogs';
import type { ScreenshotData,Region } from './screenshooter-global';
type Data = Omit<ScreenshotData,'finalizeCallback'>;
interface Request {id:number;args:any[]}
const nextFrame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function thumbnailURL(png:Uint8Array):Promise<string>{
	return new Promise((resolve,reject)=>{
		const image=new Image(),url=URL.createObjectURL(new Blob([png.slice().buffer],{type:'image/png'}));
		image.onload=()=>{
			try{
				const canvas=document.createElement('canvas');
				if(image.naturalWidth>=image.naturalHeight){canvas.width=200;canvas.height=Math.floor(200*image.naturalHeight/image.naturalWidth);}
				else{canvas.height=125;canvas.width=Math.floor(125*image.naturalWidth/image.naturalHeight);}
				canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
				resolve(canvas.toDataURL('image/png'));
			}catch(error){reject(error);}finally{URL.revokeObjectURL(url);}
		};
		image.onerror=()=>{URL.revokeObjectURL(url);reject(Error('Unable to decode screenshot'));};image.src=url;
	});
}
export function createView(context:ViewContext):ViewProgram{
	const abort=new AbortController();
	const active=new Set<GtkDialog>();
	const mount=(dialog:GtkDialog)=>{
		if(!context.mountTransient)throw Error('Native WM transient host missing');
		active.add(dialog);
		const unmount=context.mountTransient(dialog);
		dialog.connect('destroy',()=>active.delete(dialog));
		dialog.present();
		return ()=>{active.delete(dialog);unmount();};
	};
	function dialogResponse(dialog:GtkDialog):Promise<number>{
		return new Promise(resolve=>{
			const unmount=mount(dialog);
			dialog.connect('response',(_sender,response:number)=>{
				unmount();dialog.destroy();resolve(response);
			});
			abort.signal.addEventListener('abort',()=>{unmount();dialog.destroy();resolve(Response.Cancel);},{once:true});
		});
	}
	async function regionDialog(sd:Data,actions:CustomAction[],icons:Record<string,string>){
		const dialog=screenshooterRegionDialogNew(sd as ScreenshotData);
		return new Promise<{response:number;data:Data;actions:CustomAction[]}>(resolve=>{
			const unmount=mount(dialog);
			let done=false;
			const finish=(response:number)=>{
				if(done)return;done=true;unmount();dialog.destroy();resolve({response,data:sd,actions});
			};
			dialog.connect('response',async(_sender,response:number)=>{
				if(response===Response.Preferences){
					actions=await screenshooterPreferenceDialogRun(actions,mount,icons);
					// Persist on preferences response, not when the parent eventually closes.
					context.send('preferences-saved',actions as unknown as CloneValue);
					return;
				}
				finish(response);
			});
			dialog.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
				if(event.key==='F1'){finish(Response.Help);return true;}return false;
			});
			abort.signal.addEventListener('abort',()=>finish(Response.Cancel),{once:true});
		});
	}
	async function actionsDialog(sd:Data,apps:Application[],actions:CustomAction[]){
		if(!sd.screenshot)throw Error('Missing screenshot');
		const preview=await thumbnailURL(sd.screenshot);
		const dialog=screenshooterActionsDialogNew(sd as ScreenshotData,apps,actions,preview,true);
		const response=await dialogResponse(dialog);
		return {response,data:sd};
	}
	async function capture(region:Region,delay:number,showMouse:boolean,showBorder:boolean){
		const root=document.getElementById('vibeos-root'),wm=getWmHost();
		if(!root||!wm)throw Error('Desktop capture host missing');
		const bounds=root.getBoundingClientRect(),scale=window.devicePixelRatio||1;
		const selectRegion=async()=>{
			const monitor=context.display?.activeMonitor();
			if(!context.keyboardGrab||!context.display||!monitor)throw Error('WM keyboard and display popup grab required for region capture');
			const overlay=document.createElement('div');
			Object.assign(overlay.style,{position:'absolute',inset:'0',pointerEvents:'auto'});
			const unmount=context.display.mountPopup(context.id+':region',overlay,monitor);
			try{return await getRectangleScreenshotComposited(overlay,context.keyboardGrab,abort.signal);}
			finally{unmount();}
		};
		async function screen(rect:Rectangle,mouse:boolean){
			if(abort.signal.aborted)throw Error('Capture cancelled');
			if(mouse)throw Error('Display Worker pointer image and hotspot API not yet supplied');
			await nextFrame();
			const {canvas,limitations}=await screenshotDocument(document,scale);
			if(limitations.length)console.warn('Screenshooter snapshot limitations:',limitations.join('; '));
			return screenshotPng(cropScreenshot(canvas,{x:bounds.x+rect.x,y:bounds.y+rect.y,width:rect.width,height:rect.height},scale));
		}
		return screenshooterCaptureScreenshot(region,delay,showMouse,showBorder,{
			width:Math.floor(bounds.width),height:Math.floor(bounds.height),
			selectRegion,
			fullscreen:mouse=>screen({x:0,y:0,width:Math.floor(bounds.width),height:Math.floor(bounds.height)},mouse),
			window:async(mouse,border)=>{
				const active=wm.windows.list().find(w=>w.active);
				const element=active?Array.from(root.querySelectorAll<HTMLElement>('[data-window-id]')).find(el=>el.dataset.windowId===active.id):undefined;
				const target=element?(border?element:element.querySelector<HTMLElement>('.vo-window-content')??element):null;
				const r=activeCaptureRectangle(bounds,target?.getBoundingClientRect()??null);
				if(!r.width||!r.height)return null;
				return screen(r,mouse);
			},
			region:screen,
			sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))
		});
	}
	async function clipboard(png:Uint8Array){
		const claim=clipboardStore.claim('CLIPBOARD',staticSelection('gtk:native-screenshooter',Date.now(),new Map([['image/png',{type:'image/png',format:8,bytes:png}]])));
		await clipboardPage.exportClaim(claim);
	}
	async function message(title:string,detail:string){
		const dialog=new GtkMessageDialog({title:'Error',modal:true,'message-type':'error',buttons:'ok',text:title,'secondary-text':detail});
		await dialogResponse(dialog);
	}
	async function convert(png:Uint8Array,format:string):Promise<Uint8Array>{
		if(format==='png')return png;
		const bitmap=await createImageBitmap(new Blob([png.slice().buffer],{type:'image/png'}));
		try{
			const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
			const ctx=canvas.getContext('2d')!;ctx.drawImage(bitmap,0,0);
			if(format==='bmp'){
				const {width:w,height:h}=canvas,pixels=ctx.getImageData(0,0,w,h).data,stride=(w*3+3)&~3;
				const data=new Uint8Array(54+stride*h),v=new DataView(data.buffer);
				data.set([66,77]);v.setUint32(2,data.length,true);v.setUint32(10,54,true);v.setUint32(14,40,true);
				v.setInt32(18,w,true);v.setInt32(22,h,true);v.setUint16(26,1,true);v.setUint16(28,24,true);v.setUint32(34,stride*h,true);
				for(let y=0;y<h;y++)for(let x=0;x<w;x++){const from=((h-1-y)*w+x)*4,to=54+y*stride+x*3;data[to]=pixels[from+2];data[to+1]=pixels[from+1];data[to+2]=pixels[from];}
				return data;
			}
			const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('Image encoding failed')),'image/'+format,0.75));
			if(blob.type!=='image/'+format)throw Error('Unsupported image format '+format);
			return new Uint8Array(await blob.arrayBuffer());
		}finally{bitmap.close();}
	}
	async function dispatch(type:string,args:any[]):Promise<unknown>{
		switch(type){
			case 'region-dialog':return regionDialog(args[0],args[1],args[2]);
			case 'actions-dialog':return actionsDialog(args[0],args[1],args[2]);
			case 'capture':return capture(args[0],args[1],Boolean(args[2]),Boolean(args[3]));
			case 'clipboard':return clipboard(args[0]);
			case 'error':return message(args[0],args[1]);
			case 'encode':return convert(args[0],args[1]);
			case 'save-dialog':throw Error('GtkFileChooserDialog save/overwrite/extra widget API not yet available');
			default:throw Error('Unknown screenshooter view request '+type);
		}
	}
	return {
		receive(message:ProgramMessage){
			if(message.type==='finished'){context.requestClose();return;}
			const request=message.payload as unknown as Request;
			void dispatch(message.type,request.args).then(value=>context.send('result',{id:request.id,value:value as CloneValue}),error=>context.send('result',{id:request.id,error:String(error instanceof Error?error.message:error)}));
		},
		dispose(){abort.abort();for(const dialog of active)dialog.destroy();active.clear();}
	};
}
