// xfce4-screenshooter 1.11.1, lib/screenshooter-capture.c.
// Copyright (c) 2024 Andre Miranda. GPL-2.0-or-later.
import { Region } from './screenshooter-global.ts';
import { captureRectangleScreenshot,type Rectangle } from './screenshooter-region.ts';
export interface CaptureHost {
	width:number;height:number;
	selectRegion():Promise<Rectangle|null>;
	fullscreen(showMouse:boolean):Promise<Uint8Array>;
	window(showMouse:boolean,showBorder:boolean):Promise<Uint8Array|null>;
	region(rect:Rectangle,showMouse:boolean):Promise<Uint8Array>;
	sleep(ms:number):Promise<void>;
}
export async function screenshooterCaptureScreenshot(region:Region,delay:number,showMouse:boolean,showBorder:boolean,host:CaptureHost):Promise<Uint8Array|null>{
	switch(region){
		case Region.Fullscreen:return host.fullscreen(showMouse);
		case Region.ActiveWindow:return host.window(showMouse,showBorder);
		case Region.Select:{
			const selected=await host.selectRegion();
			if(!selected)return null;
			return captureRectangleScreenshot(selected,host.width,host.height,delay,showMouse,ms=>host.sleep(ms),(rect,mouse)=>host.region(rect,mouse));
		}
		default:return null;
	}
}
