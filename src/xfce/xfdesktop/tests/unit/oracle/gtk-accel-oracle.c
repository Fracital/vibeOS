/* Host oracle for common/gtk-accel.ts: runs a command script against the
 * real GTK 3 accel map and prints what the TS port must print.
 *
 *   cc -o gtk-accel-oracle gtk-accel-oracle.c $(pkg-config --cflags --libs gtk+-3.0)
 *   ./gtk-accel-oracle < script > expected
 *
 * Commands, one per line, fields separated by tabs:
 *   parse ACCEL          prints keyval, mods and gtk_accelerator_name
 *   add PATH ACCEL       xfce_gtk_accel_map_add_entries for one entry
 *   change PATH ACCEL R  gtk_accel_map_change_entry with replace R (0/1)
 *   load FILE            gtk_accel_map_load
 *   loadtext TEXT        the text (with \n escapes) through a temp file
 *   save                 prints the gtk_accel_map_save bytes
 *   lookup PATH          prints the entry or "none"
 *
 * Without a display gtk_accelerator_get_default_mod_mask answers
 * Control|Shift|Alt, so the oracle sets the mask a display's keymap
 * gives (GDK_MODIFIER_INTENT_DEFAULT_MOD_MASK), as the wasm guest has.
 * _gtk_get_primary_accel_mod () is 0 without a display (Control with
 * one), so "<Primary>" in the input becomes "<Control>" (same length, so
 * the parser takes the same steps) and every accelerator name GTK prints
 * is rewritten as gtk_accelerator_name () words it when Primary is
 * Control: "<Primary>" after "<Release>", no "<Control>".
 */
#include <gtk/gtk.h>
#include <glib/gstdio.h>
#include <stdio.h>
#include <string.h>

static gchar *
unescape(const gchar *text)
{
    GString *out = g_string_new(NULL);
    for (const gchar *p = text; *p; p++) {
        if (p[0] == '\\' && p[1] == 'n') {
            g_string_append_c(out, '\n');
            p++;
        } else if (p[0] == '\\' && p[1] == 't') {
            g_string_append_c(out, '\t');
            p++;
        } else if (p[0] == '\\' && p[1] == '\\') {
            g_string_append_c(out, '\\');
            p++;
        } else {
            g_string_append_c(out, *p);
        }
    }
    return g_string_free(out, FALSE);
}

static void
primary_to_control(gchar *text)
{
    for (gchar *p = text; *p; p++) {
        if (g_ascii_strncasecmp(p, "<primary>", 9) == 0)
            memcpy(p, "<Control>", 9);
    }
}

/* name is one gtk_accelerator_name () result */
static gchar *
control_to_primary(const gchar *name)
{
    const gchar *control = strstr(name, "<Control>");
    if (control == NULL)
        return g_strdup(name);
    GString *rest = g_string_new(NULL);
    g_string_append_len(rest, name, control - name);
    g_string_append(rest, control + 9);
    gboolean release = g_str_has_prefix(rest->str, "<Release>");
    g_string_insert(rest, release ? 9 : 0, "<Primary>");
    return g_string_free(rest, FALSE);
}

static void
save_to_stdout(void)
{
    gchar *name = NULL;
    gint fd = g_file_open_tmp("accel-oracle-XXXXXX", &name, NULL);
    close(fd);
    gtk_accel_map_save(name);
    gchar *contents = NULL;
    gsize len = 0;
    g_file_get_contents(name, &contents, &len, NULL);
    gchar **lines = g_strsplit(contents, "\n", -1);
    for (gint i = 0; lines[i] != NULL; i++) {
        gchar *sep = strstr(lines[i], "\" \"");
        gchar *end = sep != NULL ? strstr(sep + 3, "\")") : NULL;
        if (end != NULL) {
            gchar *accel = g_strndup(sep + 3, end - (sep + 3));
            gchar *fixed = control_to_primary(accel);
            *sep = '\0';
            printf("%s\" \"%s%s", lines[i], fixed, end);
            g_free(accel);
            g_free(fixed);
        } else {
            fputs(lines[i], stdout);
        }
        if (lines[i + 1] != NULL)
            putchar('\n');
    }
    g_strfreev(lines);
    printf("--end\n");
    g_unlink(name);
    g_free(contents);
    g_free(name);
}

int
main(int argc, char **argv)
{
    char line[8192];

    g_set_prgname("xfdesktop");
    gtk_init_check(NULL, NULL);
    gtk_accelerator_set_default_mod_mask(GDK_SHIFT_MASK | GDK_CONTROL_MASK | GDK_MOD1_MASK
                                         | GDK_SUPER_MASK | GDK_HYPER_MASK | GDK_META_MASK);

    while (fgets(line, sizeof(line), stdin) != NULL) {
        line[strcspn(line, "\n")] = '\0';
        gchar **f = g_strsplit(line, "\t", -1);
        if (f[0] == NULL) {
            g_strfreev(f);
            continue;
        }
        if (strcmp(f[0], "parse") == 0) {
            guint key = 0;
            GdkModifierType mods = 0;
            gchar *accel = unescape(f[1] ? f[1] : "");
            primary_to_control(accel);
            gtk_accelerator_parse(accel, &key, &mods);
            gchar *raw = gtk_accelerator_name(key, mods);
            gchar *name = control_to_primary(raw);
            printf("parse %s -> %u %u %s\n", f[1] ? f[1] : "", key, (guint)mods, name);
            g_free(raw);
            g_free(name);
            g_free(accel);
        } else if (strcmp(f[0], "add") == 0) {
            GtkAccelKey key;
            if (!gtk_accel_map_lookup_entry(f[1], &key)) {
                gchar *accel = g_strdup(f[2] ? f[2] : "");
                primary_to_control(accel);
                gtk_accelerator_parse(accel, &key.accel_key, &key.accel_mods);
                g_free(accel);
                gtk_accel_map_add_entry(f[1], key.accel_key, key.accel_mods);
            }
        } else if (strcmp(f[0], "change") == 0) {
            guint key = 0;
            GdkModifierType mods = 0;
            gchar *accel = g_strdup(f[2]);
            primary_to_control(accel);
            gtk_accelerator_parse(accel, &key, &mods);
            gboolean ok = gtk_accel_map_change_entry(f[1], key, mods, atoi(f[3]));
            printf("change %s %s -> %d\n", f[1], f[2], ok);
            g_free(accel);
        } else if (strcmp(f[0], "load") == 0) {
            gtk_accel_map_load(f[1]);
        } else if (strcmp(f[0], "loadtext") == 0) {
            gchar *name = NULL;
            gint fd = g_file_open_tmp("accel-oracle-XXXXXX", &name, NULL);
            gchar *text = unescape(f[1] ? f[1] : "");
            primary_to_control(text);
            if (write(fd, text, strlen(text)) < 0)
                return 1;
            close(fd);
            gtk_accel_map_load(name);
            g_unlink(name);
            g_free(name);
            g_free(text);
        } else if (strcmp(f[0], "save") == 0) {
            save_to_stdout();
        } else if (strcmp(f[0], "lookup") == 0) {
            GtkAccelKey key;
            if (gtk_accel_map_lookup_entry(f[1], &key))
                printf("lookup %s -> %u %u\n", f[1], key.accel_key, (guint)key.accel_mods);
            else
                printf("lookup %s -> none\n", f[1]);
        }
        fflush(stdout);
        g_strfreev(f);
    }
    return 0;
}
