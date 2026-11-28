// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/icon-size.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The IconSize setting class lives in settings.ts with the other settings,
// because its set () stores through the same Settings channel.
export enum IconSizeValue { None=-1, Smallest, Smaller, Small, Normal, Large, Larger, Largest }

// IconSize::get_size
export function iconSizeGetSize(size:number):number{
	switch(size){
		case IconSizeValue.None: return 1;
		case IconSizeValue.Smallest: return 16;
		case IconSizeValue.Smaller: return 24;
		case IconSizeValue.Small: return 32;
		case IconSizeValue.Normal: return 48;
		case IconSizeValue.Large: return 64;
		case IconSizeValue.Larger: return 96;
		case IconSizeValue.Largest: return 128;
		default: return 0;
	}
}

// IconSize::get_strings, indexed by size + 1 in the settings dialog combos
export function iconSizeGetStrings():string[]{
	return ['None','Very Small','Smaller','Small','Normal','Large','Larger','Very Large'];
}
