/* vibeOS: dlopen (NULL) and dlsym () on the program itself, for statically
 * linked Emscripten programs.
 *
 * A static Emscripten link (no MAIN_MODULE) gets only weak stubs for
 * dlopen () and __dlsym () that fail with "dynamic linking not enabled". Some
 * upstream code looks up its own functions by name through GModule:
 *
 *   GtkBuilder   an object class that is not registered yet (for example
 *                XfceTitledDialog or GtkColorButton in a .glade file) is
 *                resolved by calling <type>_get_type () found with
 *                g_module_symbol (g_module_open (NULL, 0), ...)
 *                (gtkbuilder.c _gtk_builder_resolve_type_lazily).
 *
 * This file replaces those two stubs. dlopen (NULL) returns a handle for the
 * program, and dlsym () on it (or on RTLD_DEFAULT) searches a table that
 * gen-self-symbols.py writes from the program's own first link: the
 * functions named there that the program really contains. Nothing is
 * pretended: a name that is not in the table is "undefined symbol", and
 * dlopen () of a file still fails, since a static program cannot load
 * shared objects.
 */
#include <dlfcn.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

struct vibeos_self_symbol {
	const char *name;
	void *address;
};

/* sorted by name (strcmp), from gen-self-symbols.py */
extern const struct vibeos_self_symbol vibeos_self_symbols[];
extern const size_t vibeos_self_symbols_count;

void __dl_seterr (const char *, ...);

static const char self_handle = 0;

void *
dlopen (const char *file, int flags)
{
	(void) flags;
	if (file == NULL)
		return (void *) &self_handle;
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

	(void) ra;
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
