// vh_node.c: node-level DOM access for a script runtime (vibeNative, rust/crates/vibe-box/src/native).
// html_dom.h hands out element handles only and destroys what it removes; a script DOM needs
// text and comment nodes, fragments, and nodes that survive removal because the script still
// holds them. Nodes are lexbor node pointers of the selected document (vibe_html_doc_select).
// Removed nodes stay allocated until their document closes.
#include "vibe_html.h"

#include <stdlib.h>
#include <string.h>

#include "dom.h"
#include "engine.h"

static Engine *eng(void) { return engine_get(); }
static Dom *dm(void) { return engine_dom(engine_get()); }

static lxb_dom_document_t *ldoc(void)
{
    Dom *d = dm();
    return d ? lxb_dom_interface_document(dom_document(d)) : NULL;
}

static char *dup_n(const char *s, size_t n)
{
    char *o = malloc(n + 1);
    if (!o) return NULL;
    if (n) memcpy(o, s, n);
    o[n] = 0;
    return o;
}

void vhn_free(void *p) { free(p); }

void *vhn_document(void) { return ldoc(); }

static void *elem_node(HtmlElem e)
{
    Dom *d = dm();
    return d && e ? dom_elem_node(d, e) : NULL;
}

void *vhn_root(void) { Dom *d = dm(); return d ? elem_node(dom_root(d)) : NULL; }
void *vhn_head(void) { Dom *d = dm(); return d ? elem_node(dom_head(d)) : NULL; }
void *vhn_body(void) { Dom *d = dm(); return d ? elem_node(dom_body(d)) : NULL; }

int vhn_type(const lxb_dom_node_t *n) { return n ? (int) n->type : 0; }
void *vhn_parent(const lxb_dom_node_t *n) { return n ? n->parent : NULL; }
void *vhn_first_child(const lxb_dom_node_t *n) { return n ? n->first_child : NULL; }
void *vhn_last_child(const lxb_dom_node_t *n) { return n ? n->last_child : NULL; }
void *vhn_next(const lxb_dom_node_t *n) { return n ? n->next : NULL; }
void *vhn_prev(const lxb_dom_node_t *n) { return n ? n->prev : NULL; }

// The element handle html_dom_* functions take (0 for other node types).
uint32_t vhn_elem(const lxb_dom_node_t *n) { return n && n->type == LXB_DOM_NODE_TYPE_ELEMENT ? dom_node_elem(dm(), n) : 0; }
void *vhn_from_elem(uint32_t e) { return elem_node(e); }

// Lower-case local name; namespace: 1 HTML, 2 SVG, 0 other.
const char *vhn_tag(lxb_dom_node_t *n, size_t *len, int *ns)
{
    if (!n || n->type != LXB_DOM_NODE_TYPE_ELEMENT) {
        if (len) *len = 0;
        return "";
    }
    if (ns) *ns = n->ns == LXB_NS_HTML ? 1 : n->ns == LXB_NS_SVG ? 2 : 0;
    return (const char *) lxb_dom_element_local_name(lxb_dom_interface_element(n), len);
}

void *vhn_create_element(const char *tag)
{
    Dom *d = dm();
    if (!d) return NULL;
    const HtmlElem e = dom_create_element(d, tag);
    return elem_node(e);
}

// createElementNS for SVG: parsed in an <svg> context so the element gets the SVG namespace
// and the parser's case fixups (foreignObject, viewBox).
void *vhn_create_svg_element(const char *tag)
{
    Dom *d = dm();
    lxb_dom_node_t *body = vhn_body();
    if (!d || !body || !tag) return NULL;
    char html[256];
    const int is_svg = !strcmp(tag, "svg");
    snprintf(html, sizeof html, is_svg ? "<svg></svg>" : "<svg><%s></%s></svg>", tag, tag);
    lxb_dom_node_t *frag = dom_node_parse_fragment(d, body, html, strlen(html));
    if (!frag) return NULL;
    lxb_dom_node_t *svg = frag->first_child;
    lxb_dom_node_t *n = is_svg ? svg : (svg ? svg->first_child : NULL);
    if (n) lxb_dom_node_remove(n);
    return n;
}

void *vhn_create_text(const char *s, size_t len)
{
    lxb_dom_document_t *doc = ldoc();
    return doc ? lxb_dom_interface_node(lxb_dom_document_create_text_node(doc, (const lxb_char_t *) s, len)) : NULL;
}

