// Oracle for src/vgtk/platform/goption.ts and gapplicationOptions.ts: runs one
// command line through the host GLib GOptionContext or GApplication and
// writes the parse results to fd 3. stdout, stderr and the exit status are
// the program's own.
// usage: goption-oracle FIXTURE MODE HEXARG0 [HEXARG...]
// MODE is parse, help-main or help-all. Arguments are hex
// so that any byte (invalid UTF-8 included) reaches argv unchanged.
// build: cc goption-oracle.c $(pkg-config --cflags --libs gio-2.0)
#include <gio/gio.h>
#include <locale.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <inttypes.h>

static void
rep (const char *fmt, ...)
{
  va_list ap;
  va_start (ap, fmt);
  vdprintf (3, fmt, ap);
  va_end (ap);
}

// bytes outside 0x20..0x7e and the backslash become \xNN
static void
rep_esc (const char *s)
{
  for (const unsigned char *p = (const unsigned char *) s; *p; p++)
    {
      if (*p < 0x20 || *p > 0x7e || *p == '\\')
        rep ("\\x%02x", *p);
      else
        rep ("%c", *p);
    }
}

static void
rep_nstr (const char *s)
{
  if (s == NULL)
    rep ("N");
  else
    {
      rep ("S");
      rep_esc (s);
    }
}

static void
rep_strv (char **v)
{
  if (v == NULL)
    {
      rep ("N");
      return;
    }
  rep ("v%u", g_strv_length (v));
  for (char **p = v; *p; p++)
    {
      rep ("\t");
      rep_nstr (*p);
    }
}

static void
rep_double (double d)
{
  uint64_t bits;
  if (d != d)
    {
      rep ("dnan");
      return;
    }
  memcpy (&bits, &d, 8);
  rep ("d%016" PRIx64, bits);
}

#define VAL_B(name, v) G_STMT_START { rep ("val\t%s\tb%d\n", name, (int) (v)); } G_STMT_END
#define VAL_I(name, v) G_STMT_START { rep ("val\t%s\ti%d\n", name, (int) (v)); } G_STMT_END
#define VAL_S(name, v) G_STMT_START { rep ("val\t%s\t", name); rep_nstr (v); rep ("\n"); } G_STMT_END
#define VAL_V(name, v) G_STMT_START { rep ("val\t%s\t", name); rep_strv (v); rep ("\n"); } G_STMT_END
#define VAL_D(name, v) G_STMT_START { rep ("val\t%s\t", name); rep_double (v); rep ("\n"); } G_STMT_END
#define VAL_X(name, v) G_STMT_START { rep ("val\t%s\tx%" PRId64 "\n", name, (int64_t) (v)); } G_STMT_END

static gboolean
cb_record (const gchar *option_name, const gchar *value, gpointer data, GError **error)
{
  rep ("cb\t");
  rep_esc (option_name);
  rep ("\t");
  rep_nstr (value);
  rep ("\t");
  rep_nstr (data);
  rep ("\n");
  return TRUE;
}

static gboolean
cb_fail (const gchar *option_name, const gchar *value, gpointer data, GError **error)
{
  rep ("cb\t");
  rep_esc (option_name);
  rep ("\t");
  rep_nstr (value);
  rep ("\tfail\n");
  if (value && strcmp (value, "ok") == 0)
    return TRUE;
  if (value && strcmp (value, "seterror") == 0)
    g_set_error (error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE, "custom failure for %s", option_name);
  return FALSE;
}

static const char *
group_label (GOptionGroup *group, gpointer data)
{
  return data ? data : "main";
}

static gboolean
hook_pre (GOptionContext *context, GOptionGroup *group, gpointer data, GError **error)
{
  rep ("hook\tpre\t%s\n", group_label (group, data));
  return TRUE;
}

static gint e_level = 3;

static gboolean
hook_post (GOptionContext *context, GOptionGroup *group, gpointer data, GError **error)
{
  rep ("hook\tpost\t%s\n", group_label (group, data));
  if (data && e_level == 99)
    {
      g_set_error (error, G_OPTION_ERROR, G_OPTION_ERROR_FAILED, "post-parse refused level %d", e_level);
      return FALSE;
    }
  return TRUE;
}

