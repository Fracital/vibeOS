// Real upstream libxfce4util 4.21.0 Emscripten WASM smoke.
// This library is a prerequisite of XFCE, not an XFCE session executable.
#include <libxfce4util/libxfce4util.h>
#include <stdio.h>
#include <string.h>

int main(void) {
	gchar *replaced = xfce_str_replace("vibeOS-XFCE", "XFCE", "desktop");
	gchar *utf8 = xfce_utf8_strndup("vibeOS-\342\230\203", -1);
	const char *version = xfce_version_string();
	const gboolean valid = replaced != NULL
		&& strcmp(replaced, "vibeOS-desktop") == 0
		&& utf8 != NULL
		&& strcmp(utf8, "vibeOS-\342\230\203") == 0
		&& version != NULL
		&& strcmp(version, "4.21") == 0;
	printf("%s xfceutil=%s replace=%s utf8=%s\n",
		valid ? "PASS" : "FAIL",
		version != NULL ? version : "missing",
		replaced != NULL ? replaced : "missing",
		utf8 != NULL ? utf8 : "missing");
	g_free(replaced);
	g_free(utf8);
	return valid ? 0 : 1;
}
