// Boot publishes one status element and nothing else. Windowing stays in
// the HTML desktop. Widget drawing stays in GTK. This is the main thread
// module; the filesystem runs in a worker (vibeos_kernel.h).

#include "vibeos_dom.h"
#include "vibeos_kernel.h"

#define VIBE_STATUS_ID "vibeos-kernel-status"

VIBE_EXPORT int vibe_kernel_boot(void) {
	VibeElem body;
	VibeElem status;
	if (!vibe_dom_on_main()) return -1;
	body = vibe_dom_body();
	status = vibe_dom_by_id(VIBE_STATUS_ID);
	if (status == 0) {
		if (body == 0) return -1;
		status = vibe_dom_create("div", VIBE_STATUS_ID);
		if (status == 0) return -1;
		vibe_dom_append(body, status);
	}
	vibe_dom_set_text(status, "ready");
	return 0;
}
