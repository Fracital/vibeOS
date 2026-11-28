/* Runs main () of the bcc92696 main.c, compiled with the wasm build's
 * flags, for --version, --help and --color-table: their g_print output is
 * what main.test.mjs compares. gtk_init is the only function replaced; it
 * does nothing these paths need. Any other GTK call aborts (unresolved
 * import), so a path that would open a display cannot pass silently. */
#define main terminal_main
#include "main.c"
#undef main

void
gtk_init (int *argc, char ***argv)
{
}

int
main (int argc, char **argv)
{
  return terminal_main (argc, argv);
}
