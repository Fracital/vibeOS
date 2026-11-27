// GtkSourceView 4.8.4, gtksourceview/gtksourcesearchsettings.c.
// Copyright (C) 2013 Sebastien Wilmet
// SPDX-License-Identifier: LGPL-2.1-or-later
// GType registration/finalize/property dispatch replaced by vgtk GObject.
import {GObject} from '../../../vgtk/object';

export class GtkSourceSearchSettings extends GObject {
	constructor(properties:Record<string,unknown>={}) {
		super({'search-text':null,'case-sensitive':false,'at-word-boundaries':false,'wrap-around':false,'regex-enabled':false,...properties});
		this.setSearchText(this.getProperty('search-text'));
	}
	override setProperty(name:string,value:unknown):void {
		if (name==='search-text') {
			if (value!==null&&typeof value!=='string') throw Error('Invalid search text');
			// GLib receives a nul-terminated UTF-8 string.
			value=typeof value==='string'?(value.split('\0',1)[0]||null):null;
		}
		if (['case-sensitive','at-word-boundaries','wrap-around','regex-enabled'].includes(name)) value=Boolean(value);
		super.setProperty(name,value);
	}
	setSearchText(searchText:string|null):void { this.setProperty('search-text',searchText); }
	getSearchText():string|null { return this.getProperty('search-text'); }
	setCaseSensitive(value:boolean):void { this.setProperty('case-sensitive',value); }
	getCaseSensitive():boolean { return this.getProperty('case-sensitive'); }
	setAtWordBoundaries(value:boolean):void { this.setProperty('at-word-boundaries',value); }
	getAtWordBoundaries():boolean { return this.getProperty('at-word-boundaries'); }
	setWrapAround(value:boolean):void { this.setProperty('wrap-around',value); }
	getWrapAround():boolean { return this.getProperty('wrap-around'); }
	setRegexEnabled(value:boolean):void { this.setProperty('regex-enabled',value); }
	getRegexEnabled():boolean { return this.getProperty('regex-enabled'); }
}