void *vhn_create_comment(const char *s, size_t len)
{
    lxb_dom_document_t *doc = ldoc();
    return doc ? lxb_dom_interface_node(lxb_dom_document_create_comment(doc, (const lxb_char_t *) s, len)) : NULL;
}

void *vhn_create_fragment(void)
{
    lxb_dom_document_t *doc = ldoc();
    return doc ? lxb_dom_interface_node(lxb_dom_document_create_document_fragment(doc)) : NULL;
}

void vhn_detach(lxb_dom_node_t *n)
{
    if (!n || !n->parent) return;
    engine_node_detaching(eng(), n);
    dom_node_detach(dm(), n);
}

static int is_ancestor_or_self(const lxb_dom_node_t *a, const lxb_dom_node_t *n)
{
    for (; n; n = n->parent) if (n == a) return 1;
    return 0;
}

// insertBefore(child, before) / appendChild (before NULL). A fragment's children move in order.
// Returns 0 for an insertion the DOM forbids (a node into itself or its descendant).
int vhn_insert(lxb_dom_node_t *parent, lxb_dom_node_t *child, lxb_dom_node_t *before)
{
    Dom *d = dm();
    if (!d || !parent || !child || child == before) return 0;
    if (before && before->parent != parent) before = NULL;
    if (is_ancestor_or_self(child, parent)) return 0;
    if (child->type == LXB_DOM_NODE_TYPE_DOCUMENT_FRAGMENT) {
        while (child->first_child) {
            lxb_dom_node_t *c = child->first_child;
            lxb_dom_node_remove(c);
            dom_node_register(d, c);
            dom_node_insert(d, parent, c, before);
        }
    } else {
        if (child->parent) vhn_detach(child);
        dom_node_register(d, child);
        dom_node_insert(d, parent, child, before);
    }
    engine_node_changed(eng(), parent);
    return 1;
}

// textContent getter (malloc'd; vhn_free).
char *vhn_text_get(lxb_dom_node_t *n, size_t *len)
{
    *len = 0;
    if (!n) return dup_n("", 0);
    if (n->type == LXB_DOM_NODE_TYPE_TEXT || n->type == LXB_DOM_NODE_TYPE_COMMENT) {
        const lxb_dom_character_data_t *cd = (const lxb_dom_character_data_t *) n;
        *len = cd->data.length;
        return dup_n((const char *) cd->data.data, cd->data.length);
    }
    size_t l = 0;
    lxb_char_t *t = lxb_dom_node_text_content(n, &l);
    if (!t) return dup_n("", 0);
    char *o = dup_n((const char *) t, l);
    *len = l;
    lxb_dom_document_destroy_text(n->owner_document, t);
    return o;
}

static void detach_children(lxb_dom_node_t *n)
{
    while (n->first_child) vhn_detach(n->first_child);
}

// textContent / Text.data setter.
void vhn_text_set(lxb_dom_node_t *n, const char *s, size_t len)
{
    Dom *d = dm();
    if (!d || !n) return;
    if (n->type == LXB_DOM_NODE_TYPE_TEXT || n->type == LXB_DOM_NODE_TYPE_COMMENT) {
        lxb_dom_character_data_t *cd = (lxb_dom_character_data_t *) n;
        if (cd->data.length == len && (len == 0 || !memcmp(cd->data.data, s, len))) return;
        if (n->parent && n->type == LXB_DOM_NODE_TYPE_TEXT) engine_node_detaching(eng(), n);
        lxb_dom_character_data_replace(cd, (const lxb_char_t *) s, len, 0, cd->data.length);
        if (n->type == LXB_DOM_NODE_TYPE_TEXT) dom_node_text_changed(d, n);
        return;
    }
    // one text child already: rewrite it in place (a clock, a counter) instead of a new node
    if (n->first_child && n->first_child == n->last_child && n->first_child->type == LXB_DOM_NODE_TYPE_TEXT && len) {
        vhn_text_set(n->first_child, s, len);
        return;
    }
    detach_children(n);
    if (len) vhn_insert(n, vhn_create_text(s, len), NULL);
    else engine_node_changed(eng(), n);
}

