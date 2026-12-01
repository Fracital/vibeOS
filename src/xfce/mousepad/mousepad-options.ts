// Mousepad 0.7.0 e9b6bebf, mousepad-application.c option_entries,
// mousepad_application_init (opening-mode) and
// mousepad_application_parse_encoding.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {ParseCommandLine} from '../../vgtk/platform/gapplication';
import {gOptionParser} from '../../vgtk/platform/gapplicationHost';
import {gtk_application_add_gtk_option_group} from '../../vgtk/platform/gtkOptions';
import {g_application_add_main_option,g_application_add_main_option_entries} from '../../vgtk/platform/gapplicationOptions';
import {G_OPTION_ARG_CALLBACK,G_OPTION_ARG_FILENAME_ARRAY,G_OPTION_ARG_INT,G_OPTION_ARG_NONE,G_OPTION_ARG_STRING,G_OPTION_FLAG_NONE,G_OPTION_FLAG_OPTIONAL_ARG,G_OPTION_REMAINING} from '../../vgtk/platform/goption';
import type {MousepadApplication} from './mousepad-application';

// MOUSEPAD_ENCODING_NONE
export const MOUSEPAD_ENCODING_NONE=0;
export interface MousepadEncodings {
	getDefault():number;
	find(charset:string):number;
	list():readonly string[];
}

export function mousepadOptionParser(app:MousepadApplication,encodings:MousepadEncodings|undefined):ParseCommandLine{
	let printed='';
	// mousepad_application_parse_encoding
	const parseEncoding=(_option:string,value:string|null)=>{
		let userSetEncoding=true;
		// we will redirect the user to the encoding dialog
		if(value===null)app.encoding=MOUSEPAD_ENCODING_NONE;
		else{
			app.encoding=encodings?.find(value)??MOUSEPAD_ENCODING_NONE;
			// fallback to default if charset was invalid
			if(app.encoding===MOUSEPAD_ENCODING_NONE){
				printed+="Invalid encoding '"+value+"': ignored\n";
				app.encoding=encodings?.getDefault()??MOUSEPAD_ENCODING_NONE;
				userSetEncoding=false;
			}
		}
		app.userSetEncoding=userSetEncoding;
		return true;
	};
	const entry=(longName:string,shortName:string,arg:number,description:string|null,argDescription:string|null=null,flags=G_OPTION_FLAG_NONE)=>({longName,shortName,flags,arg,argData:null,description,argDescription});
	const parse=gOptionParser(options=>{
		gtk_application_add_gtk_option_group(options);
		g_application_add_main_option(options,'opening-mode','o',G_OPTION_FLAG_NONE,G_OPTION_ARG_STRING,'File opening mode: "tab", "window" or "mixed" (open tabs in a new window)','MODE');
		g_application_add_main_option_entries(options,[
			{...entry('encoding','e',G_OPTION_ARG_CALLBACK,'Encoding to be used to open files (leave empty to open files in the encoding dialog)','ENCODING',G_OPTION_FLAG_OPTIONAL_ARG),argData:parseEncoding},
			entry('list-encodings','',G_OPTION_ARG_NONE,'Display a list of possible encodings to open files'),
			entry('line','l',G_OPTION_ARG_INT,'Line number the cursor to position to (LINE > 0 from top, LINE < 0 from bottom)','LINE'),
			entry('column','c',G_OPTION_ARG_INT,'Column number the cursor to position to (COLUMN >= 0 from start, COLUMN < 0 from end)','COLUMN'),
			entry('preferences','',G_OPTION_ARG_NONE,'Open the preferences dialog'),
			entry('disable-server','',G_OPTION_ARG_NONE,'Do not register with the D-BUS session message bus'),
			entry('quit','q',G_OPTION_ARG_NONE,'Quit a running Mousepad primary instance'),
			entry('version','v',G_OPTION_ARG_NONE,'Print version information and exit'),
			entry(G_OPTION_REMAINING,'',G_OPTION_ARG_FILENAME_ARRAY,null,'[FILES...]'),
		]);
	});
	return (gapp,argv)=>{
		printed='';
		// mousepad_application_init: g_set_prgname (MOUSEPAD_ID) names the program in --help
		const result=parse(gapp,argv.length?['org.xfce.mousepad',...argv.slice(1)]:argv);
		if('argv' in result&&argv.length)result.argv[0]=argv[0];
		// the callback's g_printerr comes before any later parse error
		return {...result,stderr:printed+result.stderr};
	};
}