static gboolean
hook_pre_fail (GOptionContext *context, GOptionGroup *group, gpointer data, GError **error)
{
  rep ("hook\tpre\t%s\n", group_label (group, data));
  g_set_error (error, G_OPTION_ERROR, G_OPTION_ERROR_FAILED, "pre-parse refused");
  return FALSE;
}

static void
hook_error (GOptionContext *context, GOptionGroup *group, gpointer data, GError **error)
{
  rep ("hook\terror\t%s\t", group_label (group, data));
  rep_nstr (error && *error ? (*error)->message : NULL);
  rep ("\n");
}

// kitchen: every GOptionArg, every flag, aliases, groups and hooks
static gboolean k_flag = 2, k_color = 2, k_hidden, k_old, k_nodesc, k_argnone, k_dup1, k_dup2, k_noalias;
static gchar *k_name = "init", *k_file, *k_wide;
static gint k_count = 7;
static gchar *k_tags_init[] = { "pre", NULL };
static gchar **k_tags = k_tags_init, **k_includes, **k_rest;
static gdouble k_ratio = 0.5;
static gint64 k_big = -1;
static gboolean e_flag, e_inmain, e_secret, e_cdup, q_hidden, g_umlaut;
static gchar *e_noalias;

static GOptionEntry kitchen_entries[] = {
  { "flag", 'f', 0, G_OPTION_ARG_NONE, &k_flag, "A boolean flag", NULL },
  { "no-color", 'n', G_OPTION_FLAG_REVERSE, G_OPTION_ARG_NONE, &k_color, "Disable color", NULL },
  { "name", 's', 0, G_OPTION_ARG_STRING, &k_name, "A string", "NAME" },
  { "count", 'c', 0, G_OPTION_ARG_INT, &k_count, "An integer", "N" },
  { "file", 'F', 0, G_OPTION_ARG_FILENAME, &k_file, "A filename", "PATH" },
  { "tag", 't', 0, G_OPTION_ARG_STRING_ARRAY, &k_tags, "Repeatable string", "TAG" },
  { "include", 'I', 0, G_OPTION_ARG_FILENAME_ARRAY, &k_includes, "Repeatable filename", "DIR" },
  { "ratio", 'r', 0, G_OPTION_ARG_DOUBLE, &k_ratio, "A double", "R" },
  { "big", 'b', 0, G_OPTION_ARG_INT64, &k_big, "A 64-bit integer", "B" },
  { "cb", 'x', 0, G_OPTION_ARG_CALLBACK, cb_record, "Callback with value", "VAL" },
  { "cb-none", 'y', G_OPTION_FLAG_NO_ARG, G_OPTION_ARG_CALLBACK, cb_record, "Callback without value", NULL },
  { "cb-opt", 'z', G_OPTION_FLAG_OPTIONAL_ARG, G_OPTION_ARG_CALLBACK, cb_record, "Callback with optional value", "OPT" },
  { "cb-file", 0, G_OPTION_FLAG_FILENAME, G_OPTION_ARG_CALLBACK, cb_record, "Callback with filename", "FILE" },
  { "cb-fail", 0, 0, G_OPTION_ARG_CALLBACK, cb_fail, "Callback that fails", "V" },
  { "hidden", 0, G_OPTION_FLAG_HIDDEN, G_OPTION_ARG_NONE, &k_hidden, "Hidden option", NULL },
  { "old", 0, G_OPTION_FLAG_DEPRECATED, G_OPTION_ARG_NONE, &k_old, "Deprecated option", NULL },
  { "wide", 'W', 0, G_OPTION_ARG_STRING, &k_wide, "Width test \xe5\xb9\x85 e\xcc\x81", "\xe5\xb9\x85\xe5\xb9\x85" },
  { "none-desc", 0, 0, G_OPTION_ARG_NONE, &k_nodesc, NULL, NULL },
  { "argdesc-none", 0, 0, G_OPTION_ARG_NONE, &k_argnone, "NONE with arg description", "IGNORED-ARGUMENT-DESCRIPTION" },
  { "dup", 0, 0, G_OPTION_ARG_NONE, &k_dup1, "first dup", NULL },
  { "dup", 0, 0, G_OPTION_ARG_NONE, &k_dup2, "second dup", NULL },
  { "noalias", 0, 0, G_OPTION_ARG_NONE, &k_noalias, "Main noalias", NULL },
  { G_OPTION_REMAINING, 0, 0, G_OPTION_ARG_STRING_ARRAY, &k_rest, NULL, "[REST...]" },
  G_OPTION_ENTRY_NULL
};

