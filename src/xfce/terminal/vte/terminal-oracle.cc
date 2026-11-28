// Test-only VTE 0.76.6 VteTerminal oracle: the real libvte-2.91.a from the
// wasm build, driven through vtegtk.cc and the Terminal it wraps.
// SPDX-License-Identifier: LGPL-3.0-or-later
//
// There is no GDK display in Node, so the three GTK style calls VTE makes
// while constructing the widget are wrapped (see build-terminal-oracle.sh):
// VTE only adds its CSS provider and class to the style context and reads the
// cursor-aspect-ratio style property. Nothing that feeds, parses, stores or
// reports text touches the style context.
#include "config.h"
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include <gtk/gtk.h>
#include "vtegtk.hh"
#include "vteinternal.hh"
#include "vteregexinternal.hh"
#include "vteunistr.h"
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>

extern "C" GtkStyleContext* __wrap_gtk_widget_get_style_context(GtkWidget*) { return nullptr; }
extern "C" GtkStyle* __wrap__gtk_style_new_for_path(GdkScreen*, GtkWidgetPath*) { return nullptr; }
extern "C" void __wrap_gtk_widget_style_get(GtkWidget*, char const* first, ...)
{
	// 0.04 is the cursor-aspect-ratio GParamSpec default in vtegtk.cc
	va_list ap;
	va_start(ap, first);
	for (auto name = first; name; name = va_arg(ap, char const*)) {
		auto p = va_arg(ap, void*);
		if (strcmp(name, "cursor-aspect-ratio") == 0)
			*(float*)p = 0.04f;
	}
	va_end(ap);
}

// Widget's clipboards only exist once realized; widget_copy still fills
// Terminal::m_selection[], which is what the comparisons read
extern "C" void __wrap__ZN3vte8platform6Widget20clipboard_offer_dataENS0_13ClipboardTypeENS0_15ClipboardFormatE(void*, int, int) {}
extern vte::terminal::Terminal* _vte_terminal_get_impl(VteTerminal* terminal);

static std::string replies;
static std::string events;

static void out_str(std::string const& s)
{
	putchar('"');
	for (unsigned char c : s) {
		if (c == '"' || c == '\\') printf("\\%c", c);
		else if (c < 0x20 || c == 0x7f) printf("\\u%04x", c);
		else putchar(c);
	}
	putchar('"');
}
static std::string unhex(char const* h)
{
	std::string s;
	if (strcmp(h, "-") == 0) return s;
	for (; h[0] && h[1]; h += 2) {
		unsigned v;
		sscanf(h, "%2x", &v);
		s.push_back(char(v));
	}
	return s;
}
static void ev(std::string const& s) { if (!events.empty()) events += ","; events += s; }
static void commit_cb(VteTerminal*, char const* text, guint size, gpointer) { replies.append(text, size); }
static void bell_cb(VteTerminal*, gpointer) { ev("bell"); }
static void title_cb(VteTerminal*, gpointer) { ev("title"); }
static void cwd_cb(VteTerminal*, gpointer) { ev("cwd"); }
static void cwf_cb(VteTerminal*, gpointer) { ev("cwf"); }
static void contents_cb(VteTerminal*, gpointer) { ev("contents"); }
static void cursor_cb(VteTerminal*, gpointer) { ev("cursor"); }
static void selection_cb(VteTerminal*, gpointer) { ev("selection"); }
static void resize_cb(VteTerminal*, guint c, guint r, gpointer) { ev("resize " + std::to_string(c) + " " + std::to_string(r)); }
static void hover_cb(VteTerminal*, char const* uri, GdkRectangle*, gpointer) { ev(std::string("hover ") + (uri ? uri : "-")); }

