// GNU Readline 8.2, isearch.c: display, init, fini, dispatch.
// Adapt the search context to Dusk's callback-driven line discipline.
// Redisplay uses the PTY's cursor and erase commands, not termcap.
export const ISEARCH = String.raw`
    const rl_display_search = () => {
      const s = this.search;
      const label = "(" + (s.failed ? "failed " : "") + (s.direction < 0 ? "reverse-" : "") + "i-search)\x60";
      const prefix = label + visible(s.query,label.length) + "': ";
      const cs = chars();
      const end = s.failed ? this.cursor : this.cursor + Array.from(s.query).length;
      const marked = !s.failed && end > this.cursor;
      const start=cols(Array.from(prefix),0);
      const point=start+cols(cs.slice(0,this.cursor),start);
      const after=point+cols(cs.slice(this.cursor,end),point);
      echo("\r" + prefix + visible(cs.slice(0, this.cursor).join(""),start) +
        (marked ? "\x1b[7m" : "") + visible(cs.slice(this.cursor, end).join(""),point) +
        (marked ? "\x1b[27m" : "") + visible(cs.slice(end).join(""),after) +
        "\x1b[K" + back(cols(cs.slice(this.cursor),point)));
    };
    const _rl_isearch_init = (direction) => {
      const index = this.histIndex ?? this.history.length;
      const entries = [...this.history, this.histIndex === null ? this.buffer : this.draft];
      entries[index] = this.buffer;
      this.search = {
        direction, query: "", index, entries, scanLine: entries[index], position: this.cursor, failed: false,
        saved: {buffer: this.buffer, cursor: this.cursor, histIndex: this.histIndex, draft: this.draft}
      };
      rl_display_search();
    };
    const _rl_isearch_fini = (abort = false) => {
      const s = this.search;
      this.search = null;
      if (abort) Object.assign(this, s.saved);
      else {
        this.lastSearch = s.query;
        this.cursor = Math.max(0, Math.min(chars().length, s.position));
        if (s.index !== (s.saved.histIndex ?? this.history.length)) {
          this.draft = s.saved.histIndex === null ? s.saved.buffer : s.saved.draft;
          this.histIndex = s.index === this.history.length ? null : s.index;
          this.undo = [];
        }
      }
      echo("\r" + this.prompt + visible(this.buffer) + "\x1b[K" + back(remainingCols()));
    };
    const _rl_isearch_dispatch = (c, code) => {
      const s = this.search;
      let start = s.position;
      let index = s.index;
      if (code === 18 || code === 19) {
        const direction = code === 18 ? -1 : 1;
        if (!s.query) {
          if (!this.lastSearch) return true;
          s.query = this.lastSearch;
        } else if (direction === s.direction) {
          start += direction;
        }
        s.direction = direction;
      } else if (code === 127 || code === 8) {
        if (!s.query) { echo("\x07"); return true; }
        s.query = Array.from(s.query).slice(0, -1).join("");
      } else if (code === 7) {
        _rl_isearch_fini(true);
        return true;
      } else if (code === 23 || code === 25) {
        const rest = chars().slice(this.cursor + Array.from(s.query).length).join("");
        const suffix = code === 25 ? rest : (rest.match(/^[\p{L}\p{N}]+/u)?.[0] || "");
        if (!suffix) { echo("\x07"); return true; }
        s.query += suffix;
      } else if (code >= 32 && code !== 127) {
        s.query += c;
      } else {
        _rl_isearch_fini();
        return code === 10;
      }
      const query = Array.from(s.query);
      s.failed = true;
      if (query.length) {
        for (;;) {
          const cs = Array.from(s.scanLine);
          const limit = cs.length - query.length;
          while (s.direction < 0 ? start >= 0 : start <= limit) {
            if (start >= 0 && start <= limit && query.every((ch, offset) => cs[start + offset] === ch)) {
              s.failed = false;
              break;
            }
            start += s.direction;
            if (start < 0) { start = 0; break; }
          }
          if (!s.failed) break;
          do {
            index += s.direction;
            if (index < 0 || index >= s.entries.length) break;
            s.scanLine = s.entries[index];
          } while (s.scanLine === this.buffer || Array.from(s.scanLine).length < query.length);
          if (index < 0 || index >= s.entries.length) break;
          start = s.direction < 0 ? Array.from(s.scanLine).length - query.length : 0;
        }
      }
      s.position = Math.max(0, start);
      if (s.failed) echo("\x07");
      else {
        s.index = index;
        this.buffer = s.scanLine;
        this.cursor = s.position;
      }
      rl_display_search();
      return true;
    };
`;
