// Host stand-in for the page DOM, so the skeleton links without a browser.
// Handles are indexes into a fixed table. 0 is unused. A node is visible to
// vibe_dom_by_id only after it has been appended into the body, matching
// getElementById, which does not see a detached node.

#include "vibeos_dom.h"

#include <string.h>

enum { VIBE_DOM_MAX = 32, VIBE_DOM_TAG = 16, VIBE_DOM_ID = 64, VIBE_DOM_TEXT = 128 };

typedef struct DomSlot {
	int used;
	int in_doc;
	char tag[VIBE_DOM_TAG];
	char id[VIBE_DOM_ID];
	char text[VIBE_DOM_TEXT];
	VibeElem parent;
} DomSlot;

static DomSlot slots[VIBE_DOM_MAX];
static int on_main;
static VibeDomCounts counts;

void vibe_dom_enter_main(void) { on_main = 1; }

int vibe_dom_on_main(void) { return on_main; }

void vibe_dom_counts(VibeDomCounts *out) {
	if (out) *out = counts;
}

static VibeElem alloc_slot(void) {
	VibeElem i;
	// slot 1 is the body, so a create before the first body call cannot take it
	for (i = 2; i < VIBE_DOM_MAX; i++) {
		if (!slots[i].used) {
			memset(&slots[i], 0, sizeof slots[i]);
			slots[i].used = 1;
			return i;
		}
	}
	return 0;
}

static int live(VibeElem elem) {
	return elem > 0 && elem < VIBE_DOM_MAX && slots[elem].used;
}

VibeElem vibe_dom_body(void) {
	counts.body++;
	if (!on_main) return 0;
	if (!slots[1].used) {
		slots[1].used = 1;
		slots[1].in_doc = 1;
		memcpy(slots[1].tag, "body", 5);
	}
	return 1;
}

VibeElem vibe_dom_by_id(const char *id) {
	VibeElem i;
	counts.by_id++;
	if (!on_main || !id || !id[0]) return 0;
	for (i = 1; i < VIBE_DOM_MAX; i++) {
		if (!slots[i].used || !slots[i].in_doc) continue;
		if (strcmp(slots[i].id, id) == 0) return i;
	}
	return 0;
}

VibeElem vibe_dom_create(const char *tag, const char *id_or_null) {
	VibeElem elem;
	size_t n;
	counts.create++;
	if (!on_main || !tag || !tag[0]) return 0;
	n = strlen(tag);
	if (n >= (size_t)VIBE_DOM_TAG) return 0;
	if (id_or_null && strlen(id_or_null) >= (size_t)VIBE_DOM_ID) return 0;
	elem = alloc_slot();
	if (!elem) return 0;
	memcpy(slots[elem].tag, tag, n + 1);
	if (id_or_null && id_or_null[0]) memcpy(slots[elem].id, id_or_null, strlen(id_or_null) + 1);
	return elem;
}

void vibe_dom_append(VibeElem parent, VibeElem child) {
	counts.append++;
	if (!on_main || !live(parent) || !live(child) || parent == child) return;
	slots[child].parent = parent;
	if (slots[parent].in_doc) slots[child].in_doc = 1;
}

void vibe_dom_set_text(VibeElem elem, const char *text) {
	size_t n;
	counts.set_text++;
	if (!on_main || !live(elem) || !text) return;
	n = strlen(text);
	if (n >= (size_t)VIBE_DOM_TEXT) n = (size_t)VIBE_DOM_TEXT - 1;
	memcpy(slots[elem].text, text, n);
	slots[elem].text[n] = 0;
}

int vibe_dom_get_text(VibeElem elem, char *buf, size_t n) {
	size_t len;
	counts.get_text++;
	if (!on_main || !live(elem)) return -1;
	len = strlen(slots[elem].text);
	if (buf && n > 0) {
		size_t copy = len;
		if (copy >= n) copy = n - 1;
		memcpy(buf, slots[elem].text, copy);
		buf[copy] = 0;
	}
	return (int)len;
}
