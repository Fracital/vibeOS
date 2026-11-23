// Test an upstream libepoxy 1.5.10 utility in a real wasm32 binary.
// No graphical GL context or GTK/GDK display is initialized by this test.
#include <epoxy/common.h>
#include <stdio.h>

int main(void) {
	const char *extensions = "GL_EXT_texture GL_ARB_shader_objects GL_OES_FBO";
	const bool valid = epoxy_extension_in_string(extensions, "GL_ARB_shader_objects")
		&& epoxy_extension_in_string(extensions, "GL_OES_FBO")
		&& !epoxy_extension_in_string(extensions, "GL_ARB_shader")
		&& !epoxy_extension_in_string(extensions, "GL_OES_FB")
		&& !epoxy_extension_in_string(NULL, "GL_ARB_shader_objects")
		&& !epoxy_extension_in_string(extensions, NULL)
		&& !epoxy_extension_in_string("", "GL_ARB_shader_objects");
	puts(valid ? "PASS epoxy wasm32 extension token matching" :
		"FAIL epoxy wasm32 extension token matching");
	return valid ? 0 : 1;
}
