/* vibeOS: a single-application GTK runtime fills its vibeOS window.
 *
 * Thunar, Mousepad, xfce4-terminal, xfce4-appfinder and xfce4-settings each
 * run in a frame inside a vibeOS window, which has its own titlebar. GTK
 * always draws client-side decorations on Broadway (gtk_window_should_use_csd
 * () in gtk/gtkwindow.c returns TRUE for a Broadway display; only an
 * undecorated window, checked before that, gets none), and a new toplevel
 * is placed near (100,100), so each application floated inside the frame
 * under a second titlebar.
 *
 * With VIBEOS_FILL_FRAME=1 in the environment (the pages set it for
 * ?fill=1), the program's main window is made undecorated and maximized
 * before it is realized. gdk_broadway_window_maximize () moves it to (0,0)
 * at the screen size, which is the frame, and
 * _gdk_broadway_screen_size_changed () resizes every maximized toplevel when
 * the frame changes size, so the window follows the vibeOS window.
 *
 * Preferably the window is not realized yet, as realize decides about
 * client-side decorations. xfce4-terminal realizes its window before showing
 * it (terminal_window_add () realizes the screen so the grid size applies);
 * for such a window gtk_window_set_decorated () still drops the titlebar
 * buttons and the shadow (update_window_buttons (), update_shadow_width ()),
 * and a maximized window draws no frame. An emission hook on GtkWidget::show runs too late, because
 * GLib invokes a RUN_FIRST class closure before the emission hooks
 * (signal_emit_unlocked_R () in gobject/gsignal.c) and gtk_window_show ()
 * realizes and maps. So the show class handler is overridden for GtkWindow
 * (g_signal_override_class_handler ()) and chains up to the real one.
 *
 * A main window is a toplevel without a transient parent whose type hint is
 * NORMAL, or DIALOG for the first one the program shows: the settings
 * manager is an XfceTitledDialog. Dialogs keep their decorations and float.
 * The variable is installed after the real gtk_init () (GtkApplication
 * calls it from its startup handler, so the link wraps every entry point)
 * and then removed from the environment, so the programs this one starts
 * (the dialogs of the settings manager, the shell of the terminal) do not
 * inherit it. No constructor: GLib's own may not have run yet.
 *
 * With VIBEOS_GTK_WM=1 instead, vibeOS is the window manager of the
 * display: every GTK toplevel is a vibeOS window with vibeOS's titlebar
 * (docs/GTK_WINDOW_MANAGER.md). Then every toplevel that is not a popup,
 * NORMAL and DIALOG alike, is made undecorated before it is realized, and
 * nothing is maximized; vibeOS places and sizes the windows. A window with a
 * custom titlebar (gtk_window_set_titlebar (), usually a GtkHeaderBar) stays
 * decorated, because update_csd_visibility () in gtk/gtkwindow.c hides the
 * titlebar widget of an undecorated window and a header bar often holds
 * the window's own controls. It keeps its title bar and window buttons and
 * loses its shadow, margin and rounded corners (the CSS below, style class
 * vibeos-gtk-wm); vibeOS gives it a vibeOS window without a titlebar, so
 * there is one title bar, GTK's. The variable stays in the
 * environment: what the program starts is on the same display and is
 * managed too. VIBEOS_GTK_WM wins over VIBEOS_FILL_FRAME.
 *
 * Linked into the GTK programs of those runtimes with
 * -Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args
 * (docs/NATIVE_INTEGRATION.md, "Filling the frame"). */
#include <gtk/gtk.h>

void __real_gtk_init (int *argc, char ***argv);
gboolean __real_gtk_init_check (int *argc, char ***argv);
gboolean __real_gtk_init_with_args (gint *argc, gchar ***argv, const gchar *parameter_string,
                                    const GOptionEntry *entries, const gchar *translation_domain,
                                    GError **error);

static gboolean installed;
static gboolean main_window_shown;

static gboolean
is_main_window (GtkWindow *window)
{
	GdkWindowTypeHint hint = gtk_window_get_type_hint (window);

	if (gtk_window_get_window_type (window) != GTK_WINDOW_TOPLEVEL
	    || GTK_IS_OFFSCREEN_WINDOW (window)
	    || gtk_window_get_transient_for (window) != NULL
	    || gtk_widget_get_mapped (GTK_WIDGET (window)))
		return FALSE;
	return hint == GDK_WINDOW_TYPE_HINT_NORMAL
		|| (hint == GDK_WINDOW_TYPE_HINT_DIALOG && !main_window_shown);
}

/* broadwayd places a new toplevel created at (0,0) at (100,100)
 * (broadway_server_new_window () in gdk/broadway/broadway-server.c) and
 * reports that in a configure notify. When the maximize at map time is
 * applied before that notify arrives, GDK still believes the window is at
 * (0,0), sends no move, and then takes (100,100) from the notify. So a
 * maximized main window configured anywhere but the origin is moved back. */
