/* vibeOS: a GTK 3 window with an upstream VTE 0.76.6 VteTerminal on the
 * Broadway display (wasm/xfce/terminal-wasm/build-vte-terminal.sh, stage 3).
 *
 * The terminal is not attached to a pty: the text below goes through
 * vte_terminal_feed (), VTE's own parser and its cairo renderer, so this
 * program proves the widget (escape sequences, SGR colors, line drawing
 * characters, the monospace font) before any process runs in it. It prints
 * the terminal's grid size and the text VTE holds once the window is
 * mapped, so a smoke can compare it with what it fed.
 */
#include <gtk/gtk.h>
#include <vte/vte.h>

static const char demo_text[] =
	"\033[31mred\033[0m \033[32mgreen\033[0m \033[33myellow\033[0m "
	"\033[34mblue\033[0m \033[35mmagenta\033[0m \033[36mcyan\033[0m\r\n"
	"\033[41m  \033[42m  \033[43m  \033[44m  \033[45m  \033[46m  \033[47m  \033[0m\r\n"
	"\033[7mreverse\033[0m \033[4munderline\033[0m \033[1mbold\033[0m\r\n"
	"\342\224\214\342\224\200\342\224\200\342\224\220\r\n"
	"\342\224\202ok\342\224\202\r\n"
	"\342\224\224\342\224\200\342\224\200\342\224\230\r\n"
	"$ ";

static gboolean
report (gpointer data)
{
	VteTerminal *terminal = VTE_TERMINAL (data);
	char *text;

	text = vte_terminal_get_text_format (terminal, VTE_FORMAT_TEXT);
	g_print ("vte-demo: grid %ldx%ld, font %s\n",
	         vte_terminal_get_column_count (terminal),
	         vte_terminal_get_row_count (terminal),
	         pango_font_description_to_string (vte_terminal_get_font (terminal)));
	g_print ("vte-demo: text begin\n%s\nvte-demo: text end\n", text ? text : "");
	g_free (text);
	return G_SOURCE_REMOVE;
}

static void
on_map (GtkWidget *widget, gpointer data)
{
	g_timeout_add (500, report, data);
}

int
main (int argc, char **argv)
{
	GtkWidget *window, *terminal;
	PangoFontDescription *font;
	char *header;

	gtk_init (&argc, &argv);
	window = gtk_window_new (GTK_WINDOW_TOPLEVEL);
	gtk_window_set_title (GTK_WINDOW (window), "VTE demo");
	g_signal_connect (window, "destroy", G_CALLBACK (gtk_main_quit), NULL);

	terminal = vte_terminal_new ();
	font = pango_font_description_from_string ("DejaVu Sans Mono 11");
	vte_terminal_set_font (VTE_TERMINAL (terminal), font);
	pango_font_description_free (font);
	vte_terminal_set_size (VTE_TERMINAL (terminal), 60, 12);
	gtk_container_add (GTK_CONTAINER (window), terminal);
	header = g_strdup_printf ("\033[1mvibeOS VTE %u.%u.%u\033[0m on GTK Broadway\r\n",
	                          vte_get_major_version (), vte_get_minor_version (),
	                          vte_get_micro_version ());
	vte_terminal_feed (VTE_TERMINAL (terminal), header, -1);
	g_free (header);
	vte_terminal_feed (VTE_TERMINAL (terminal), demo_text, -1);
	g_signal_connect (terminal, "map", G_CALLBACK (on_map), terminal);

	/* GtkWindow asks a VteTerminal for its minimum size (one cell) before
	 * the font is measured; give the window room for the 60x12 grid */
	gtk_window_set_default_size (GTK_WINDOW (window), 640, 300);
	gtk_widget_show_all (window);
	gtk_main ();
	return 0;
}
