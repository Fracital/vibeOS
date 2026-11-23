// Real upstream GTK3/GObject behavior, without pretending a display exists.
// This is a native wasm32 dependency test, not an XFCE panel or session.
#include <gtk/gtk.h>
#include <stdio.h>

static void on_value_changed(GtkAdjustment *adjustment, gpointer data) {
	unsigned *changes = data;
	(void) adjustment;
	++*changes;
}

int main(void) {
	const gboolean version_ok = gtk_get_major_version() == 3
		&& gtk_get_minor_version() == 24;
	GtkAdjustment *adjustment = gtk_adjustment_new(5.0, 0.0, 10.0, 1.0, 2.0, 0.0);
	if (adjustment == NULL) {
		fputs("FAIL GTK Adjustment construction\n", stderr);
		return 1;
	}

	unsigned changes = 0;
	g_signal_connect(adjustment, "value-changed", G_CALLBACK(on_value_changed), &changes);
	gtk_adjustment_set_value(adjustment, 7.5);
	const double actual = gtk_adjustment_get_value(adjustment);
	const gboolean valid = version_ok
		&& GTK_IS_ADJUSTMENT(adjustment)
		&& actual > 7.49 && actual < 7.51 && changes == 1;
	printf("%s upstream GTK %u.%u.%u Adjustment value=%.2f changes=%u\n",
		valid ? "PASS" : "FAIL",
		gtk_get_major_version(), gtk_get_minor_version(), gtk_get_micro_version(),
		actual, changes);
	g_object_unref(adjustment);
	return valid ? 0 : 1;
}
