// Real upstream Xfconf 4.21.2 client library smoke for wasm32.
// It exercises the GType/GValue code that runs without a daemon, then
// reports the real xfconf_init() result. No D-Bus or channel is faked.
#include <xfconf/xfconf.h>
#include <stdio.h>
#include <string.h>

int main(void) {
	GValue number = G_VALUE_INIT;
	GValue copy = G_VALUE_INIT;
	GValue negative = G_VALUE_INIT;
	GValue text = G_VALUE_INIT;
	GPtrArray *array;
	GValue *element;
	GError *error = NULL;
	gboolean valid;
	gboolean connected;

	// GValue table of the XfconfUint16 fundamental type (init, copy, get).
	g_value_init(&number, XFCONF_TYPE_UINT16);
	xfconf_g_value_set_uint16(&number, 4242);
	g_value_init(&copy, XFCONF_TYPE_UINT16);
	g_value_copy(&number, &copy);
	g_value_init(&negative, XFCONF_TYPE_INT16);
	xfconf_g_value_set_int16(&negative, -1234);

	// xfconf_array_free() unsets and frees every GValue element.
	array = g_ptr_array_new();
	element = g_new0(GValue, 1);
	g_value_init(element, XFCONF_TYPE_UINT16);
	xfconf_g_value_set_uint16(element, 7);
	g_ptr_array_add(array, element);
	xfconf_array_free(array);

	valid = xfconf_g_value_get_uint16(&number) == 4242
		&& xfconf_g_value_get_uint16(&copy) == 4242
		&& xfconf_g_value_get_int16(&negative) == -1234
		&& G_TYPE_IS_FUNDAMENTAL(XFCONF_TYPE_UINT16)
		&& strcmp(g_type_name(XFCONF_TYPE_UINT16), "XfconfUint16") == 0
		&& strcmp(g_type_name(XFCONF_TYPE_INT16), "XfconfInt16") == 0
		&& XFCONF_ERROR != 0;
	printf("%s xfconf uint16=%u copy=%u int16=%d types=%s,%s\n",
		valid ? "PASS" : "FAIL",
		xfconf_g_value_get_uint16(&number),
		xfconf_g_value_get_uint16(&copy),
		xfconf_g_value_get_int16(&negative),
		g_type_name(XFCONF_TYPE_UINT16),
		g_type_name(XFCONF_TYPE_INT16));

	// Upstream common/xfconf-types.c:register_transforms() registers its two
	// converters in swapped directions; report what this build does.
	g_value_init(&text, G_TYPE_STRING);
	g_value_transform(&number, &text);
	printf("NOTE xfconf uint16->string transform=%s\n",
		g_value_get_string(&text) != NULL ? g_value_get_string(&text) : "(null)");
	g_value_unset(&number);
	g_value_unset(&copy);
	g_value_unset(&negative);
	g_value_unset(&text);

	// xfconf_init() needs a session D-Bus connection to org.xfce.Xfconf.
	// Report the real outcome; a browser bus bridge does not exist yet.
	connected = xfconf_init(&error);
	if(connected) {
		printf("CONNECTED xfconf_init succeeded\n");
		xfconf_shutdown();
	} else {
		printf("BLOCKED xfconf_init: %s\n", error != NULL ? error->message : "unknown error");
		g_clear_error(&error);
	}
	return valid ? 0 : 1;
}