// combining sequences print as their code points: the unistr ids depend
// on the order strings were first interned in the process
static void print_c(vteunistr c)
{
	if (c < VTE_UNISTR_START) { printf("%u", c); return; }
	auto s = g_string_new(nullptr);
	_vte_unistr_append_to_string(c, s);
	// a mark combined onto an empty cell keeps the NUL base
	auto first = true;
	for (auto p = s->str; p < s->str + s->len; p = g_utf8_next_char(p)) { printf(first ? "%u" : "+%u", g_utf8_get_char(p)); first = false; }
	g_string_free(s, true);
}
static void dump_row(VteRowData const* r)
{
	printf("\"%u:%u:%u", r->len, r->attr.soft_wrapped, r->attr.bidi_flags);
	for (unsigned i = 0; i < r->len; ++i) {
		auto const& c = r->cells[i];
		putchar(';');
		print_c(c.c);
		printf(",%u,%llu,%u", c.attr.attr, (unsigned long long)c.attr.colors(), c.attr.hyperlink_idx);
	}
	putchar('"');
}
static void dump_cell(VteCell const& c)
{
	printf("\"%u,%u,%llu,%u\"", c.c, c.attr.attr, (unsigned long long)c.attr.colors(), c.attr.hyperlink_idx);
}
static void dump_screen(vte::terminal::Terminal* t, VteScreen* s)
{
	auto ring = s->row_data;
	printf("{\"cur\":[%ld,%ld,%d],\"ins\":%ld,\"sd\":%g,\"ring\":[%lu,%lu,%lu],\"saved\":[%ld,%ld,%d,%d,%d,",
	       s->cursor.row, s->cursor.col, s->cursor_advanced_by_graphic_character ? 1 : 0,
	       s->insert_delta, s->scroll_delta,
	       (unsigned long)ring->delta(), (unsigned long)ring->length(), (unsigned long)ring->next(),
	       s->saved.cursor.row, s->saved.cursor.col, s->saved.cursor_advanced_by_graphic_character ? 1 : 0,
	       s->saved.reverse_mode ? 1 : 0, s->saved.origin_mode ? 1 : 0);
	dump_cell(s->saved.defaults);
	putchar(',');
	dump_cell(s->saved.color_defaults);
	printf(",%d,%d,%d],\"rows\":[", s->saved.character_replacements[0], s->saved.character_replacements[1],
	       int(s->saved.character_replacement - t->m_character_replacements));
	for (auto i = ring->delta(); i < ring->next(); ++i) {
		if (i != ring->delta()) putchar(',');
		dump_row(ring->index(i));
	}
	printf("]}");
}
static void dump(VteTerminal* w, vte::terminal::Terminal* t)
{
	printf("{\"size\":[%ld,%ld],\"alt\":%d,\"normal\":", t->m_column_count, t->m_row_count,
	       t->m_screen == &t->m_alternate_screen ? 1 : 0);
	dump_screen(t, &t->m_normal_screen);
	printf(",\"alternate\":");
	dump_screen(t, &t->m_alternate_screen);
	printf(",\"modes\":[%u,%u],\"region\":[%d,%d,%d,%d],\"tabs\":[",
	       (unsigned)t->m_modes_ecma.get_modes(), (unsigned)t->m_modes_private.get_modes(),
	       t->m_scrolling_region.top(), t->m_scrolling_region.bottom(),
	       t->m_scrolling_region.left(), t->m_scrolling_region.right());
	auto first = true;
	for (auto i = 0; i < t->m_column_count; ++i)
		if (t->m_tabstops.get(i)) { printf(first ? "%d" : ",%d", i); first = false; }
	printf("],\"defaults\":");
	dump_cell(t->m_defaults);
	printf(",\"colorDefaults\":");
	dump_cell(t->m_color_defaults);
	printf(",\"charsets\":[%d,%d,%d],\"cursorStyle\":%d,\"lastGraphic\":%u,\"title\":",
	       t->m_character_replacements[0], t->m_character_replacements[1],
	       int(t->m_character_replacement - t->m_character_replacements),
	       int(t->m_cursor_style), t->m_last_graphic_character);
	out_str(t->m_window_title);
	printf(",\"titleStack\":[");
	for (size_t i = 0; i < t->m_window_title_stack.size(); ++i) {
		if (i) putchar(',');
		out_str(t->m_window_title_stack[i]);
	}
	printf("],\"cwd\":");
	out_str(t->m_current_directory_uri);
	printf(",\"cwf\":");
	out_str(t->m_current_file_uri);
	printf(",\"palette\":[");
	first = true;
	for (auto i = 0; i < VTE_PALETTE_SIZE; ++i) {
		auto const& e = t->m_palette[i].sources[VTE_COLOR_SOURCE_ESCAPE];
		if (!e.is_set) continue;
		printf(first ? "\"%d:%04x%04x%04x\"" : ",\"%d:%04x%04x%04x\"", i, e.color.red, e.color.green, e.color.blue);
		first = false;
	}
	printf("],\"replies\":");
	out_str(replies);
	printf(",\"events\":\"%s\"}\n", events.c_str());
	replies.clear();
	events.clear();
}

