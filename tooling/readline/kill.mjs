// GNU Readline 8.2, kill.c: kill ring, word kills, yank and history args.
export const KILL = String.raw`
    const _rl_copy_to_kill_ring = (text, append) => {
      this.killRing ||= [];
      if (this.lastCommand === "kill" && this.killRing.length) {
        const index = this.killRing.length - 1;
        this.killRing[index] = append ? this.killRing[index] + text : text + this.killRing[index];
      } else {
        this.killRing.push(text);
        if (this.killRing.length > 10) this.killRing.shift();
      }
      this.killIndex = this.killRing.length - 1;
    };
    const rl_kill_text = (from, to) => {
      const start = Math.min(from, to), end = Math.max(from, to);
      if (start === end) return;
      _rl_copy_to_kill_ring(chars().slice(start, end).join(""), from < to);
      rl_replace_text(start, end, "");
      this.mark = start;
    };
    const rl_kill_word = count => rl_kill_text(this.cursor, rl_forward_word(count));
    const rl_backward_kill_word = count => rl_kill_text(this.cursor, rl_backward_word(count));
    const rl_kill_line = count => rl_kill_text(this.cursor, count < 0 ? 0 : chars().length);
    const rl_backward_kill_line = count => rl_kill_text(this.cursor, count < 0 ? chars().length : 0);
    const rl_unix_word_rubout = count => {
      const cs = chars();
      let point = this.cursor;
      if (!point) { echo("\x07"); return; }
      for (let n = Math.max(count, 1); n > 0 && point > 0; n--) {
        while (point > 0 && /[ \t]/.test(cs[point - 1])) point--;
        while (point > 0 && !/[ \t]/.test(cs[point - 1])) point--;
      }
      rl_kill_text(this.cursor, point);
    };
    const rl_yank = () => {
      if (!this.killRing?.length) { echo("\x07"); return; }
      this.mark = this.cursor;
      rl_insert(this.killRing[this.killIndex], 1, "edit");
    };
    const rl_yank_pop = () => {
      if (this.lastCommand !== "yank" || !this.killRing?.length) { echo("\x07"); return; }
      const from = this.cursor - Array.from(this.killRing[this.killIndex]).length;
      if (from < 0 || chars().slice(from, this.cursor).join("") !== this.killRing[this.killIndex]) { echo("\x07"); return; }
      this.killIndex = (this.killIndex + this.killRing.length - 1) % this.killRing.length;
      rl_replace_text(from, this.cursor, this.killRing[this.killIndex]);
      this.mark = from;
    };
    const rl_yank_nth_arg_internal = (count, skip = 0) => {
      const entry = this.history[(this.histIndex ?? this.history.length) - skip - 1];
      if (entry === undefined) return false;
      // history_arg_extract preserves shell quoting; use the same token
      // boundaries as history expansion, not whitespace splitting.
      const words = history_tokenize(entry);
      const word = count === null ? words.at(-1) : words.at(count);
      if (!word) return false;
      this.mark = this.cursor;
      rl_insert(word, 1, "edit");
      return true;
    };
    const rl_yank_nth_arg = count => {
      if (!rl_yank_nth_arg_internal(count)) echo("\x07");
    };
    const rl_yank_last_arg = (count, explicit) => {
      if (this.lastCommand !== "last-arg") {
        this.lastArg = {skip: 0, count: explicit ? count : null, direction: 1, inserted: false};
      } else {
        if (this.lastArg.inserted) rl_do_undo();
        if (count < 0) this.lastArg.direction *= -1;
        this.lastArg.skip = Math.max(0, this.lastArg.skip + this.lastArg.direction);
      }
      const state = this.lastArg;
      state.inserted = rl_yank_nth_arg_internal(state.count, state.skip);
      if (!state.inserted) echo("\x07");
    };
`;
