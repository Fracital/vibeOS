/*
 * Copyright (C) 2026 vibeOS contributors
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation; either version 2 of the License, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
 * FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License for
 * more details.
 */

/*
 * xfwm4 of the vibeOS session. The windows of the session are managed by
 * vibeOS's HTML window manager (src/dom/desktop.ts, src/dom/gtkWm.ts), which
 * reads the xfwm4 xfconf channel the way xfwm4 4.20 does. Upstream programs
 * look for an xfwm4 in PATH before they offer xfwm4 options: the appearance
 * dialog of xfce4-settings shows "Set matching Xfwm4 theme if there is one"
 * (/Xfce/SyncThemes) only when g_find_program_in_path ("xfwm4") finds one.
 * This program is that xfwm4: it takes xfwm4 4.20's options, prints its
 * version, and exits 0 when started (with or without --replace), because the
 * HTML window manager already manages the display and stays the one
 * window manager. It has no GLib or GTK code, so it loads in a few
 * milliseconds.
 */

#include <stdio.h>
#include <string.h>

#define VERSION "4.20.0"

/* xfwm4 4.20 src/main.c print_version (), up to the build features */
static void
print_version (void)
{
  printf ("\tThis is xfwm4 version %s for Xfce 4.20\n", VERSION);
  printf ("\tReleased under the terms of the GNU General Public License.\n");
  printf ("\n");
  printf ("\tThe window manager of this session is the vibeOS HTML window\n");
  printf ("\tmanager, which follows the xfwm4 channel; this xfwm4 starts none.\n");
}

static void
print_help (const char *name)
{
  printf ("Usage:\n");
  printf ("  %s [OPTION...] [ARGUMENTS...]\n\n", name);
  printf ("Help Options:\n");
  printf ("  -h, --help                Show help options\n\n");
  printf ("Application Options:\n");
  printf ("  -c, --compositor=on|off   Set the compositor mode\n");
  printf ("  -b, --vblank=off          Set the vblank mode\n");
  printf ("  -r, --replace             Replace the existing window manager\n");
  printf ("  -V, --version             Print version information and exit\n");
  printf ("  --display=DISPLAY         X display to use\n");
  printf ("  --sm-client-id=ID         Session management client ID\n");
  printf ("  --sm-client-disable       Disable session management\n");
}

/* the options of xfwm4 4.20 and of the GTK and session option groups it
 * adds: those that take a value, and those that take none */
static const char *const with_value[] = {
  "--compositor", "-c", "--vblank", "-b", "--display", "--sm-client-id",
  "--class", "--name", "--gtk-module", "--gdk-debug", "--gdk-no-debug",
  "--gtk-debug", "--gtk-no-debug", NULL
};
static const char *const without_value[] = {
  "--replace", "-r", "--sm-client-disable", "--g-fatal-warnings", NULL
};

/* 1 when ARG is OPTION or "OPTION=VALUE" */
static int
matches (const char *arg, const char *option, int takes_value)
{
  size_t n = strlen (option);
  if (strncmp (arg, option, n) != 0)
    return 0;
  return arg[n] == '\0' || (takes_value && option[1] == '-' && arg[n] == '=');
}

static int
known (const char *const *list, const char *arg, int takes_value)
{
  for (; *list != NULL; list++)
    if (matches (arg, *list, takes_value))
      return 1;
  return 0;
}

int
main (int argc, char **argv)
{
  int i;

  for (i = 1; i < argc; i++)
    {
      const char *arg = argv[i];
      if (strcmp (arg, "--version") == 0 || strcmp (arg, "-V") == 0)
        {
          print_version ();
          return 0;
        }
      if (strcmp (arg, "--help") == 0 || strcmp (arg, "-h") == 0 || strcmp (arg, "-?") == 0)
        {
          print_help ("xfwm4");
          return 0;
        }
      if (known (with_value, arg, 1))
        {
          /* "--display :0" and "-c on" take the next argument */
          if (strchr (arg, '=') == NULL && i + 1 < argc)
            i++;
          continue;
        }
      if (known (without_value, arg, 0))
        continue;
      if (arg[0] == '-')
        {
          /* g_option_context_parse ()'s error, as xfwm4 prints it */
          printf ("xfwm4: Unknown option %s.\n", arg);
          printf ("Type \"xfwm4 --help\" for usage.\n");
          return 1;
        }
    }

  /* a plain start and --replace: the HTML window manager keeps the display */
  fprintf (stderr, "xfwm4: the vibeOS window manager manages this display\n");
  return 0;
}
