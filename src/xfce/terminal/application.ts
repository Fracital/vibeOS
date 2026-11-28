// The single-window settings record of the earlier c99590fe launch path.
// Its code moved to main.ts, app.ts and screen.ts (bcc92696); only this
// type stays, because terminal.view.ts still imports it until that entry
// is rewritten against protocol.ts. Delete the file with that import.
// SPDX-License-Identifier: GPL-2.0-or-later
export interface ScreenSettings {
	font:string; columns:number; rows:number; foreground:string; background:string; palette:string;
	boldIsBright:boolean; allowBold:boolean; cursorBlink:boolean; cursorShape:'block'|'ibeam'|'underline';
	scrollback:number; scrollOnOutput:boolean; scrollOnKey:boolean; widthScale:number; heightScale:number;
	menubar:boolean; toolbar:boolean; scrollbar:number; overlay:boolean; hold:boolean;
	title:string; maximized:boolean; fullscreen:boolean;
}
