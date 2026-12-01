// GTK 3.24.53 gtk/gtkmain.c gtk_get_option_group and gdk/gdk.c gdk_args,
// as gtk_application_local_command_line (gtk/gtkapplication.c:376) adds them
// to every GtkApplication: the "GTK+ Options" group of --help-all and
// --help-gtk, and --display in the main group. The wasm GTK is built with
// G_ENABLE_DEBUG, so the debug flag options are listed too.
// LGPL-2.1-or-later; see the GTK sources under .parity/xfce-gtk3-build.
import {G_OPTION_ARG_CALLBACK,G_OPTION_ARG_NONE,G_OPTION_ARG_STRING,G_OPTION_FLAG_IN_MAIN,g_option_group_add_entries,g_option_group_new,type GOptionBox,type GOptionEntry,type GOptionGroup} from './goption';
import {g_application_add_option_group,type GApplicationOptions} from './gapplicationOptions';

// What the callbacks record. Broadway has one display, a WM class and the
// debug flags have no effect in the port, so the values are only kept.
export interface GtkOptionValues {
	display:GOptionBox<string|null>;
	gFatalWarnings:GOptionBox<boolean>;
	set:Record<string,string>;
}

// gtk_get_option_group (FALSE)
export function gtk_get_option_group(values:GtkOptionValues={display:{value:null},gFatalWarnings:{value:false},set:{}}):GOptionGroup{
	const group=g_option_group_new('gtk','GTK+ Options','Show GTK+ Options',null,null);
	// gdk_arg_class_cb, gdk_arg_name_cb, the debug callbacks and
	// gtk_arg_module_cb accept any value
	const record=(name:string,value:string|null)=>{values.set[name]=value??'';return true;};
	const callback=(longName:string,description:string,argDescription:string,flags=0):GOptionEntry=>({longName,shortName:'',flags,arg:G_OPTION_ARG_CALLBACK,argData:record,description,argDescription});
	// gdk_add_option_entries
	g_option_group_add_entries(group,[
		callback('class','Program class as used by the window manager','CLASS'),
		callback('name','Program name as used by the window manager','NAME'),
		{longName:'display',shortName:'',flags:G_OPTION_FLAG_IN_MAIN,arg:G_OPTION_ARG_STRING,argData:values.display,description:'X display to use',argDescription:'DISPLAY'},
		callback('gdk-debug','GDK debugging flags to set','FLAGS'),
		callback('gdk-no-debug','GDK debugging flags to unset','FLAGS'),
	]);
	g_option_group_add_entries(group,[
		callback('gtk-module','Load additional GTK+ modules','MODULES'),
		{longName:'g-fatal-warnings',shortName:'',flags:0,arg:G_OPTION_ARG_NONE,argData:values.gFatalWarnings,description:'Make all warnings fatal',argDescription:null},
		callback('gtk-debug','GTK+ debugging flags to set','FLAGS'),
		callback('gtk-no-debug','GTK+ debugging flags to unset','FLAGS'),
	]);
	return group;
}

// gtk_application_local_command_line
export function gtk_application_add_gtk_option_group(options:GApplicationOptions,values?:GtkOptionValues):void{
	g_application_add_option_group(options,gtk_get_option_group(values));
}