static gboolean
fill_frame_configure (GtkWidget         *widget,
                      GdkEventConfigure *event,
                      gpointer           data)
{
	GdkWindow *gdk_window = gtk_widget_get_window (widget);

	if (gdk_window != NULL && event->window == gdk_window
	    && (gdk_window_get_state (gdk_window) & GDK_WINDOW_STATE_MAXIMIZED)
	    && (event->x != 0 || event->y != 0))
		gdk_window_move (gdk_window, 0, 0);
	return FALSE;
}

static void
fill_frame_show (GtkWidget *widget,
                 gpointer   data)
{
	GtkWindow *window = GTK_WINDOW (widget);

	if (is_main_window (window))
	{
		main_window_shown = TRUE;
		gtk_window_set_decorated (window, FALSE);
		gtk_window_maximize (window);
		g_signal_connect (window, "configure-event", G_CALLBACK (fill_frame_configure), NULL);
	}
	g_signal_chain_from_overridden_handler (widget);
}

/* a window that vibeOS frames: a toplevel, not a popup (GDK_WINDOW_TEMP
 * menus, tooltips and combo lists stay overlays) and not offscreen */
static gboolean
is_managed_window (GtkWindow *window)
{
	return gtk_window_get_window_type (window) == GTK_WINDOW_TOPLEVEL
		&& !GTK_IS_OFFSCREEN_WINDOW (window);
}

/* a window with a header bar keeps its title bar and buttons, but draws no
 * shadow, margin, border or rounded corner around itself: the surface is
 * exactly the window, which fills its frameless vibeOS window, and a press at
 * its edge reaches the vibeOS resize handles (get_shadow_width () in
 * gtk/gtkwindow.c measures the decoration node's margin and shadow) */
static const char wm_css[] =
	"window.vibeos-gtk-wm decoration { box-shadow: none; margin: 0; border-width: 0; border-radius: 0; }\n"
	"window.vibeos-gtk-wm headerbar.titlebar, window.vibeos-gtk-wm .titlebar { border-radius: 0; }\n";

/* vibeOS frames every toplevel that does not tell it otherwise, so the
 * decoration the program asked for is published with the toplevel's state.
 * GDK publishes no decorations (gdk_broadway_window_set_decorations () is
 * empty upstream), but the patched GDK ORs the GdkWindow data
 * "vibeos-broadway-flags" into the state it sends broadwayd, and its
 * set_type_hint publishes the state again
 * (wasm/xfce/xfw-broadway/gdkwindow-broadway-toplevels.inc.c). The bits are
 * BROADWAY_TOPLEVEL_STATE_UNDECORATED, _CLIENT_DECORATED and _STRUTS of
 * broadway-toplevel-protocol.h; broadwayd passes the low 16 bits through. */
#define BROADWAY_FLAGS_KEY "vibeos-broadway-flags"
#define STATE_UNDECORATED (1u << 7)
#define STATE_CLIENT_DECORATED (1u << 8)
#define STATE_STRUTS (1u << 9)
#define PUBLISHED_BITS (STATE_UNDECORATED | STATE_CLIENT_DECORATED | STATE_STRUTS)
#define DECORATION_KEY "vibeos-gtk-wm-decoration"

/* xfce4-panel's PanelWindow reserves the screen edge it is snapped to
 * (_NET_WM_STRUT_PARTIAL on X11) when its "enable-struts" property, the
 * "Reserve space on borders" option, is on and autohide is off
 * (panel_window_screen_struts_edge () in panel/panel-window.c). Broadway has
 * no struts, so that decision is published as STATE_STRUTS, and the panel's
 * geometry is the strut. Both properties are bound to the panel's xfconf
 * channel, so the bit follows the setting. */
static gboolean
reserves_edge (GtkWindow *window)
{
	GObjectClass *klass = G_OBJECT_GET_CLASS (window);
	gboolean struts = FALSE;
	guint autohide = 1;

	if (g_object_class_find_property (klass, "enable-struts") == NULL
	    || g_object_class_find_property (klass, "autohide-behavior") == NULL)
		return FALSE;
	g_object_get (window, "enable-struts", &struts, "autohide-behavior", &autohide, NULL);
	return struts && autohide == 0;
}

static void
publish_decoration (GtkWindow *window)
{
	GdkWindow *gdk_window = gtk_widget_get_window (GTK_WIDGET (window));
	guint32 bits = GPOINTER_TO_UINT (g_object_get_data (G_OBJECT (window), DECORATION_KEY));
	guint32 flags;

	if (gdk_window == NULL)
		return;
	if (reserves_edge (window))
		bits |= STATE_STRUTS;
	flags = GPOINTER_TO_UINT (g_object_get_data (G_OBJECT (gdk_window), BROADWAY_FLAGS_KEY));
	if ((flags & PUBLISHED_BITS) == (bits & PUBLISHED_BITS))
		return;
	flags = (flags & ~PUBLISHED_BITS) | (bits & PUBLISHED_BITS);
	g_object_set_data (G_OBJECT (gdk_window), BROADWAY_FLAGS_KEY, GUINT_TO_POINTER (flags));
	gdk_window_set_type_hint (gdk_window, gdk_window_get_type_hint (gdk_window));
}

