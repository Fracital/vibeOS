// xfce4-whiskermenu-plugin 2.10.1: the arithmetic and ordering decisions of
// window.cpp (center_window, move_window, set_size, update_layout),
// resizer.cpp (the edge deltas) and plugin.cpp (size_changed), without
// widgets, so the view applies them and the tests check them.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
import {ProfileShape} from './settings.ts';

export interface Rectangle {x:number;y:number;width:number;height:number}
const clamp=(value:number,min:number,max:number)=>Math.min(Math.max(value,min),max);

// Window::center_window
export function centerWindow(geometry:Rectangle,monitor:Rectangle):void{
	geometry.x=Math.trunc((monitor.width-geometry.width)/2);
	geometry.y=Math.trunc((monitor.height-geometry.height)/2);
}
// Window::move_window: prevent window from leaving screen
export function moveWindow(geometry:Rectangle,monitor:Rectangle):void{
	geometry.x=clamp(geometry.x,monitor.x,monitor.x+monitor.width-geometry.width);
	geometry.y=clamp(geometry.y,monitor.y,monitor.y+monitor.height-geometry.height);
}
// Window::set_size: true when the size changed
export function setSize(geometry:Rectangle,monitor:Rectangle,width:number,height:number):boolean{
	width=clamp(width,10,monitor.width);
	height=clamp(height,10,monitor.height);
	if(geometry.width===width&&geometry.height===height)return false;
	geometry.width=width;
	geometry.height=height;
	return true;
}

// Resizer::Edge and the deltas its constructor assigns
export enum Edge { TopLeft=0, Top, TopRight, Left, Right, BottomLeft, Bottom, BottomRight }
export interface ResizerDeltas {x:number;y:number;width:number;height:number;cursor:string}
export function resizerDeltas(edge:Edge):ResizerDeltas{
	switch(edge){
		case Edge.BottomLeft:return {x:1,y:0,width:-1,height:1,cursor:'nesw-resize'};
		case Edge.Bottom:return {x:0,y:0,width:0,height:1,cursor:'ns-resize'};
		case Edge.BottomRight:return {x:0,y:0,width:1,height:1,cursor:'nwse-resize'};
		case Edge.Left:return {x:1,y:0,width:-1,height:0,cursor:'ew-resize'};
		case Edge.Right:return {x:0,y:0,width:1,height:0,cursor:'ew-resize'};
		case Edge.TopLeft:return {x:1,y:1,width:-1,height:-1,cursor:'nwse-resize'};
		case Edge.Top:return {x:0,y:1,width:0,height:-1,cursor:'ns-resize'};
		default:return {x:0,y:1,width:1,height:-1,cursor:'nesw-resize'};
	}
}