static VteTerminal* create(long columns, long rows, long scrollback)
{
	auto t = VTE_TERMINAL(vte_terminal_new());
	g_object_ref_sink(t);
	g_signal_connect(t, "commit", G_CALLBACK(commit_cb), nullptr);
	g_signal_connect(t, "bell", G_CALLBACK(bell_cb), nullptr);
	g_signal_connect(t, "window-title-changed", G_CALLBACK(title_cb), nullptr);
	g_signal_connect(t, "current-directory-uri-changed", G_CALLBACK(cwd_cb), nullptr);
	g_signal_connect(t, "current-file-uri-changed", G_CALLBACK(cwf_cb), nullptr);
	g_signal_connect(t, "contents-changed", G_CALLBACK(contents_cb), nullptr);
	g_signal_connect(t, "cursor-moved", G_CALLBACK(cursor_cb), nullptr);
	g_signal_connect(t, "selection-changed", G_CALLBACK(selection_cb), nullptr);
	g_signal_connect(t, "resize-window", G_CALLBACK(resize_cb), nullptr);
	g_signal_connect(t, "hyperlink-hover-uri-changed", G_CALLBACK(hover_cb), nullptr);
	vte_terminal_set_size(t, columns, rows);
	vte_terminal_set_scrollback_lines(t, scrollback);
	return t;
}

static void selection(VteTerminal* w, vte::terminal::Terminal* t)
{
	auto text = vte_terminal_get_text_selected(w, VTE_FORMAT_TEXT);
	auto html = vte_terminal_get_text_selected(w, VTE_FORMAT_HTML);
	auto const& s = t->m_selection_resolved;
	// an empty span's coordinates are never read by VTE
	auto const empty = s.empty();
	printf("{\"has\":%d,\"span\":[%ld,%ld,%ld,%ld],\"text\":", vte_terminal_get_has_selection(w),
	       empty ? -1 : s.start_row(), empty ? -1 : s.start_column(), empty ? -1 : s.end_row(), empty ? -1 : s.end_column());
	out_str(text ? text : "");
	printf(",\"html\":");
	out_str(html ? html : "");
	printf("}\n");
	g_free(text);
	g_free(html);
}

