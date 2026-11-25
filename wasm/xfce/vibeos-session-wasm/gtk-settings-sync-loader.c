/* vibeOS: the GTK module xfsettingsd-gtk-settings-sync for every GTK program
 * of the session (docs/VIBEOS_SESSION.md, "Live settings").
 *
 * On X11, xfsettingsd owns the XSETTINGS selection and every GTK program
 * reads the xsettings channel from it. GDK's Broadway backend has no
 * XSETTINGS, so xfce4-settings' Wayland answer applies: its GTK module
 * xfsettingsd/gtk-settings-module.c, loaded through GTK_MODULES, reads the
 * channel from xfconfd and sets each GtkSettings property, then follows
 * "property-changed". The session page sets GTK_MODULES for every program
 * (vibeos-session.mjs), so a theme, icon theme or font chosen in Appearance
 * reaches the panel, xfdesktop, Thunar and the rest while they run.
 *
 * GTK loads the module with g_module_open () on
 * /usr/lib/gtk-3.0/modules/libxfsettingsd-gtk-settings-sync.so, a text
 * descriptor in the session's root file system
 * (build-xfce-settings-wasm.sh). There is no dynamic loader on wasm32: the
 * module is linked into the program with its entry points renamed, and the
 * link wraps dlopen (), __dlsym () and dlclose () with the functions below.
 * They answer for that descriptor and pass everything else to the dlopen ()
 * the program already has (self-dlfcn.c, thunarx-module-dlfcn.c,
 * mousepad-dlfcn.c or gtk-module-dlfcn.c), so no program's own loader
 * changes. Anything that is not the descriptor fails or loads exactly as
 * before.
 */
#include <dlfcn.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

#define VIBEOS_LINKED_MODULE_MAGIC "#!vibeos-linked-gtk-module"
#define MODULE_FILE "libxfsettingsd-gtk-settings-sync.so"

/* upstream xfce4-settings xfsettingsd/gtk-settings-module.c, compiled with
 * its entry points renamed (build-xfce-settings-wasm.sh step 4) */
void xfsettingsd_gtk_settings_sync_gtk_module_init (int *argc, char ***argv);
const char *xfsettingsd_gtk_settings_sync_g_module_check_init (void *module);

void *__real_dlopen (const char *file, int flags);
void *__real___dlsym (void *restrict handle, const char *restrict name, void *restrict ra);
int __real_dlclose (void *handle);
void __dl_seterr (const char *, ...);

static const char module_handle = 0;

static int
is_module_file (const char *file)
{
	const char *base = strrchr (file, '/');
	char line[64];
	FILE *f;
	int magic;

	base = base != NULL ? base + 1 : file;
	if (strcmp (base, MODULE_FILE) != 0)
		return 0;
	f = fopen (file, "r");
	if (f == NULL)
		return 0;
	magic = fgets (line, sizeof (line), f) != NULL
		&& strncmp (line, VIBEOS_LINKED_MODULE_MAGIC, strlen (VIBEOS_LINKED_MODULE_MAGIC)) == 0;
	fclose (f);
	return magic;
}

void *
__wrap_dlopen (const char *file, int flags)
{
	if (file != NULL && is_module_file (file))
		return (void *) &module_handle;
	return __real_dlopen (file, flags);
}

void *
__wrap___dlsym (void *restrict handle, const char *restrict name, void *restrict ra)
{
	if (handle != (void *) &module_handle)
		return __real___dlsym (handle, name, ra);
	if (strcmp (name, "gtk_module_init") == 0)
		return (void *) xfsettingsd_gtk_settings_sync_gtk_module_init;
	if (strcmp (name, "g_module_check_init") == 0)
		return (void *) xfsettingsd_gtk_settings_sync_g_module_check_init;
	__dl_seterr ("undefined symbol: %s", name);
	return NULL;
}

int
__wrap_dlclose (void *handle)
{
	/* the module makes itself resident (g_module_make_resident ()), and a
	 * linked module has nothing to unload */
	if (handle == (void *) &module_handle)
		return 0;
	return __real_dlclose (handle);
}
