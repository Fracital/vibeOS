// Web backend. Each call is EM_JS over the page DOM, on the thread that
// called it. The page keeps the id-to-node map. This is not the KrunkNative
// engine and it does not paint widgets.

#include "vibeos_dom.h"

#include <emscripten.h>

static int on_main;
static VibeDomCounts counts;

EM_JS(void, vibe_js_init, (void), {
	if (window.__vibeDom) return;
	var map = new Map();
	var next = 1;
	window.__vibeDom = {
		id: function(el) {
			if (!el) return 0;
			if (!el.__vibeId) {
				el.__vibeId = next++;
				map.set(el.__vibeId, el);
			}
			return el.__vibeId;
		},
		el: function(id) {
			return map.get(id) || null;
		}
	};
});

EM_JS(int, vibe_js_body, (void), {
	var el = (typeof document !== "undefined") ? document.body : null;
	if (!el || !window.__vibeDom) return 0;
	return window.__vibeDom.id(el);
});

EM_JS(int, vibe_js_by_id, (const char *id), {
	if (typeof document === "undefined" || !document.getElementById || !window.__vibeDom) return 0;
	var el = document.getElementById(UTF8ToString(id));
	return el ? window.__vibeDom.id(el) : 0;
});

EM_JS(int, vibe_js_create, (const char *tag, const char *id), {
	if (typeof document === "undefined" || !window.__vibeDom) return 0;
	var el = document.createElement(UTF8ToString(tag));
	var name = id ? UTF8ToString(id) : "";
	if (name) el.id = name;
	return window.__vibeDom.id(el);
});

EM_JS(void, vibe_js_append, (int parent, int child), {
	if (!window.__vibeDom) return;
	var p = window.__vibeDom.el(parent);
	var c = window.__vibeDom.el(child);
	if (p && c) p.appendChild(c);
});

EM_JS(void, vibe_js_set_text, (int id, const char *text), {
	if (!window.__vibeDom) return;
	var el = window.__vibeDom.el(id);
	if (!el) return;
	el.textContent = UTF8ToString(text);
});

EM_JS(int, vibe_js_get_text, (int id, char *buf, int n), {
	if (!window.__vibeDom) return -1;
	var el = window.__vibeDom.el(id);
	if (!el) return -1;
	var s = el.textContent || "";
	if (buf && n > 0) stringToUTF8(s, buf, n);
	return lengthBytesUTF8(s);
});

EMSCRIPTEN_KEEPALIVE
void vibe_dom_enter_main(void) { on_main = 1; }

int vibe_dom_on_main(void) { return on_main; }

void vibe_dom_counts(VibeDomCounts *out) {
	if (out) *out = counts;
}

VibeElem vibe_dom_body(void) {
	counts.body++;
	if (!on_main) return 0;
	vibe_js_init();
	return (VibeElem)vibe_js_body();
}

VibeElem vibe_dom_by_id(const char *id) {
	counts.by_id++;
	if (!on_main || !id) return 0;
	vibe_js_init();
	return (VibeElem)vibe_js_by_id(id);
}

VibeElem vibe_dom_create(const char *tag, const char *id_or_null) {
	counts.create++;
	if (!on_main || !tag || !tag[0]) return 0;
	vibe_js_init();
	return (VibeElem)vibe_js_create(tag, id_or_null);
}

void vibe_dom_append(VibeElem parent, VibeElem child) {
	counts.append++;
	if (!on_main || !parent || !child) return;
	vibe_js_init();
	vibe_js_append((int)parent, (int)child);
}

void vibe_dom_set_text(VibeElem elem, const char *text) {
	counts.set_text++;
	if (!on_main || !elem || !text) return;
	vibe_js_init();
	vibe_js_set_text((int)elem, text);
}

int vibe_dom_get_text(VibeElem elem, char *buf, size_t n) {
	counts.get_text++;
	if (!on_main || !elem) return -1;
	vibe_js_init();
	if (n > 2147483647u) n = 2147483647u;
	return vibe_js_get_text((int)elem, buf, (int)n);
}
