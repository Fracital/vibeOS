// Runtime smoke for upstream ATK 2.38.0, compiled with Emscripten.
// This exercises real ATK and GObject types, not an XFCE panel executable.
#include <atk/atk.h>
#include <stdio.h>
#include <string.h>

int main(void) {
	GObject *owner = g_object_new(G_TYPE_OBJECT, NULL);
	if (owner == NULL) {
		fputs("FAIL could not construct GObject owner\n", stderr);
		return 1;
	}

	AtkObject *accessible = atk_no_op_object_new(owner);
	if (accessible == NULL) {
		fputs("FAIL could not construct ATK accessible\n", stderr);
		g_object_unref(owner);
		return 1;
	}

	atk_object_set_name(accessible, "vibeOS native ATK probe");
	atk_object_set_role(accessible, ATK_ROLE_PANEL);
	AtkStateSet *states = atk_object_ref_state_set(accessible);
	const gboolean valid = G_TYPE_CHECK_INSTANCE_TYPE(accessible, ATK_TYPE_OBJECT)
		&& strcmp(atk_object_get_name(accessible), "vibeOS native ATK probe") == 0
		&& atk_object_get_role(accessible) == ATK_ROLE_PANEL
		&& states != NULL;
	printf("%s atk=%s role=%d name=%s states=%s\n",
		valid ? "PASS" : "FAIL",
		g_type_name(ATK_TYPE_OBJECT),
		(int)atk_object_get_role(accessible),
		atk_object_get_name(accessible),
		states != NULL ? "available" : "missing");

	if (states != NULL)
		g_object_unref(states);
	g_object_unref(accessible);
	g_object_unref(owner);
	return valid ? 0 : 1;
}