export interface LayoutFlags {ltr:boolean;categoriesHorizontal:boolean;categoriesAlternate:boolean;searchAlternate:boolean;commandsAlternate:boolean;profileAlternate:boolean;profileShape:number;categoryShowName:boolean}
export type TitlePart='picture'|'username'|'commands';
export type VboxPart='title'|'search'|'contents';
export interface LayoutPlan {
	// the commands box sits in the search box, first when commandsFirst
	commandsInSearch:boolean;commandsFirst:boolean;
	categoriesHorizontal:boolean;
	profileVisible:boolean;titleVisible:boolean;
	usernameAlign:'start'|'end';
	// title box positions, and the command buttons in reverse
	titleOrder:Partial<Record<TitlePart,number>>;commandsReversed:boolean;
	categoriesClass:'left'|'right'|'top'|'bottom';
	columnSpacing:number;rowSpacing:number;
	// the launcher pages left of the sidebar, and the commands spacer first
	panelsFirst:boolean;spacerFirst:boolean;
	// the horizontal categories box above (row 0) or below (row 1) the pages
	categoriesRow:0|1;
	vboxOrder:VboxPart[];
	sizeGroup:boolean;
}
// Window::update_layout
export function updateLayout(f:LayoutFlags):LayoutPlan{
	let commandsFirst=false;
	if(f.commandsAlternate){
		if(!f.categoriesHorizontal){if(f.ltr===f.categoriesAlternate)commandsFirst=true;}
		else if(!f.ltr)commandsFirst=true;
	}
	const profileVisible=f.profileShape!==ProfileShape.ProfileHidden;
	let usernameAlign:'start'|'end',titleOrder:LayoutPlan['titleOrder'],commandsReversed:boolean;
	if(f.ltr&&f.commandsAlternate){usernameAlign='start';titleOrder={picture:0,username:1};commandsReversed=false;}
	else if(f.commandsAlternate){usernameAlign='end';titleOrder={picture:1,username:0};commandsReversed=true;}
	else if(f.ltr){usernameAlign='start';titleOrder={picture:0,username:1,commands:2};commandsReversed=false;}
	else{usernameAlign='end';titleOrder={picture:2,username:1,commands:0};commandsReversed=true;}
	let vboxOrder:VboxPart[];
	if(f.searchAlternate&&f.profileAlternate)vboxOrder=['contents','search','title'];
	else if(f.profileAlternate)vboxOrder=['search','contents','title'];
	else if(f.searchAlternate)vboxOrder=['title','contents','search'];
	else vboxOrder=['title','search','contents'];
	const categoryShowName=f.categoryShowName&&!f.categoriesHorizontal;
	return {
		commandsInSearch:f.commandsAlternate,commandsFirst,categoriesHorizontal:f.categoriesHorizontal,
		profileVisible,titleVisible:profileVisible||!f.categoriesAlternate,
		usernameAlign,titleOrder,commandsReversed,
		categoriesClass:f.categoriesHorizontal?(f.categoriesAlternate?'bottom':'top'):(f.ltr===f.categoriesAlternate?'left':'right'),
		columnSpacing:f.categoriesHorizontal?0:6,rowSpacing:f.categoriesHorizontal?6:0,
		panelsFirst:f.ltr!==f.categoriesAlternate,spacerFirst:f.ltr!==f.categoriesAlternate,
		categoriesRow:f.categoriesAlternate?1:0,
		vboxOrder,sizeGroup:f.commandsAlternate&&categoryShowName,
	};
}

export interface ButtonFlags {titleVisible:boolean;iconVisible:boolean;singleRow:boolean}
export interface ButtonLayout {
	iconExpand:boolean;pixelSize:number;
	// the square size request, or -1
	square:number;small:boolean;labelExpand:boolean;
	orientation:'horizontal'|'vertical';
	// gdk_pixbuf_new_from_file_at_size bounds of a file icon
	fileWidth:number;fileHeight:number;
}
// Plugin::size_changed; mode is XfcePanelPluginMode (0 horizontal, 1 vertical, 2 deskbar)
export function buttonLayout(f:ButtonFlags,size:number,nrows:number,panelIconSize:number,mode:number,labelWidth:number,scale=1):ButtonLayout{
	const panelOrientation=mode===0?'horizontal':'vertical';
	let orientation:'horizontal'|'vertical'=panelOrientation;
	// make icon expand to fill button if title is not visible
	const iconExpand=!f.titleVisible;
	// resize icon
	if(f.singleRow)size=Math.trunc(size/nrows);
	let iconSize=panelIconSize;
	if(!f.singleRow)iconSize*=nrows;
	let fileWidth=iconSize*scale,fileHeight=iconSize*scale;
	if(mode===0)fileWidth*=6;else fileHeight*=6;
	// make panel button square only if single row and title hidden
	const square=!f.titleVisible&&(f.singleRow||nrows===1)?size:-1;
	let small:boolean;
	// use single panel row if requested and title hidden
	if(f.titleVisible||!f.singleRow){
		small=false;
		// put title next to icon if panel is wide enough
		if(mode===2&&f.titleVisible&&f.iconVisible&&labelWidth<=size-iconSize-4)orientation='horizontal';
	}else small=true;
	// fix alignment in deskbar mode
	const labelExpand=!(panelOrientation==='vertical'&&orientation==='horizontal');
	return {iconExpand,pixelSize:iconSize,square,small,labelExpand,orientation,fileWidth,fileHeight};
}

// Plugin::show_menu: CLAMP (position, PositionAtButton, PositionAtCenter)
export const clampPosition=(position:number)=>clamp(Math.trunc(position),0,2);
// Plugin::remote_event: a popup within 1/4 second of a focus-out hide is ignored
export function remoteEventIgnored(hideTime:number,now:number):boolean{
	return hideTime!==0&&now-hideTime<250;
}
