// A mapped GDK grab owner, not an OS keyboard grab. The WM provider
// suppresses its own shortcuts while leaving normal GTK events alone.
import type {DisplayHost} from '../display';
import type {Unsubscribe} from './types';
import {validateGeometryHints,type GtkWindowGeometryHints} from '../widgets/windowGeometry';
import {validateRootScreenshot} from '../theme/pixbufPng';
import type {RootScreenshot,RootWindowProvider} from './rootWindow';
export type {RootScreenshot,RootWindowProvider} from './rootWindow';

export type LogoutGrabTarget='hidden'|'view';
export interface LogoutKeyboardProvider {
	tryGrabLogoutKeyboard(target:HTMLElement):Unsubscribe|undefined;
}
export interface NativeWindowHints {
	decorated?:boolean;
	keepAbove?:boolean;
	geometryHints?:GtkWindowGeometryHints;
}
export async function captureRootBacking(provider:RootWindowProvider):Promise<RootScreenshot|undefined>{
	const image=await provider.captureRootWindow?.();if(!image)return;
	validateRootScreenshot(image);return {...image,rgba:new Uint8Array(image.rgba)};
}
export function nativeWindowHints(options:NativeWindowHints):NativeWindowHints{
	return {...(options.decorated!==undefined?{decorated:options.decorated}:{}),...(options.keepAbove!==undefined?{keepAbove:options.keepAbove}:{}),...(options.geometryHints!==undefined?{geometryHints:validateGeometryHints(options.geometryHints)}:{})};
}
export class LogoutKeyboardGrabs {
	private active?:{owner:string;token:number;release:Unsubscribe};
	private next=1;
	acquire(owner:string,target:LogoutGrabTarget,provider:Partial<LogoutKeyboardProvider>,display:DisplayHost,view?:HTMLElement):number|undefined{
		if(this.active||!provider.tryGrabLogoutKeyboard)return;
		let element=view,unmount:Unsubscribe|undefined;
		if(target==='hidden'){
			const monitor=display.activeMonitor();if(!monitor)return;
			element=document.createElement('div');
			element.setAttribute('aria-hidden','true');element.tabIndex=-1;
			Object.assign(element.style,{position:'absolute',left:'0',top:'0',width:'1px',height:'1px',opacity:'0',pointerEvents:'none'});
			unmount=display.mountPopup(owner+'-logout-keyboard-probe',element,monitor);
		}else if(target!=='view')throw Error('Invalid logout grab target');
		let off:Unsubscribe|undefined;
		try{
			if(!element?.isConnected||!element.getClientRects().length||getComputedStyle(element).visibility!=='visible')return;
			off=provider.tryGrabLogoutKeyboard(element);
			if(!off)return;
			const token=this.next++;
			const release=()=>{try{off!();}finally{unmount?.();}};
			this.active={owner,token,release};return token;
		}finally{if(!off)unmount?.();}
	}
	release(owner:string,token?:number):void{
		const active=this.active;if(!active||active.owner!==owner||(token!==undefined&&active.token!==token))return;
		this.active=undefined;active.release();
	}
	dispose():void{if(this.active)this.release(this.active.owner);}
}