int main(int argc, char** argv)
{
	FILE* input = argc > 1 ? fopen(argv[1], "r") : nullptr;
	if (!input)
		return 2;
	g_log_set_writer_func([](GLogLevelFlags, GLogField const*, gsize, gpointer) { return G_LOG_WRITER_HANDLED; }, nullptr, nullptr);
	VteTerminal* w = nullptr;
	vte::terminal::Terminal* t = nullptr;
	char line[1 << 16];
	while (fgets(line, sizeof line, input)) {
		char op = line[0];
		char* arg = line + 1;
		auto nl = strchr(arg, '\n');
		if (nl) *nl = 0;
		long a = 0, b = 0, c = 0, d = 0;
		char s[1 << 15];
		switch (op) {
		case 'n':
			if (w) g_object_unref(w);
			sscanf(arg, "%ld%ld%ld", &a, &b, &c);
			w = create(a, b, c);
			t = _vte_terminal_get_impl(w);
			replies.clear();
			events.clear();
			break;
		case 'f': {
			sscanf(arg, "%s", s);
			auto data = unhex(s);
			vte_terminal_feed(w, data.data(), data.size());
			if (!t->m_incoming_queue.empty())
				t->process_incoming();
			// the next process() pass, with an empty queue, emits what
			// process_incoming queued after its own emit_pending_signals
			t->emit_pending_signals();
			break;
		}
		case 'K': {
			sscanf(arg, "%s", s);
			auto data = unhex(s);
			vte_terminal_feed_child(w, data.data(), data.size());
			break;
		}
		case 'z': sscanf(arg, "%ld%ld", &a, &b); vte_terminal_set_size(w, a, b); t->emit_pending_signals(); break;
		case 'k': sscanf(arg, "%ld", &a); vte_terminal_set_scrollback_lines(w, a); break;
		case 'w': sscanf(arg, "%ld", &a); vte_terminal_set_rewrap_on_resize(w, a); break;
		case 'h': sscanf(arg, "%ld", &a); vte_terminal_set_allow_hyperlink(w, a); break;
		case 'c': sscanf(arg, "%ld%ld", &a, &b); t->m_cell_width = t->m_cell_width_unscaled = a; t->m_cell_height = t->m_cell_height_unscaled = b; break;
		case 'a': sscanf(arg, "%ld%ld", &a, &b); t->set_allocated_rect({0, 0, int(a), int(b)}); break;
		case 'F':
			sscanf(arg, "%ld", &a);
			t->m_has_focus = a;
			t->maybe_feed_focus_event(a);
			break;
		case 'v': sscanf(arg, "%ld", &a); t->queue_adjustment_value_changed_clamped(a); t->emit_pending_signals(); break;
		case 'd': dump(w, t); break;
		case 'T': {
			sscanf(arg, "%ld%ld%ld%ld", &a, &b, &c, &d);
			auto text = vte_terminal_get_text_range_format(w, VTE_FORMAT_TEXT, a, b, c, d, nullptr);
			auto html = vte_terminal_get_text_range_format(w, VTE_FORMAT_HTML, a, b, c, d, nullptr);
			printf("{\"text\":");
			out_str(text ? text : "");
			printf(",\"html\":");
			out_str(html ? html : "");
			printf("}\n");
			g_free(text);
			g_free(html);
			break;
		}
		case 'g': {
			unsigned flags = 0;
			sscanf(arg, "%s%u", s, &flags);
			auto pattern = unhex(s);
			GError* error = nullptr;
			auto regex = pattern.empty() ? nullptr : vte_regex_new_for_search(pattern.data(), pattern.size(), flags, &error);
			if (error) { printf("{\"error\":"); out_str(error->message); printf("}\n"); g_error_free(error); break; }
			vte_terminal_search_set_regex(w, regex, 0);
			if (regex) vte_regex_unref(regex);
			printf("{\"ok\":1}\n");
			break;
		}
		case 'W': sscanf(arg, "%ld", &a); vte_terminal_search_set_wrap_around(w, a); break;
		case 'N': printf("{\"found\":%d}\n", vte_terminal_search_find_next(w)); selection(w, t); break;
		case 'P': printf("{\"found\":%d}\n", vte_terminal_search_find_previous(w)); selection(w, t); break;
		case 'A': vte_terminal_select_all(w); selection(w, t); break;
		case 'U': vte_terminal_unselect_all(w); selection(w, t); break;
		case 'S': selection(w, t); break;
		case 'R': sscanf(arg, "%ld%ld", &a, &b); vte_terminal_reset(w, a, b); break;
		case 'r': {
			unsigned flags = 0;
			sscanf(arg, "%s%u", s, &flags);
			auto pattern = unhex(s);
			GError* error = nullptr;
			auto regex = vte_regex_new_for_match(pattern.data(), pattern.size(), flags, &error);
			if (error) { printf("{\"error\":"); out_str(error->message); printf("}\n"); g_error_free(error); break; }
			printf("{\"tag\":%d}\n", vte_terminal_match_add_regex(w, regex, 0));
			vte_regex_unref(regex);
			break;
		}
		case 'X': sscanf(arg, "%ld", &a); vte_terminal_match_remove(w, a); break;
		case 'm': {
			sscanf(arg, "%ld%ld", &a, &b);
			int tag = -1;
			// the view's draw updates the ringview before any match check
			t->ringview_update();
			auto match = vte_terminal_match_check(w, a, b, &tag);
			printf("{\"match\":");
			out_str(match ? match : "");
			printf(",\"tag\":%d}\n", match ? tag : -1);
			g_free(match);
			break;
		}
		case 'x': sscanf(arg, "%s", s); vte_terminal_set_word_char_exceptions(w, unhex(s).c_str()); break;
		case 'e': {
			sscanf(arg, "%s", s);
			GError* error = nullptr;
			auto ok = vte_terminal_set_encoding(w, unhex(s).c_str(), &error);
			printf("{\"ok\":%d,\"encoding\":", ok);
			out_str(vte_terminal_get_encoding(w) ? vte_terminal_get_encoding(w) : "");
			printf(",\"error\":");
			out_str(error ? error->message : "");
			printf("}\n");
			if (error) g_error_free(error);
			break;
		}
		case 'B': sscanf(arg, "%ld", &a); vte_terminal_set_bold_is_bright(w, a); break;
		case 'Y': sscanf(arg, "%ld", &a); vte_terminal_set_cjk_ambiguous_width(w, a); break;
		case 'o': sscanf(arg, "%ld", &a); vte_terminal_set_scroll_on_output(w, a); break;
		case 'q': sscanf(arg, "%ld", &a); vte_terminal_set_audible_bell(w, a); break;
		case 'I': sscanf(arg, "%ld", &a); vte_terminal_set_input_enabled(w, a); break;
		case 'p': {
			// pcre2_compile/pcre2_match as regex.cc and vte.cc call them, with
			// VTE's match context limits; offsets printed in code points
			char subj[1 << 15];
			unsigned flags = 0, opts = 0, start = 0;
			sscanf(arg, "%s%u%s%u%u", s, &flags, subj, &start, &opts);
			auto pattern = unhex(s), subject = unhex(subj);
			auto cps = [&](size_t bytes) { long n = 0; for (size_t k = 0; k < bytes && k < subject.size(); ++k) if ((subject[k] & 0xC0) != 0x80) ++n; return n; };
			size_t bstart = 0; for (unsigned n = 0; bstart < subject.size() && n < start; ) { ++bstart; if (bstart >= subject.size() || (subject[bstart] & 0xC0) != 0x80) ++n; }
			int errcode; PCRE2_SIZE erroffset;
			auto code = pcre2_compile_8((PCRE2_SPTR8)pattern.data(), pattern.size(),
				flags | PCRE2_UTF | (flags & PCRE2_UTF ? PCRE2_NO_UTF_CHECK : 0) | PCRE2_NEVER_BACKSLASH_C | PCRE2_USE_OFFSET_LIMIT,
				&errcode, &erroffset, nullptr);
			if (!code) { printf("{\"rc\":\"compile\",\"offset\":%zu}\n", erroffset); break; }
			auto ctx = pcre2_match_context_create_8(nullptr);
			pcre2_set_match_limit_8(ctx, 65536);
			pcre2_set_recursion_limit_8(ctx, 64);
			auto md = pcre2_match_data_create_8(256, nullptr);
			int rc = pcre2_match_8(code, (PCRE2_SPTR8)subject.data(), subject.size(), bstart, opts | PCRE2_NO_UTF_CHECK, md, ctx);
			auto ov = pcre2_get_ovector_pointer_8(md);
			printf("{\"rc\":%d,\"ovector\":[", rc);
			if (rc > 0) for (int k = 0; k < rc * 2; ++k) printf(k ? ",%ld" : "%ld", ov[k] == PCRE2_UNSET ? -1L : cps(ov[k]));
			printf("]}\n");
			pcre2_match_data_free_8(md); pcre2_match_context_free_8(ctx); pcre2_code_free_8(code);
			break;
		}
		case 'Z': {
			char name[64];
			double v = 0;
			sscanf(arg, "%63s%lf", name, &v);
			std::string n{name};
			if (n == "font_scale") vte_terminal_set_font_scale(w, v);
			else if (n == "cell_width_scale") vte_terminal_set_cell_width_scale(w, v);
			else if (n == "cell_height_scale") vte_terminal_set_cell_height_scale(w, v);
			else if (n == "cursor_shape") vte_terminal_set_cursor_shape(w, VteCursorShape(int(v)));
			else if (n == "cursor_blink_mode") vte_terminal_set_cursor_blink_mode(w, VteCursorBlinkMode(int(v)));
			else if (n == "text_blink_mode") vte_terminal_set_text_blink_mode(w, VteTextBlinkMode(int(v)));
			else if (n == "backspace_binding") vte_terminal_set_backspace_binding(w, VteEraseBinding(int(v)));
			else if (n == "delete_binding") vte_terminal_set_delete_binding(w, VteEraseBinding(int(v)));
			else if (n == "allow_bold") vte_terminal_set_allow_bold(w, v != 0);
			else if (n == "mouse_autohide") vte_terminal_set_mouse_autohide(w, v != 0);
			else if (n == "scroll_on_keystroke") vte_terminal_set_scroll_on_keystroke(w, v != 0);
			else if (n == "enable_sixel") vte_terminal_set_enable_sixel(w, v != 0);
			else if (n == "word_char_exceptions_null") vte_terminal_set_word_char_exceptions(w, nullptr);
			else { fprintf(stderr, "unknown setting %s\n", name); return 4; }
			break;
		}
		case 'G': {
			auto word = vte_terminal_get_word_char_exceptions(w);
			printf("{\"word\":");
			if (word) out_str(word); else printf("null");
			printf(",\"fontScale\":%g,\"cellWidthScale\":%g,\"cellHeightScale\":%g,\"cursorShape\":%d,\"cursorBlinkMode\":%d,\"textBlinkMode\":%d,"
			       "\"backspace\":%d,\"delete\":%d,\"allowBold\":%d,\"boldIsBright\":%d,\"audibleBell\":%d,\"mouseAutohide\":%d,\"scrollOnKeystroke\":%d,"
			       "\"scrollOnOutput\":%d,\"rewrap\":%d,\"inputEnabled\":%d,\"sixel\":%d,\"cjk\":%d,\"scrollback\":%ld,\"decscusrShape\":%d,"
			       "\"decscusrBlink\":%d,\"cursorBlinks\":%d,\"hasSelection\":%d,\"columns\":%ld,\"rows\":%ld}\n",
			       vte_terminal_get_font_scale(w), vte_terminal_get_cell_width_scale(w), vte_terminal_get_cell_height_scale(w),
			       vte_terminal_get_cursor_shape(w), vte_terminal_get_cursor_blink_mode(w), vte_terminal_get_text_blink_mode(w),
			       int(t->m_backspace_binding), int(t->m_delete_binding), vte_terminal_get_allow_bold(w), vte_terminal_get_bold_is_bright(w),
			       vte_terminal_get_audible_bell(w), vte_terminal_get_mouse_autohide(w), vte_terminal_get_scroll_on_keystroke(w),
			       vte_terminal_get_scroll_on_output(w), vte_terminal_get_rewrap_on_resize(w), vte_terminal_get_input_enabled(w),
			       vte_terminal_get_enable_sixel(w), vte_terminal_get_cjk_ambiguous_width(w), vte_terminal_get_scrollback_lines(w),
			       int(t->decscusr_cursor_shape()), int(t->decscusr_cursor_blink()), t->m_cursor_blinks ? 1 : 0,
			       vte_terminal_get_has_selection(w), vte_terminal_get_column_count(w), vte_terminal_get_row_count(w));
			break;
		}
		case 'H': {
			// the pointer at view coordinates (x, y) over the widget, as
			// widget_mouse_motion leaves it before hyperlink_hilite_update
			sscanf(arg, "%ld%ld", &a, &b);
			t->m_mouse_last_position = vte::view::coords(a, b);
			t->m_mouse_cursor_over_widget = true;
			t->hyperlink_hilite_update();
			printf("{\"hoverIdx\":%u}\n", t->m_hyperlink_hover_idx);
			break;
		}
		case 'L': {
			sscanf(arg, "%ld%ld", &a, &b);
			t->ringview_update();
			auto uri = t->hyperlink_check(a, b);
			printf("{\"uri\":");
			if (uri) out_str(uri); else printf("null");
			printf("}\n");
			g_free(uri);
			break;
		}
		case '#': break;
		default:
			fprintf(stderr, "unknown op %c\n", op);
			return 3;
		}
		fflush(stdout);
	}
	return 0;
}