/* after GtkWindow's realize, before show maps the window: broadwayd has the
 * bits when vibeOS decides about the frame */
static void
wm_realized (GtkWidget *widget,
             gpointer   data)
{
	publish_decoration (GTK_WINDOW (widget));
}

static void
wm_struts_changed (GObject    *object,
                   GParamSpec *pspec,
                   gpointer    data)
{
	publish_decoration (GTK_WINDOW (object));
}

/* The decision is taken at the first show only: from then on the window is
 * undecorated by this file, not by the program. A program that made its
 * window undecorated (the clock plugin's calendar, xfce_panel_plugin_popup_window
 * () in libxfce4panel, the drop-down terminal, xfce4-notifyd's bubbles) wants
 * no frame, as an X11 window manager draws none for it. A window with a
 * custom titlebar draws its own title bar and window buttons (client-side
 * decorations, _GTK_FRAME_EXTENTS on X11): vibeOS manages it without its
 * own titlebar. */
static void
remember_decoration (GtkWindow *window)
{
	guint32 bits;

	if (g_object_get_data (G_OBJECT (window), DECORATION_KEY) != NULL)
		return;
	bits = 1u << 31;
	if (!gtk_window_get_decorated (window))
		bits |= STATE_UNDECORATED;
	else if (gtk_window_get_titlebar (window) != NULL)
		bits |= STATE_CLIENT_DECORATED;
	g_object_set_data (G_OBJECT (window), DECORATION_KEY, GUINT_TO_POINTER (bits));
	g_signal_connect_after (window, "realize", G_CALLBACK (wm_realized), NULL);
	if (g_object_class_find_property (G_OBJECT_GET_CLASS (window), "enable-struts") != NULL)
	{
		g_signal_connect (window, "notify::enable-struts", G_CALLBACK (wm_struts_changed), NULL);
		g_signal_connect (window, "notify::autohide-behavior", G_CALLBACK (wm_struts_changed), NULL);
	}
}

static void
wm_show (GtkWidget *widget,
         gpointer   data)
{
	GtkWindow *window = GTK_WINDOW (widget);

	if (is_managed_window (window))
	{
		GtkWidget *titlebar = gtk_window_get_titlebar (window);

		remember_decoration (window);
		/* realized before show (xfce4-terminal realizes its window early) */
		publish_decoration (window);
		if (titlebar == NULL)
			gtk_window_set_decorated (window, FALSE);
		else
			gtk_style_context_add_class (gtk_widget_get_style_context (widget), "vibeos-gtk-wm");
	}
	g_signal_chain_from_overridden_handler (widget);
}

static void
install_window_manager (void)
{
	GtkCssProvider *provider = gtk_css_provider_new ();
	GdkScreen *screen = gdk_screen_get_default ();

	gtk_css_provider_load_from_data (provider, wm_css, -1, NULL);
	if (screen != NULL)
		gtk_style_context_add_provider_for_screen (screen, GTK_STYLE_PROVIDER (provider),
		                                           GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
	g_object_unref (provider);
	g_type_class_ref (GTK_TYPE_WINDOW);
	g_signal_override_class_handler ("show", GTK_TYPE_WINDOW, G_CALLBACK (wm_show));
}

static void
install (void)
{
	if (installed)
		return;
	installed = TRUE;
	if (g_strcmp0 (g_getenv ("VIBEOS_GTK_WM"), "1") == 0)
	{
		install_window_manager ();
		return;
	}
	if (g_strcmp0 (g_getenv ("VIBEOS_FILL_FRAME"), "1") != 0)
		return;
	g_unsetenv ("VIBEOS_FILL_FRAME");
	g_type_class_ref (GTK_TYPE_WINDOW);
	g_signal_override_class_handler ("show", GTK_TYPE_WINDOW, G_CALLBACK (fill_frame_show));
}

void
__wrap_gtk_init (int *argc, char ***argv)
{
	__real_gtk_init (argc, argv);
	install ();
}

gboolean
__wrap_gtk_init_check (int *argc, char ***argv)
{
	if (!__real_gtk_init_check (argc, argv))
		return FALSE;
	install ();
	return TRUE;
}

gboolean
__wrap_gtk_init_with_args (gint *argc, gchar ***argv, const gchar *parameter_string,
                           const GOptionEntry *entries, const gchar *translation_domain,
                           GError **error)
{
	if (!__real_gtk_init_with_args (argc, argv, parameter_string, entries, translation_domain, error))
		return FALSE;
	install ();
	return TRUE;
}
