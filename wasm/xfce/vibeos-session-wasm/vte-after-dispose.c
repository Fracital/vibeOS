/*
 * vibeOS session: property sets on a disposed VteTerminal in xfce4-terminal
 * (docs/VIBEOS_NATIVE_SESSION.md).
 *
 * VTE 0.76 (src/vtegtk.cc) drops its C++ widget in vte_terminal_dispose ()
 * and then chains up to gtk_widget_dispose (), which removes the terminal
 * from its GtkScrolledWindow. gtk_scrolled_window_remove () resets the
 * child's "hadjustment" and "vadjustment" with g_object_set (), and VTE's
 * setters throw std::runtime_error ("Widget is nullptr") for a terminal
 * without its widget. Natively the setters catch that and log it, so the
 * set does nothing. VTE in this build has no C++ exception catching, so the
 * throw aborted xfce4-terminal (status 134) every time its window closed.
 *
 * Linked into xfce4-terminal only, with -Wl,--wrap=gtk_widget_destroy and
 * -Wl,--wrap=g_object_set: gtk_widget_destroy () marks a VteTerminal before
 * it is disposed (the only way to dispose a widget that has a parent), and
 * g_object_set () on a marked VteTerminal does nothing, which is what the
 * native build ends up doing. Every other call is unchanged.
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later, like GTK.
 */
#include <gtk/gtk.h>

void __real_gtk_widget_destroy (GtkWidget *widget);

static GQuark
disposing_quark (void)
{
  static GQuark quark = 0;
  if (quark == 0)
    quark = g_quark_from_static_string ("vibeos-vte-disposing");
  return quark;
}

static gboolean
is_vte (gpointer object)
{
  static GType vte = 0;
  if (vte == 0)
    vte = g_type_from_name ("VteTerminal");
  return vte != 0 && object != NULL && G_TYPE_CHECK_INSTANCE_TYPE (object, vte);
}

void
__wrap_gtk_widget_destroy (GtkWidget *widget)
{
  if (is_vte (widget))
    g_object_set_qdata (G_OBJECT (widget), disposing_quark (), GINT_TO_POINTER (1));
  __real_gtk_widget_destroy (widget);
}

void
__wrap_g_object_set (gpointer object, const gchar *first_property_name, ...)
{
  va_list args;

  if (is_vte (object) && g_object_get_qdata (G_OBJECT (object), disposing_quark ()) != NULL)
    return;
  va_start (args, first_property_name);
  g_object_set_valist (object, first_property_name, args);
  va_end (args);
}
