// GNU Readline 8.2, text.c: character/word movement and editing.
// The Dusk buffer uses code points rather than multibyte byte offsets.
export const TEXT = String.raw`
    const rl_wordchar = ch => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
    const rl_forward_word = (count = 1, point = this.cursor, cs = chars()) => {
      if (count < 0) return rl_backward_word(-count, point, cs);
      while (count-- > 0 && point < cs.length) {
        while (point < cs.length && !rl_wordchar(cs[point])) point++;
        while (point < cs.length && rl_wordchar(cs[point])) point++;
      }
      return point;
    };
    const rl_backward_word = (count = 1, point = this.cursor, cs = chars()) => {
      if (count < 0) return rl_forward_word(-count, point, cs);
      while (count-- > 0 && point > 0) {
        while (point > 0 && !rl_wordchar(cs[point - 1])) point--;
        while (point > 0 && rl_wordchar(cs[point - 1])) point--;
      }
      return point;
    };
    const rl_replace_text = (from, to, text, point = from + Array.from(text).length, kind = "edit") => {
      const cs = chars();
      const next = cs.slice(0, from).join("") + text + cs.slice(to).join("");
      if (next !== this.buffer) {
        rl_add_undo(kind);
        replaceLine(next);
        if (this.mark > to) this.mark += Array.from(text).length - (to - from);
        else if (this.mark > from) this.mark = from;
      }
      moveTo(point);
    };
    const rl_insert = (text, count = 1, kind = "insert") => {
      if (count <= 0) return;
      if (count > 100000) { echo("\x07"); return; }
      const str = text.repeat(count);
      if (!str) return;
      rl_add_undo(kind);
      insertText(str);
    };
    const rl_rubout = (count = 1) => {
      if (count < 0) return rl_delete(-count);
      if (!this.cursor && count) { echo("\x07"); return; }
      const from = Math.max(0, this.cursor - count);
      rl_replace_text(from, this.cursor, "", from);
    };
    const rl_delete = (count = 1) => {
      if (count < 0) return rl_rubout(-count);
      if (this.cursor === chars().length && count) { echo("\x07"); return; }
      rl_replace_text(this.cursor, Math.min(chars().length, this.cursor + count), "");
    };
    const rl_delete_horizontal_space = () => {
      const cs = chars();
      let from = this.cursor, to = from;
      while (from > 0 && /[ \t]/.test(cs[from - 1])) from--;
      while (to < cs.length && /[ \t]/.test(cs[to])) to++;
      rl_replace_text(from, to, "");
    };
    const rl_change_case = (count, op) => {
      const point = this.cursor, end = rl_forward_word(count);
      const from = Math.min(point, end), to = Math.max(point, end);
      let inword = false;
      const text = chars().slice(from, to).map(ch => {
        if (!rl_wordchar(ch)) { inword = false; return ch; }
        const next = op === "u" || (op === "c" && !inword) ? ch.toUpperCase() : ch.toLowerCase();
        inword = true;
        // libc's simple case mapping never expands a character to two.
        return Array.from(next).length === 1 ? next : ch;
      }).join("");
      rl_replace_text(from, to, text, to);
    };
    const rl_transpose_words = (count = 1) => {
      if (!count) return;
      const w2end = rl_forward_word(count);
      const w2beg = rl_backward_word(1, w2end);
      const w1beg = rl_backward_word(count, w2beg);
      const w1end = rl_forward_word(1, w1beg);
      if (w1beg === w2beg || w2beg < w1end) { echo("\x07"); return; }
      const cs = chars();
      const text = cs.slice(w2beg, w2end).join("") + cs.slice(w1end, w2beg).join("") + cs.slice(w1beg, w1end).join("");
      rl_replace_text(w1beg, w2end, text, w2end);
    };
    const rl_transpose_chars = (count = 1) => {
      const cs = chars();
      if (!count) return;
      if (!this.cursor || cs.length < 2) { echo("\x07"); return; }
      let point = this.cursor;
      if (point === cs.length) { point--; count = 1; }
      const original = point - 1;
      const ch = cs.splice(original, 1)[0];
      point = Math.max(0, Math.min(cs.length, original + count));
      cs.splice(point, 0, ch);
      rl_replace_text(0, chars().length, cs.join(""), point + 1);
    };
    const rl_char_search = (ch, count) => {
      const cs = chars(), direction = Math.sign(count);
      let point = this.cursor;
      for (let n = Math.abs(count); n > 0; n--) {
        do { point += direction; } while (point >= 0 && point < cs.length && cs[point] !== ch);
        if (point < 0 || point >= cs.length) { echo("\x07"); return; }
      }
      moveTo(point);
    };
`;