static char *serialize(lxb_dom_node_t *n, int outer, size_t *len)
{
    lexbor_str_t str = {0};
    *len = 0;
    const lxb_status_t st = outer ? lxb_html_serialize_tree_str(n, &str) : lxb_html_serialize_deep_str(n, &str);
    if (st != LXB_STATUS_OK || !str.data) return dup_n("", 0);
    char *o = dup_n((const char *) str.data, str.length);
    *len = str.length;
    lexbor_str_destroy(&str, n->owner_document->text, false);
    return o;
}

char *vhn_html_get(lxb_dom_node_t *n, int outer, size_t *len)
{
    if (!n) {
        *len = 0;
        return dup_n("", 0);
    }
    return serialize(n, outer, len);
}

static lxb_dom_node_t *parse_in(lxb_dom_node_t *ctx, const char *html, size_t len)
{
    Dom *d = dm();
    if (!d) return NULL;
    if (!ctx || ctx->type != LXB_DOM_NODE_TYPE_ELEMENT) ctx = vhn_body();
    return dom_node_parse_fragment(d, ctx, html, len);
}

// innerHTML setter: old children are detached (kept for scripts that hold them).
void vhn_html_set(lxb_dom_node_t *n, const char *html, size_t len)
{
    if (!n) return;
    detach_children(n);
    lxb_dom_node_t *frag = parse_in(n, html, len);
    if (frag) {
        vhn_insert(n, frag, NULL);
        lxb_dom_node_destroy(frag);
    } else {
        engine_node_changed(eng(), n);
    }
}

// The parsed nodes of `html` in a new detached fragment (template / range parsing, outerHTML).
void *vhn_parse(lxb_dom_node_t *ctx, const char *html, size_t len)
{
    lxb_dom_node_t *frag = parse_in(ctx, html, len);
    if (!frag) return NULL;
    lxb_dom_node_t *out = vhn_create_fragment();
    while (out && frag->first_child) {
        lxb_dom_node_t *c = frag->first_child;
        lxb_dom_node_remove(c);
        lxb_dom_node_insert_child(out, c);
    }
    lxb_dom_node_destroy(frag);
    return out;
}

// cloneNode(deep): the copy is detached and registered.
void *vhn_clone(lxb_dom_node_t *n, int deep)
{
    Dom *d = dm();
    if (!d || !n) return NULL;
    lxb_dom_node_t *c = lxb_dom_node_clone(n, deep != 0);
    if (!c) return NULL;
    // lexbor copies node->user (the engine's ElemData pointer): the copy must get its own
    for (lxb_dom_node_t *x = c; x;) {
        x->user = NULL;
        if (x->first_child) { x = x->first_child; continue; }
        while (x != c && !x->next) x = x->parent;
        if (x == c) break;
        x = x->next;
    }
    dom_node_register(d, c);
    return c;
}

// Attribute i of an element (name and value point into the node, valid until the next write).
int vhn_attr_at(lxb_dom_node_t *n, int i, const char **name, size_t *nlen, const char **value, size_t *vlen)
{
    if (!n || n->type != LXB_DOM_NODE_TYPE_ELEMENT) return 0;
    lxb_dom_attr_t *a = lxb_dom_element_first_attribute(lxb_dom_interface_element(n));
    for (int k = 0; a && k < i; k++) a = lxb_dom_element_next_attribute(a);
    if (!a) return 0;
    *name = (const char *) lxb_dom_attr_qualified_name(a, nlen);
    *value = (const char *) lxb_dom_attr_value(a, vlen);
    if (!*value) { *value = ""; *vlen = 0; }
    return 1;
}

// querySelectorAll under `root` (an element, or NULL for the document). out may be NULL to count.
int vhn_query_all(lxb_dom_node_t *root, const char *sel, void **out, int max)
{
    Dom *d = dm();
    if (!d || !sel) return 0;
    const HtmlElem r = root ? vhn_elem(root) : 0;
    if (root && !r) return 0;
    HtmlElem stack[256];
    HtmlElem *buf = max <= 256 ? stack : malloc(sizeof(HtmlElem) * (size_t) max);
    if (!buf) return 0;
    const int n = (int) dom_query_all(d, r, sel, out ? buf : NULL, out ? (size_t) max : 0);
    if (out) for (int i = 0; i < n && i < max; i++) out[i] = elem_node(buf[i]);
    if (buf != stack) free(buf);
    return n;
}