static GOptionEntry extra_entries[] = {
  { "level", 'l', 0, G_OPTION_ARG_INT, &e_level, "Extra level", "LVL" },
  { "flag", 0, 0, G_OPTION_ARG_NONE, &e_flag, "Extra flag (aliased)", NULL },
  { "main-shown", 'm', G_OPTION_FLAG_IN_MAIN, G_OPTION_ARG_NONE, &e_inmain, "Shown in main section", NULL },
  { "noalias", 0, G_OPTION_FLAG_NOALIAS, G_OPTION_ARG_STRING, &e_noalias, "No alias option", "S" },
  { "secret", 0, G_OPTION_FLAG_HIDDEN, G_OPTION_ARG_NONE, &e_secret, "Hidden extra", NULL },
  { "c-dup", 'c', 0, G_OPTION_ARG_NONE, &e_cdup, "Short c collides", NULL },
  { "ecb", 'e', G_OPTION_FLAG_OPTIONAL_ARG, G_OPTION_ARG_CALLBACK, cb_record, "Extra callback", "E" },
  G_OPTION_ENTRY_NULL
};

static GOptionEntry quiet_entries[] = {
  { "q-hidden", 0, G_OPTION_FLAG_HIDDEN, G_OPTION_ARG_NONE, &q_hidden, "x", NULL },
  G_OPTION_ENTRY_NULL
};

static GOptionEntry gruppe_entries[] = {
  { "umlaut", 'u', 0, G_OPTION_ARG_NONE, &g_umlaut, "Umlaut group option", NULL },
  G_OPTION_ENTRY_NULL
};

static GOptionContext *
kitchen_new (void)
{
  GOptionContext *context = g_option_context_new ("- exercise the parser");
  GOptionGroup *group;

  g_option_context_set_summary (context, "Summary line one.\nSummary line two.");
  g_option_context_set_description (context, "Report bugs to nobody.");
  g_option_context_set_translation_domain (context, "kitchen");
  g_option_context_add_main_entries (context, kitchen_entries, "kitchen");
  group = g_option_context_get_main_group (context);
  g_option_group_set_parse_hooks (group, hook_pre, hook_post);
  g_option_group_set_error_hook (group, hook_error);

  group = g_option_group_new ("extra", "Extra Options:", "Show extra options", "extra-data", NULL);
  g_option_group_add_entries (group, extra_entries);
  g_option_group_set_parse_hooks (group, hook_pre, hook_post);
  g_option_group_set_error_hook (group, hook_error);
  g_option_context_add_group (context, group);

  group = g_option_group_new ("quiet", "Quiet Options:", "Show quiet options", NULL, NULL);
  g_option_group_add_entries (group, quiet_entries);
  g_option_context_add_group (context, group);

  group = g_option_group_new ("gr\xc3\xbcppe", "Gruppe Options:", "Show Gruppe options", NULL, NULL);
  g_option_group_add_entries (group, gruppe_entries);
  g_option_context_add_group (context, group);
  return context;
}

static void
kitchen_report (void)
{
  VAL_B ("flag", k_flag); VAL_B ("color", k_color); VAL_S ("name", k_name); VAL_I ("count", k_count);
  VAL_S ("file", k_file); VAL_V ("tags", k_tags); VAL_V ("includes", k_includes); VAL_D ("ratio", k_ratio);
  VAL_X ("big", k_big); VAL_B ("hidden", k_hidden); VAL_B ("old", k_old); VAL_B ("nodesc", k_nodesc);
  VAL_B ("argnone", k_argnone); VAL_B ("dup1", k_dup1); VAL_B ("dup2", k_dup2); VAL_B ("noalias", k_noalias);
  VAL_S ("wide", k_wide); VAL_V ("rest", k_rest); VAL_I ("level", e_level); VAL_B ("eflag", e_flag);
  VAL_B ("inmain", e_inmain); VAL_S ("enoalias", e_noalias); VAL_B ("secret", e_secret); VAL_B ("cdup", e_cdup);
  VAL_B ("qhidden", q_hidden); VAL_B ("umlaut", g_umlaut);
}

