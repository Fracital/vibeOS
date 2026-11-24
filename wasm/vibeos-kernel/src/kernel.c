// The identity src/dom/kernel.ts gives the desktop user.

#include "vibeos_kernel.h"

VIBE_EXPORT const char *vibe_kernel_home(void) { return VIBE_HOME; }
VIBE_EXPORT unsigned vibe_kernel_uid(void) { return VIBE_UID; }
VIBE_EXPORT unsigned vibe_kernel_gid(void) { return VIBE_GID; }
VIBE_EXPORT const char *vibe_kernel_shell(void) { return VIBE_SHELL; }
