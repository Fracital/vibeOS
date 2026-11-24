// Main-thread DOM calls for the C kernel.
//
// An element handle is a uint32_t. 0 means no element. Every call runs on
// the main thread only: the page calls vibe_dom_enter_main on that thread
// first, and a call made before that returns 0 or does nothing.
//
// This is not a window manager. HTML still does windowing. GTK already
// draws widgets. The kernel uses the calls below to publish one status
// node, nothing else.
#ifndef VIBEOS_DOM_H
#define VIBEOS_DOM_H

#include <stddef.h>
#include <stdint.h>

typedef uint32_t VibeElem;

// The page calls this on the main thread before any other DOM call.
void vibe_dom_enter_main(void);
int vibe_dom_on_main(void);

// document.body. 0 when there is no document, or the call is off the main thread.
VibeElem vibe_dom_body(void);

// First element with this id that is in the document. A detached node is 0.
// A missing id is 0.
VibeElem vibe_dom_by_id(const char *id);

// A detached element. id may be NULL. 0 when the tag is empty or the call is refused.
VibeElem vibe_dom_create(const char *tag, const char *id_or_null);

void vibe_dom_append(VibeElem parent, VibeElem child);

// textContent, not HTML. A missing element is left alone.
void vibe_dom_set_text(VibeElem elem, const char *text);

// Bytes of text, not counting the terminator. The buffer is filled and
// terminated when n > 0, and truncated when the text does not fit.
// -1 when the element is missing. 0 is a present, empty element.
int vibe_dom_get_text(VibeElem elem, char *buf, size_t n);

typedef struct VibeDomCounts {
	unsigned body;
	unsigned by_id;
	unsigned create;
	unsigned append;
	unsigned set_text;
	unsigned get_text;
} VibeDomCounts;

// How many times each call was attempted, including ones the main-thread
// gate refused. The host check reads this. The kernel does not.
void vibe_dom_counts(VibeDomCounts *out);

// src/boot.c: publishes the status element. Main thread only; returns -1
// anywhere else, before touching the DOM.
int vibe_kernel_boot(void);

#endif