// small contexts for single features
static gchar *h_host;
static gboolean h_verbose = 2;
static GOptionEntry hentry_entries[] = {
  { "host", 'h', 0, G_OPTION_ARG_STRING, &h_host, "Host name", "HOST" },
  { "verbose", 'v', 0, G_OPTION_ARG_NONE, &h_verbose, "Be verbose", NULL },
  G_OPTION_ENTRY_NULL
};

static gboolean s_verbose;
static gchar *s_output;
static GOptionEntry strict_entries[] = {
  { "verbose", 'v', 0, G_OPTION_ARG_NONE, &s_verbose, "Be verbose", NULL },
  { "output", 'o', 0, G_OPTION_ARG_STRING, &s_output, "Output file", "FILE" },
  G_OPTION_ENTRY_NULL
};

static gboolean i_verbose, i_gflag;
static gchar *i_output;
static gint i_level;
static GOptionEntry ignore_entries[] = {
  { "verbose", 'v', 0, G_OPTION_ARG_NONE, &i_verbose, "Be verbose", NULL },
  { "output", 'o', 0, G_OPTION_ARG_STRING, &i_output, "Output file", "FILE" },
  { "level", 'l', 0, G_OPTION_ARG_INT, &i_level, "Level", "N" },
  { "opt", 'p', G_OPTION_FLAG_OPTIONAL_ARG, G_OPTION_ARG_CALLBACK, cb_record, "Optional", "V" },
  G_OPTION_ENTRY_NULL
};
static GOptionEntry ignore_group_entries[] = {
  { "gflag", 'g', 0, G_OPTION_ARG_NONE, &i_gflag, "Group flag", NULL },
  G_OPTION_ENTRY_NULL
};

static gboolean n_verbose;
static gchar **n_rest;
static GOptionEntry nohelp_entries[] = {
  { "verbose", 'v', 0, G_OPTION_ARG_NONE, &n_verbose, "Be verbose", NULL },
  { G_OPTION_REMAINING, 0, 0, G_OPTION_ARG_FILENAME_ARRAY, &n_rest, NULL, "FILES" },
  G_OPTION_ENTRY_NULL
};

static gboolean r_verbose;
static GOptionEntry remcb_entries[] = {
  { "verbose", 'v', 0, G_OPTION_ARG_NONE, &r_verbose, "Be verbose", NULL },
  { G_OPTION_REMAINING, 0, 0, G_OPTION_ARG_CALLBACK, cb_record, NULL, "ITEMS" },
  G_OPTION_ENTRY_NULL
};

static gint pf_int = 4;
static GOptionEntry prefail_entries[] = {
  { "pfopt", 0, 0, G_OPTION_ARG_INT, &pf_int, "PF int", "N" },
  G_OPTION_ENTRY_NULL
};

static GOptionContext *
context_new (const char *fixture)
{
  GOptionContext *context;
  GOptionGroup *group;

  if (strcmp (fixture, "kitchen") == 0)
    return kitchen_new ();
  if (strcmp (fixture, "hentry") == 0)
    {
      context = g_option_context_new ("FILE");
      g_option_context_add_main_entries (context, hentry_entries, NULL);
      return context;
    }
  if (strcmp (fixture, "strict") == 0)
    {
      context = g_option_context_new ("COMMAND [ARGS...]");
      g_option_context_set_strict_posix (context, TRUE);
      g_option_context_add_main_entries (context, strict_entries, NULL);
      return context;
    }
  if (strcmp (fixture, "ignore") == 0)
    {
      context = g_option_context_new (NULL);
      g_option_context_set_ignore_unknown_options (context, TRUE);
      g_option_context_add_main_entries (context, ignore_entries, NULL);
      group = g_option_group_new ("grp", "Group Options:", "Show grp options", NULL, NULL);
      g_option_group_add_entries (group, ignore_group_entries);
      g_option_context_add_group (context, group);
      return context;
    }
  if (strcmp (fixture, "nohelp") == 0)
    {
      context = g_option_context_new (NULL);
      g_option_context_set_help_enabled (context, FALSE);
      g_option_context_add_main_entries (context, nohelp_entries, NULL);
      return context;
    }
  if (strcmp (fixture, "empty") == 0)
    return g_option_context_new (NULL);
  if (strcmp (fixture, "emptynohelp") == 0)
    {
      context = g_option_context_new ("");
      g_option_context_set_help_enabled (context, FALSE);
      return context;
    }
  if (strcmp (fixture, "remcb") == 0)
    {
      context = g_option_context_new (NULL);
      g_option_context_add_main_entries (context, remcb_entries, NULL);
      return context;
    }
  if (strcmp (fixture, "prefail") == 0)
    {
      context = g_option_context_new (NULL);
      group = g_option_group_new ("pf", "PF Options:", "Show pf options", "pf-data", NULL);
      g_option_group_add_entries (group, prefail_entries);
      g_option_group_set_parse_hooks (group, hook_pre_fail, NULL);
      g_option_group_set_error_hook (group, hook_error);
      g_option_context_add_group (context, group);
      return context;
    }
  return NULL;
}

