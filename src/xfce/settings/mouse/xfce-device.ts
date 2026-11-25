// xfce4-settings/dialogs/mouse-settings/xfce-device.c, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2026 Brian Tarricone. GPL-2.0-or-later.
// Device property encoding only. X11/Wayland device subclasses and the real
// capability/effect adapter are not ported. Never enumerate fictitious devices.
import type { XfconfChannel } from '../../../vgtk/platform';

export function xfceDeviceMakeXfconfName(name:string):string{
	return name.replace(/ /g,'_').replace(/[^a-zA-Z0-9_-]/g,'');
}
export type ScrollMethod='none'|'two-finger'|'edge'|'button'|'circular';
export type ClickMethod='none'|'button-areas'|'clickfinger';
export type Rotation=0|90|180|270;
export type Reflection='0'|'X'|'Y'|'XY';

export class XfceDevice {
	readonly xfconfName:string;
	constructor(name:string,private readonly channel:XfconfChannel,private readonly hasCustomSlot:boolean){
		this.xfconfName=xfceDeviceMakeXfconfName(name);
		if(!this.xfconfName)throw Error('Empty device name');
	}
	private prop(property:string):string{return '/'+this.xfconfName+property;}
	private libinputProp(property:string):string{return this.prop('/Properties/'+property.replace(/ /g,'_'));}
	async setEnabled(enabled:boolean){await this.channel.setProperty(this.prop('/Properties/Device_Enabled'),Number(enabled),'i');}
	async setAcceleration(acceleration:number){
		const prop=this.prop('/Acceleration');
		if(await this.channel.getProperty<number>(prop,-1)!==acceleration)await this.channel.setProperty(prop,acceleration,'d');
	}
	async setAccelProfile(adaptive:boolean){
		const value=[Number(adaptive),Number(!adaptive)];
		if(this.hasCustomSlot)value.push(0);
		await this.channel.setProperty(this.libinputProp('libinput Accel Profile Enabled'),value,'av');
	}
	async setNaturalScroll(natural:boolean){
		const prop=this.prop('/ReverseScrolling');
		if(await this.channel.getProperty<boolean>(prop,false)!==natural)await this.channel.setProperty(prop,natural,'b');
	}
	async setLeftHanded(left:boolean){
		const prop=this.prop('/RightHanded'),right=!left;
		if(!await this.channel.hasProperty(prop)||await this.channel.getProperty<boolean>(prop,true)!==right)await this.channel.setProperty(prop,right,'b');
	}
	async setTap(tap:boolean){await this.channel.setProperty(this.libinputProp('libinput Tapping Enabled'),Number(tap),'i');}
	async setScrollMethod(method:ScrollMethod){
		await this.channel.setProperty(this.libinputProp('libinput Scroll Method Enabled'),[Number(method==='two-finger'),Number(method==='edge'),Number(method==='button')],'av');
	}
	async setClickMethod(method:ClickMethod){
		await this.channel.setProperty(this.libinputProp('libinput Click Method Enabled'),[Number(method==='button-areas'),Number(method==='clickfinger')],'av');
	}
	async setTabletRotation(rotation:Rotation){
		await this.channel.setProperty(this.prop('/Properties/Wacom_Rotation'),({0:0,90:1,180:3,270:2})[rotation],'i');
	}
	async setTouchscreenRotation(rotation:Rotation){await this.channel.setProperty(this.prop('/Rotation'),rotation,'i');}
	async setTouchscreenReflection(reflection:Reflection){await this.channel.setProperty(this.prop('/Reflection'),reflection,'s');}
	async setAssignedMonitor(edid:string|null){
		if(edid!==null)await this.channel.setProperty(this.prop('/AssignedMonitor'),edid,'s');
		else await this.channel.resetProperty(this.prop('/AssignedMonitor'),false);
	}
	async setDwt(dwt:boolean){await this.channel.setProperty(this.libinputProp('libinput Disable While Typing Enabled'),Number(dwt),'i');}
}
