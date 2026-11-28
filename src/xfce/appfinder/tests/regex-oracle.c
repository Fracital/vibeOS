/* Host GLib oracle for appfinder custom regex actions.
 * stdin: records of pattern NUL text NUL replacement NUL.
 * stdout: one JSON object per record, the way xfce_appfinder_actions_execute
 * uses g_regex_new (pattern, 0, 0), g_regex_match and
 * g_match_info_expand_references. Offsets are in characters. */
#include <glib.h>
#include <stdio.h>
#include <string.h>

static void
json_string (GString *out, const gchar *s)
{
  g_string_append_c (out, '"');
  for (const guchar *p = (const guchar *) s; *p; p++)
    {
      if (*p == '"' || *p == '\\')
        g_string_append_printf (out, "\\%c", *p);
      else if (*p < 0x20)
        g_string_append_printf (out, "\\u%04x", *p);
      else
        g_string_append_c (out, *p);
    }
  g_string_append_c (out, '"');
}

static gchar *
read_field (FILE *f)
{
  GString *s = g_string_new (NULL);
  int c;
  while ((c = fgetc (f)) != EOF && c != 0)
    g_string_append_c (s, c);
  if (c == EOF && s->len == 0)
    {
      g_string_free (s, TRUE);
      return NULL;
    }
  return g_string_free (s, FALSE);
}

int
main (void)
{
  for (;;)
    {
      gchar *pattern = read_field (stdin);
      if (pattern == NULL)
        break;
      gchar *text = read_field (stdin);
      gchar *repl = read_field (stdin);
      GString *out = g_string_new ("{");
      GError *err = NULL;
      GRegex *regex = g_regex_new (pattern, 0, 0, &err);
      if (regex == NULL)
        {
          g_string_append (out, "\"compile\":false,\"cerr\":");
          json_string (out, err->message);
          g_error_free (err);
        }
      else
        {
          GMatchInfo *mi = NULL;
          gboolean ok = g_regex_match (regex, text, 0, &mi);
          g_string_append_printf (out, "\"compile\":true,\"match\":%s", ok ? "true" : "false");
          if (ok)
            {
              gint n = g_match_info_get_match_count (mi);
              g_string_append (out, ",\"groups\":[");
              for (gint i = 0; i < n; i++)
                {
                  gint s, e;
                  if (i)
                    g_string_append_c (out, ',');
                  if (g_match_info_fetch_pos (mi, i, &s, &e) && s >= 0)
                    g_string_append_printf (out, "[%ld,%ld]",
                                            g_utf8_pointer_to_offset (text, text + s),
                                            g_utf8_pointer_to_offset (text, text + e));
                  else
                    g_string_append (out, "null");
                }
              g_string_append (out, "]");
              gchar *expanded = g_match_info_expand_references (mi, repl, &err);
              if (err != NULL)
                {
                  g_string_append (out, ",\"eerr\":");
                  json_string (out, err->message);
                  g_clear_error (&err);
                }
              else
                {
                  g_string_append (out, ",\"expand\":");
                  json_string (out, expanded ? expanded : "");
                }
              g_free (expanded);
            }
          g_match_info_free (mi);
          g_regex_unref (regex);
        }
      g_string_append (out, "}\n");
      fputs (out->str, stdout);
      g_string_free (out, TRUE);
      g_free (pattern);
      g_free (text);
      g_free (repl);
    }
  return 0;
}
