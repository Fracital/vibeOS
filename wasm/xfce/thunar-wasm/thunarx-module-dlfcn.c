/* vibeOS: dlopen ()/dlsym () for the statically linked Thunar program, which
 * also contains upstream thunarx plugins.
 *
 * This is wasm/xfce/self-dlsym/self-dlfcn.c (dlopen (NULL) and dlsym () on
 * the program itself, from the gen-self-symbols.py table) plus the thunarx
 * plugins that were linked INTO the program, in the way
 * wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c does it for GTK modules.
 *
 * Upstream thunarx loads plugins with its own loader: thunarx-provider-
 * factory.c lists every "*.so" in THUNARX_DIRECTORY (/usr/lib/thunarx-3),
 * thunarx-provider-module.c calls g_module_open () on the file and then
 * g_module_symbol () for "thunar_extension_initialize",
 * "thunar_extension_shutdown" and "thunar_extension_list_types". On wasm32
 * there is no dynamic loader, so each plugin is compiled into the program
 * with those three entry points renamed (-Dthunar_extension_initialize=
 * <prefix>_thunar_extension_initialize, see build-thunar-wasm.sh) and listed
 * in vibeos_linked_modules below. The plugin file in the plugin directory is
 * a text descriptor that says so (first line VIBEOS_LINKED_MODULE_MAGIC).
 * dlopen () of such a file returns that plugin's handle, and dlsym () on it
 * finds only that plugin's three entry points, as a real dlopen () of the
 * .so would; GModule's optional "g_module_check_init" and "g_module_unload"
 * are undefined, as they are in the upstream plugins.
 *
 * Nothing is pretended: a file that is not such a descriptor, or names a
 * plugin this program does not contain, fails like any shared object would
 * in a static WebAssembly program.
 */
#include <dlfcn.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define VIBEOS_LINKED_MODULE_MAGIC "#!vibeos-linked-thunarx-module"

struct vibeos_self_symbol {
	const char *name;
	void *address;
};

/* sorted by name (strcmp), from gen-self-symbols.py */
extern const struct vibeos_self_symbol vibeos_self_symbols[];
extern const size_t vibeos_self_symbols_count;

void __dl_seterr (const char *, ...);

/* upstream Thunar plugins/thunar-{apr,sbr,wallpaper}/ *-plugin.c, compiled
 * with their entry points renamed; the real prototypes take a
 * ThunarxProviderPlugin * and a const GType ** plus gint * */
#define VIBEOS_THUNARX_PLUGIN(p) \
	void p##_thunar_extension_initialize (void *plugin); \
	void p##_thunar_extension_shutdown (void); \
	void p##_thunar_extension_list_types (const void **types, int *n_types);
VIBEOS_THUNARX_PLUGIN (thunar_apr)
VIBEOS_THUNARX_PLUGIN (thunar_sbr)
VIBEOS_THUNARX_PLUGIN (thunar_wallpaper)

struct vibeos_linked_module {
	const char *name; /* the file name in THUNARX_DIRECTORY */
	struct vibeos_self_symbol symbols[4];
};

/* each symbol list is sorted by name and ends with NULL */
#define VIBEOS_THUNARX_ENTRY(file, p) \
	{ file, { \
		{ "thunar_extension_initialize", (void *) p##_thunar_extension_initialize }, \
		{ "thunar_extension_list_types", (void *) p##_thunar_extension_list_types }, \
		{ "thunar_extension_shutdown", (void *) p##_thunar_extension_shutdown }, \
		{ NULL, NULL } } }

static const struct vibeos_linked_module vibeos_linked_modules[] = {
	VIBEOS_THUNARX_ENTRY ("thunar-apr.so", thunar_apr),
	VIBEOS_THUNARX_ENTRY ("thunar-sbr.so", thunar_sbr),
	VIBEOS_THUNARX_ENTRY ("thunar-wallpaper-plugin.so", thunar_wallpaper),
};

#define N_LINKED_MODULES (sizeof (vibeos_linked_modules) / sizeof (vibeos_linked_modules[0]))

static const char self_handle = 0;

static const struct vibeos_linked_module *
linked_module (const char *file)
{
	const char *base = strrchr (file, '/');
	char line[64];
	FILE *f;
	size_t i;
	int magic;

	base = base != NULL ? base + 1 : file;
	for (i = 0; i < N_LINKED_MODULES; i++) {
		if (strcmp (base, vibeos_linked_modules[i].name) != 0)
			continue;
		f = fopen (file, "r");
		if (f == NULL)
			return NULL;
		magic = fgets (line, sizeof (line), f) != NULL
			&& strncmp (line, VIBEOS_LINKED_MODULE_MAGIC, strlen (VIBEOS_LINKED_MODULE_MAGIC)) == 0;
		fclose (f);
		return magic ? &vibeos_linked_modules[i] : NULL;
	}
	return NULL;
}

void *
dlopen (const char *file, int flags)
{
	const struct vibeos_linked_module *module;

	(void) flags;
	if (file == NULL)
		return (void *) &self_handle;
	module = linked_module (file);
	if (module != NULL)
		return (void *) module;
	__dl_seterr ("%s: cannot load a shared object into a statically linked WebAssembly program", file);
	return NULL;
}

static int
compare (const void *key, const void *entry)
{
	return strcmp (key, ((const struct vibeos_self_symbol *) entry)->name);
}

void *
__dlsym (void *restrict handle, const char *restrict name, void *restrict ra)
{
	const struct vibeos_self_symbol *found;
	size_t i;

	(void) ra;
	for (i = 0; i < N_LINKED_MODULES; i++) {
		const struct vibeos_self_symbol *s;

		if (handle != (void *) &vibeos_linked_modules[i])
			continue;
		for (s = vibeos_linked_modules[i].symbols; s->name != NULL; s++)
			if (strcmp (s->name, name) == 0)
				return s->address;
		__dl_seterr ("undefined symbol: %s", name);
		return NULL;
	}
	if (handle != (void *) &self_handle && handle != RTLD_DEFAULT) {
		__dl_seterr ("invalid handle %p for dlsym", handle);
		return NULL;
	}
	found = bsearch (name, vibeos_self_symbols, vibeos_self_symbols_count,
			 sizeof (vibeos_self_symbols[0]), compare);
	if (found == NULL || found->address == NULL) {
		__dl_seterr ("undefined symbol: %s", name);
		return NULL;
	}
	return found->address;
}