int vhn_matches(lxb_dom_node_t *n, const char *sel)
{
    const HtmlElem e = vhn_elem(n);
    return e && sel ? dom_matches(dm(), e, sel) : 0;
}

// Node holds `other` (Node.contains).
int vhn_contains(const lxb_dom_node_t *n, const lxb_dom_node_t *other)
{
    return n && other && is_ancestor_or_self(n, other);
}

// In the document (isConnected).
int vhn_connected(const lxb_dom_node_t *n)
{
    for (; n; n = n->parent) if (n->type == LXB_DOM_NODE_TYPE_DOCUMENT) return 1;
    return 0;
}

// getComputedStyle for the properties scripts read back (fonts copied onto popups, display and
// visibility checks, colors). Returns the length written, -1 for a property this does not know
// or an element with no computed style yet.
#include "css_types.h"
#include <stdio.h>

static int color_str(const CssColor c, char *buf, size_t n)
{
    if (c.a == 255) return snprintf(buf, n, "rgb(%d, %d, %d)", c.r, c.g, c.b);
    return snprintf(buf, n, "rgba(%d, %d, %d, %g)", c.r, c.g, c.b, c.a / 255.0);
}

int vibe_html_computed(uint32_t e, const char *prop, char *buf, size_t n)
{
    Engine *g = eng();
    Dom *d = dm();
    if (!g || !d || !prop || !buf || !n) return -1;
    engine_flush_style(g);
    ElemData *ed = dom_elem_data(d, e);
    if (!ed || !ed->computed) return -1;
    const CssComputed *s = ed->computed;
    static const char *displays[] = {"inline", "block", "none", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "table",
                                     "inline-table", "table-row", "table-cell", "table-row-group", "list-item", "contents", "flow-root"};
    static const char *positions[] = {"static", "relative", "absolute", "fixed", "sticky"};
    static const char *vis[] = {"visible", "hidden", "collapse"};
    static const char *fstyle[] = {"normal", "italic", "oblique"};
    if (!strcmp(prop, "display")) return snprintf(buf, n, "%s", s->display < 16 ? displays[s->display] : "block");
    if (!strcmp(prop, "position")) return snprintf(buf, n, "%s", s->position < 5 ? positions[s->position] : "static");
    if (!strcmp(prop, "visibility")) return snprintf(buf, n, "%s", s->visibility < 3 ? vis[s->visibility] : "visible");
    if (!strcmp(prop, "font-size")) return snprintf(buf, n, "%gpx", s->font_size);
    if (!strcmp(prop, "font-weight")) return snprintf(buf, n, "%d", s->font_weight);
    if (!strcmp(prop, "font-style")) return snprintf(buf, n, "%s", s->font_style < 3 ? fstyle[s->font_style] : "normal");
    if (!strcmp(prop, "opacity")) return snprintf(buf, n, "%g", s->opacity);
    if (!strcmp(prop, "z-index")) return snprintf(buf, n, "%d", s->z_index);
    if (!strcmp(prop, "color")) return color_str(s->color, buf, n);
    if (!strcmp(prop, "background-color")) return color_str(s->background_color, buf, n);
    if (!strcmp(prop, "font-family")) {
        size_t k = 0;
        buf[0] = 0;
        for (int i = 0; i < s->font_family_count && s->font_families[i]; i++) {
            const char *f = s->font_families[i];
            const int generic = !strcmp(f, "serif") || !strcmp(f, "sans-serif") || !strcmp(f, "monospace") || !strcmp(f, "cursive") ||
                                !strcmp(f, "fantasy") || !strcmp(f, "system-ui");
            const int w = snprintf(buf + k, k < n ? n - k : 0, generic ? "%s%s" : "%s\"%s\"", i ? ", " : "", f);
            if (w < 0) break;
            k += (size_t) w;
        }
        return (int) k;
    }
    if (!strcmp(prop, "line-height")) {
        if (s->line_height.kind == CSS_LEN_VALUE) return snprintf(buf, n, "%gpx", s->line_height.px);
        if (s->line_height.kind == CSS_LEN_NUMBER) return snprintf(buf, n, "%gpx", s->line_height.px * s->font_size);
        return snprintf(buf, n, "normal");
    }
    return -1;
}