static void
context_report (const char *fixture)
{
  if (strcmp (fixture, "kitchen") == 0)
    kitchen_report ();
  else if (strcmp (fixture, "hentry") == 0)
    {
      VAL_S ("host", h_host); VAL_B ("verbose", h_verbose);
    }
  else if (strcmp (fixture, "strict") == 0)
    {
      VAL_B ("verbose", s_verbose); VAL_S ("output", s_output);
    }
  else if (strcmp (fixture, "ignore") == 0)
    {
      VAL_B ("verbose", i_verbose); VAL_S ("output", i_output); VAL_I ("level", i_level); VAL_B ("gflag", i_gflag);
    }
  else if (strcmp (fixture, "nohelp") == 0)
    {
      VAL_B ("verbose", n_verbose); VAL_V ("rest", n_rest);
    }
  else if (strcmp (fixture, "remcb") == 0)
    VAL_B ("verbose", r_verbose);
  else if (strcmp (fixture, "prefail") == 0)
    VAL_I ("pfopt", pf_int);
}

// GApplication fixtures: Mousepad 0.7.0 and Thunar 4.21.7 entries as upstream
static gboolean
mousepad_parse_encoding (const gchar *option_name, const gchar *value, gpointer data, GError **error)
{
  cb_record (option_name, value, data, error);
  // mousepad prints this for a charset mousepad_encoding_find() rejects
  if (value != NULL && strcmp (value, "bogus") == 0)
    g_printerr ("Invalid encoding '%s': ignored\n", value);
  return TRUE;
}

