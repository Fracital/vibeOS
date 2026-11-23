/* vibeOS: dlopen ()/dlsym () for statically linked Emscripten programs that
 * also contain upstream GTK modules.
 *
 * This is wasm/xfce/self-dlsym/self-dlfcn.c (dlopen (NULL) and dlsym () on
 * the program itself, from the gen-self-symbols.py table) plus one thing:
 * GTK modules that were linked INTO the program.
 *
 * GTK loads the modules named in GTK_MODULES with its own loader
 * (gtk/gtkmodules.c): it looks for lib<name>.so in its module path, calls
 * g_module_open () on the file, then g_module_symbol () for
 * "gtk_module_init" (and GModule for "g_module_check_init"). On wasm32 there
 * is no dynamic loader, so such a module is compiled into the program with
 * its two entry points renamed (-Dgtk_module_init=..., see
 * build-xfce-settings-wasm.sh) and listed in vibeos_linked_modules below.
 * The module file in the module path is a text descriptor that says so
 * (first line VIBEOS_LINKED_MODULE_MAGIC). dlopen () of such a file returns
 * that module's handle, and dlsym () on it finds only that module's entry
 * points, as a real dlopen () of the .so would: any other name, for example
 * GTK's "gtk_progress_get_type" probe for GTK 2 symbols, is undefined.
 *
 * Nothing is pretended: a file that is not such a descriptor, or names a
 * module this program does not contain, fails like any shared object would
 * in a static WebAssembly program.
 */
#include <dlfcn.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define VIBEOS_LINKED_MODULE_MAGIC "#!vibeos-linked-gtk-module"

struct vibeos_self_symbol {
	const char *name;
	void *address;
};

/* sorted by name (strcmp), from gen-self-symbols.py */
extern const struct vibeos_self_symbol vibeos_self_symbols[];
extern const size_t vibeos_self_symbols_count;

void __dl_seterr (const char *, ...);

/* upstream xfce4-settings xfsettingsd/gtk-settings-module.c, compiled with
 * its entry points renamed */
void xfsettingsd_gtk_settings_sync_gtk_module_init (int *argc, char ***argv);
const char *xfsettingsd_gtk_settings_sync_g_module_check_init (void *module);

struct vibeos_linked_module {
	const char *name; /* lib<name>.so, as GTK's g_module_build_path () writes it */
	struct vibeos_self_symbol symbols[3];
};

static const struct vibeos_linked_module vibeos_linked_modules[] = {
	{ "libxfsettingsd-gtk-settings-sync.so", {
		{ "g_module_check_init", (void *) xfsettingsd_gtk_settings_sync_g_module_check_init },
		{ "gtk_module_init", (void *) xfsettingsd_gtk_settings_sync_gtk_module_init },
		{ NULL, NULL } } },
};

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
	for (i = 0; i < sizeof (vibeos_linked_modules) / sizeof (vibeos_linked_modules[0]); i++) {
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
	for (i = 0; i < sizeof (vibeos_linked_modules) / sizeof (vibeos_linked_modules[0]); i++) {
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