static const GOptionEntry mousepad_entries[] = {
  { "encoding", 'e', G_OPTION_FLAG_OPTIONAL_ARG, G_OPTION_ARG_CALLBACK, mousepad_parse_encoding,
    "Encoding to be used to open files (leave empty to open files in the encoding dialog)", "ENCODING" },
  { "list-encodings", '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, NULL,
    "Display a list of possible encodings to open files", NULL },
  { "line", 'l', G_OPTION_FLAG_NONE, G_OPTION_ARG_INT, NULL,
    "Line number the cursor to position to (LINE > 0 from top, LINE < 0 from bottom)", "LINE" },
  { "column", 'c', G_OPTION_FLAG_NONE, G_OPTION_ARG_INT, NULL,
    "Column number the cursor to position to (COLUMN >= 0 from start, COLUMN < 0 from end)", "COLUMN" },
  { "preferences", '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, NULL, "Open the preferences dialog", NULL },
  { "disable-server", '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, NULL,
    "Do not register with the D-BUS session message bus", NULL },
  { "quit", 'q', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, NULL, "Quit a running Mousepad primary instance", NULL },
  { "version", 'v', G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE, NULL, "Print version information and exit", NULL },
  { G_OPTION_REMAINING, '\0', G_OPTION_FLAG_NONE, G_OPTION_ARG_FILENAME_ARRAY, NULL, NULL, "[FILES...]" },
  { NULL }
};

static gboolean opt_version = FALSE;
static gchar *opt_sm_client_id = NULL;
static const GOptionEntry thunar_entries[] = {
  { "bulk-rename", 'B', 0, G_OPTION_ARG_NONE, NULL, "Open the bulk rename dialog", NULL, },
  { "window", 'w', 0, G_OPTION_ARG_NONE, NULL, "Force open in a new window", NULL, },
  { "daemon", 0, 0, G_OPTION_ARG_NONE, NULL, "Run in daemon mode", NULL, },
  { "sm-client-id", 0, G_OPTION_FLAG_HIDDEN, G_OPTION_ARG_STRING, &opt_sm_client_id, NULL, NULL, },
  { "quit", 'q', 0, G_OPTION_ARG_NONE, NULL, "Quit a running Thunar instance", NULL, },
  { "version", 'V', 0, G_OPTION_ARG_NONE, &opt_version, "Print version information and exit", NULL, },
  { G_OPTION_REMAINING, 0, 0, G_OPTION_ARG_FILENAME_ARRAY, NULL, NULL, NULL, },
  { NULL, },
};

static gboolean full_local, full_second;
static gint full_extra;
static gchar *cmd_gopt;
static const GOptionEntry full_entries[] = {
  { "local", 'l', 0, G_OPTION_ARG_NONE, &full_local, "Local storage", NULL },
  { G_OPTION_REMAINING, 0, 0, G_OPTION_ARG_FILENAME_ARRAY, NULL, NULL, "[FILE...]" },
  G_OPTION_ENTRY_NULL
};
static GOptionEntry full_extra_entries[] = {
  { "extra-int", 0, 0, G_OPTION_ARG_INT, &full_extra, "Extra int", "N" },
  G_OPTION_ENTRY_NULL
};
static GOptionEntry full_second_entries[] = {
  { "second-flag", 0, 0, G_OPTION_ARG_NONE, &full_second, "Second flag", NULL },
  G_OPTION_ENTRY_NULL
};
static GOptionEntry cmdline_entries[] = {
  { "gopt", 0, 0, G_OPTION_ARG_STRING, &cmd_gopt, "Group opt", "V" },
  G_OPTION_ENTRY_NULL
};

static const char *gapp_fixture;

typedef struct { GApplication parent; } OracleApp;
typedef struct { GApplicationClass parent_class; } OracleAppClass;
G_DEFINE_TYPE (OracleApp, oracle_app, G_TYPE_APPLICATION)

static void
rep_variant (GVariant *v)
{
  const char *t = g_variant_get_type_string (v);
  if (strcmp (t, "b") == 0)
    rep ("b%d", g_variant_get_boolean (v));
  else if (strcmp (t, "i") == 0)
    rep ("i%d", g_variant_get_int32 (v));
  else if (strcmp (t, "x") == 0)
    rep ("x%" PRId64, (int64_t) g_variant_get_int64 (v));
  else if (strcmp (t, "d") == 0)
    rep_double (g_variant_get_double (v));
  else if (strcmp (t, "s") == 0)
    rep_nstr (g_variant_get_string (v, NULL));
  else if (strcmp (t, "as") == 0)
    {
      const gchar **strv = g_variant_get_strv (v, NULL);
      rep_strv ((char **) strv);
      g_free (strv);
    }
  else if (strcmp (t, "ay") == 0)
    {
      gsize n;
      const guchar *p = g_variant_get_fixed_array (v, &n, 1);
      rep ("y");
      for (gsize i = 0; i < n; i++)
        rep ("%02x", p[i]);
    }
  else if (strcmp (t, "aay") == 0)
    {
      gsize n = g_variant_n_children (v);
      rep ("w%u", (unsigned) n);
      for (gsize i = 0; i < n; i++)
        {
          GVariant *c = g_variant_get_child_value (v, i);
          rep ("\t");
          rep_variant (c);
          g_variant_unref (c);
        }
    }
  else
    rep ("?%s", t);
}

static gint
oracle_handle_local_options (GApplication *app, GVariantDict *options)
{
  GVariant *asv = g_variant_ref_sink (g_variant_dict_end (options));
  GVariantIter iter;
  const gchar *key;
  GVariant *value;

  g_variant_iter_init (&iter, asv);
  while (g_variant_iter_loop (&iter, "{&sv}", &key, &value))
    {
      rep ("dict\t");
      rep_esc (key);
      rep ("\t%s\t", g_variant_get_type_string (value));
      rep_variant (value);
      rep ("\n");
    }
  g_variant_unref (asv);
  rep ("local\n");
  return 0;
}

static gboolean
oracle_local_command_line (GApplication *app, gchar ***arguments, int *exit_status)
{
  gboolean ret = G_APPLICATION_CLASS (oracle_app_parent_class)->local_command_line (app, arguments, exit_status);
  GApplicationFlags flags = g_application_get_flags (app);

  rep ("argv\t%u\n", g_strv_length (*arguments));
  for (char **p = *arguments; *p; p++)
    {
      rep ("arg\t");
      rep_esc (*p);
      rep ("\n");
    }
  rep ("appid\t");
  rep_nstr (g_application_get_application_id (app));
  rep ("\nflags\tservice=%d replace=%d\n", !!(flags & G_APPLICATION_IS_SERVICE), !!(flags & G_APPLICATION_REPLACE));
  if (strcmp (gapp_fixture, "thunar") == 0)
    {
      VAL_B ("opt_version", opt_version);
      VAL_S ("opt_sm_client_id", opt_sm_client_id);
    }
  else if (strcmp (gapp_fixture, "gapp-full") == 0)
    {
      VAL_B ("local", full_local); VAL_I ("extra", full_extra); VAL_B ("second", full_second);
    }
  else if (strcmp (gapp_fixture, "gapp-cmdline") == 0)
    VAL_S ("gopt", cmd_gopt);
  return ret;
}

static void
oracle_app_init (OracleApp *app)
{
}

static void
oracle_app_class_init (OracleAppClass *klass)
{
  GApplicationClass *app_class = G_APPLICATION_CLASS (klass);
  app_class->local_command_line = oracle_local_command_line;
  app_class->handle_local_options = oracle_handle_local_options;
}

static GApplication *
gapp_new (const char *fixture)
{
  GApplication *app;
  GOptionGroup *group;

  if (strcmp (fixture, "mousepad") == 0)
    {
      gchar *option_desc;

      app = g_object_new (oracle_app_get_type (), "application-id", "org.xfce.mousepad",
                          "flags", G_APPLICATION_HANDLES_COMMAND_LINE | G_APPLICATION_HANDLES_OPEN, NULL);
      g_set_prgname ("org.xfce.mousepad");
      option_desc = g_strdup_printf ("File opening mode: \"%s\", \"%s\" or \"%s\" (open tabs in a new window)",
                                     "tab", "window", "mixed");
      g_application_add_main_option (app, "opening-mode", 'o', G_OPTION_FLAG_NONE, G_OPTION_ARG_STRING, option_desc, "MODE");
      g_free (option_desc);
      g_application_add_main_option_entries (app, mousepad_entries);
      return app;
    }
  if (strcmp (fixture, "thunar") == 0)
    {
      gchar *argument_help_string;

      g_set_prgname ("Thunar");
      app = g_object_new (oracle_app_get_type (), "application-id", "org.xfce.Thunar", NULL);
      g_application_set_flags (app, G_APPLICATION_HANDLES_COMMAND_LINE);
      g_application_add_main_option_entries (app, thunar_entries);
      g_application_set_option_context_parameter_string (app, "[URL \xe2\x80\xa6]");
      argument_help_string = g_strconcat ("Arguments:\n", "  ", "URL", "                        ", "Location to open", NULL);
      g_application_set_option_context_summary (app, argument_help_string);
      g_free (argument_help_string);
      return app;
    }
  if (strcmp (fixture, "gapp-full") == 0)
    {
      app = g_object_new (oracle_app_get_type (), "application-id", "org.example.Full",
                          "flags", G_APPLICATION_HANDLES_COMMAND_LINE | G_APPLICATION_CAN_OVERRIDE_APP_ID | G_APPLICATION_ALLOW_REPLACEMENT,
                          NULL);
      g_application_set_version (app, "1.2.3");
      g_application_set_option_context_parameter_string (app, "FILES");
      g_application_set_option_context_summary (app, "Full summary");
      g_application_set_option_context_description (app, "Full description");
      g_application_add_main_option (app, "bool", 'b', 0, G_OPTION_ARG_NONE, "Bool", NULL);
      g_application_add_main_option (app, "rev", 'r', G_OPTION_FLAG_REVERSE, G_OPTION_ARG_NONE, "Reverse bool", NULL);
      g_application_add_main_option (app, "str", 's', 0, G_OPTION_ARG_STRING, "Str", "S");
      g_application_add_main_option (app, "int", 'i', 0, G_OPTION_ARG_INT, "Int", "I");
      g_application_add_main_option (app, "file", 'f', 0, G_OPTION_ARG_FILENAME, "File", "F");
      g_application_add_main_option (app, "strv", 'a', 0, G_OPTION_ARG_STRING_ARRAY, "Strv", "A");
      g_application_add_main_option (app, "files", 'F', 0, G_OPTION_ARG_FILENAME_ARRAY, "Files", "FS");
      g_application_add_main_option (app, "dbl", 'd', 0, G_OPTION_ARG_DOUBLE, "Double", "D");
      g_application_add_main_option (app, "i64", 'x', 0, G_OPTION_ARG_INT64, "Int64", "X");
      g_application_add_main_option_entries (app, full_entries);
      group = g_option_group_new ("extra", "Extra Options:", "Show extra options", NULL, NULL);
      g_option_group_add_entries (group, full_extra_entries);
      g_application_add_option_group (app, group);
      group = g_option_group_new ("second", "Second Options:", "Show second options", NULL, NULL);
      g_option_group_add_entries (group, full_second_entries);
      g_application_add_option_group (app, group);
      return app;
    }
  if (strcmp (fixture, "gapp-cmdline") == 0)
    {
      app = g_object_new (oracle_app_get_type (), "application-id", "org.example.Cmdline",
                          "flags", G_APPLICATION_HANDLES_COMMAND_LINE, NULL);
      group = g_option_group_new ("grp", "Group Options:", "Show grp options", NULL, NULL);
      g_option_group_add_entries (group, cmdline_entries);
      g_application_add_option_group (app, group);
      return app;
    }
  if (strcmp (fixture, "gapp-service") == 0)
    return g_object_new (oracle_app_get_type (), "application-id", "org.example.Service",
                         "flags", G_APPLICATION_IS_SERVICE | G_APPLICATION_HANDLES_OPEN, NULL);
  return NULL;
}

static char *
unhex (const char *h)
{
  size_t n = strlen (h) / 2;
  char *out = g_malloc (n + 1);
  for (size_t i = 0; i < n; i++)
    {
      unsigned v;
      sscanf (h + 2 * i, "%2x", &v);
      out[i] = (char) v;
    }
  out[n] = 0;
  return out;
}

int
main (int argc, char **argv)
{
  const char *fixture, *mode;
  char **args;
  int n, i;
  GOptionContext *context;
  GApplication *app;

  setlocale (LC_ALL, "");
  if (argc < 4)
    return 99;
  fixture = argv[1];
  mode = argv[2];
  n = argc - 3;
  args = g_new0 (char *, n + 1);
  for (i = 0; i < n; i++)
    args[i] = unhex (argv[3 + i]);

  app = gapp_new (fixture);
  if (app)
    {
      gapp_fixture = fixture;
      return g_application_run (app, n, args);
    }

  context = context_new (fixture);
  if (!context)
    return 98;

  if (strncmp (mode, "help-", 5) == 0)
    {
      gchar *help, *base = g_path_get_basename (args[0]);

      // --help-NAME through parse covers single groups; this mode reaches
      // contexts whose help is disabled
      g_set_prgname (base);
      help = g_option_context_get_help (context, strcmp (mode, "help-main") == 0, NULL);
      g_print ("%s", help);
      return 0;
    }

  {
    GError *error = NULL;
    gchar **strv = g_strdupv (args);
    gboolean ok = g_option_context_parse_strv (context, &strv, &error);

    if (ok)
      rep ("status\tok\n");
    else
      {
        rep ("status\tfail\t");
        if (error)
          {
            rep ("%s\t%d\t", g_quark_to_string (error->domain), error->code);
            rep_esc (error->message);
          }
        else
          rep ("none");
        rep ("\n");
      }
    rep ("argv\t%u\n", g_strv_length (strv));
    for (char **p = strv; *p; p++)
      {
        rep ("arg\t");
        rep_esc (*p);
        rep ("\n");
      }
    context_report (fixture);
    return ok ? 0 : 1;
  }
}
