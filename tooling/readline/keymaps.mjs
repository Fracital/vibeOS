import { EMACS_KEYMAP } from './emacs_keymap.mjs';
// GNU Readline 8.2, emacs_keymap.c and keymaps.c: emacs dispatch.
// Include Bash 5.2's terminal aliases from bind -p.
export const KEYMAPS = "const RL_EMACS_KEYMAP = " + JSON.stringify(EMACS_KEYMAP) + ";\n" + String.raw`
    const rl_redraw = (prompt = this.prompt) => {
      rl_redisplay(prompt);
    };
    const rl_digit_argument = (ch, meta) => {
      const arg = this.numericArg;
      if(meta){
        if(arg!==null)rl_redraw();
        rl_redraw("(arg: "+(arg===null?"1":arg==="-"?"-1":arg)+") ");
      }
      if (ch === "-") this.numericArg = arg === null ? "-" : arg.startsWith("-") ? arg.slice(1) : "-" + arg;
      else this.numericArg = (arg === "-" && meta ? "-1" : arg ?? "") + ch;
      rl_redraw("(arg: " + (this.numericArg === "-" ? "-1" : this.numericArg) + ") ");
    };
    const keymap = {...RL_EMACS_KEYMAP, ...(this.readline?.maps?.["emacs-standard"] || {})};
    const customKeys = Object.keys(this.readline?.maps?.["emacs-standard"] || {});
    const customPrefix = key => customKeys.some(k => k.length > key.length && k.startsWith(key));
    const dispatchMacro = command => {
      if ((this.macroDepth || 0) >= 16) { echo("\x07"); return; }
      this.macroDepth = (this.macroDepth || 0) + 1;
      try { this.processInput(new TextEncoder().encode(command.macro), false, onEcho, onLine, onSignal); }
      finally { this.macroDepth--; }
    };
    const rl_dispatch = (key) => {
      if (rl_vi_dispatch(key)) { if(this.editing)rl_redisplay(); return; }
      if (!Object.hasOwn(keymap,key) && (/^[\x1b][A-Z]$/.test(key) || /^[\x18][A-Z]$/.test(key))) key = key.toLowerCase();
      if (/^\x1b[-0-9]$/.test(key) || (this.numericArg !== null && /^[0-9]$/.test(key))) {
        rl_digit_argument(key.at(-1), key.length > 1);
        return;
      }
      const explicit = this.numericArg !== null;
      const count = explicit ? Math.max(-100000, Math.min(100000, Number(this.numericArg === "-" ? "-1" : this.numericArg) || 0)) : 1;
      if (explicit) { this.numericArg = null; rl_redraw(); }
      let command = keymap[key];
      if (!Object.hasOwn(keymap,key) && Array.from(key).length === 1 && key.codePointAt(0) >= 32 && key !== "\x7f") command = "insert";
      if (command && typeof command === "object" && typeof command.macro === "string") { dispatchMacro(command); return; }
      if (this.recordingMacro && command !== "end-kbd-macro") this.macro.push(key);
      if(command!=="exchange-point-and-mark")this.displayRegion=null;
      switch (command) {
        case "beginning-of-line": moveTo(0); break;
        case "end-of-line": moveTo(chars().length); break;
        case "backward-char": moveTo(this.cursor - count); break;
        case "forward-char": moveTo(this.cursor + count); break;
        case "backward-word": moveTo(rl_backward_word(count)); break;
        case "forward-word": moveTo(rl_forward_word(count)); break;
        case "previous-history":
        case "next-history": {
          const older = (command === "previous-history") === (count >= 0);
          for (let i = 0; i < Math.min(Math.abs(count), this.history.length + 1); i++) recall(older);
          break;
        }
        case "beginning-of-history": while (this.history.length && this.histIndex !== 0) recall(true); break;
        case "end-of-history": while (this.histIndex !== null) recall(false); break;
        case "reverse-search-history": _rl_isearch_init(count < 0 ? 1 : -1); break;
        case "forward-search-history": _rl_isearch_init(count < 0 ? -1 : 1); break;
        case "backward-delete-char": rl_rubout(count); break;
        case "delete-char-or-eof":
          if (!this.buffer && !explicit) { disablePaste(); this.editing = false; onLine(new Uint8Array(0)); break; }
          rl_delete(count); break;
        case "delete-char": rl_delete(count); break;
        case "unix-word-rubout": rl_unix_word_rubout(count); command = "kill"; break;
        case "unix-line-discard":
        case "backward-kill-line": rl_backward_kill_line(count); command = "kill"; break;
        case "kill-line": rl_kill_line(count); command = "kill"; break;
        case "kill-word": rl_kill_word(count); command = "kill"; break;
        case "backward-kill-word": rl_backward_kill_word(count); command = "kill"; break;
        case "delete-horizontal-space": rl_delete_horizontal_space(); break;
        case "yank": rl_yank(); break;
        case "yank-pop": rl_yank_pop(); command = "yank"; break;
        case "transpose-chars": rl_transpose_chars(count); break;
        case "transpose-words": rl_transpose_words(count); break;
        case "upcase-word": rl_change_case(count, "u"); break;
        case "downcase-word": rl_change_case(count, "l"); break;
        case "capitalize-word": rl_change_case(count, "c"); break;
        case "yank-last-arg": rl_yank_last_arg(count, explicit); command = "last-arg"; break;
        case "yank-nth-arg": rl_yank_nth_arg(count); break;
        case "undo": rl_undo_command(count); break;
        case "revert-line": rl_revert_line(); break;
        case "quoted-insert": this.quoted = count; break;
        case "clear-screen": echo("\x1b[H\x1b[2J" + this.prompt + visible(this.buffer) + back(remainingCols())); resetDisplay(); break;
        case "clear-display": echo("\x1b[H\x1b[2J\x1b[3J" + this.prompt + visible(this.buffer) + back(remainingCols())); resetDisplay(); break;
        case "set-mark": this.mark = this.cursor; break;
        case "exchange-point-and-mark": {
          const point = this.cursor; moveTo(this.mark || 0); this.mark = point; this.displayRegion=[Math.min(point,this.cursor),Math.max(point,this.cursor)]; break;
        }
        case "character-search": this.charSearch = count; break;
        case "character-search-backward": this.charSearch = -count; break;
        case "abort": echo("\x07"); break;
        case "operate-and-get-next":
          this.operateNext = this.histIndex === null || this.histIndex + 1 >= this.history.length ? null :
            {line: this.history[this.histIndex + 1], index: this.histIndex + 1};
          submit(); break;
        case "edit-and-execute-command":
          this.editRequest = explicit ? (count < 0 ? this.history.at(count) : this.history[count - 1]) : this.buffer;
          if (this.editRequest === undefined) { this.editRequest = null; echo("\x07"); break; }
          submit(); break;
        case "accept-line": submit(); break;
        case "complete": complete(); break;
        case "bracketed-paste-begin": this.paste = ""; break;
        case "start-kbd-macro":
          if (this.recordingMacro) { echo("\x07"); break; }
          this.macro = []; this.recordingMacro = true; break;
        case "end-kbd-macro": this.recordingMacro = false; break;
        case "call-last-kbd-macro":
          if (this.recordingMacro || this.playingMacro || !this.macro?.length) { echo("\x07"); break; }
          this.playingMacro = true;
          try {
            for (let i = 0; i < Math.min(count, 100); i++) {
              for (const k of this.macro) {
                if (!this.editing) break;
                rl_dispatch(k);
              }
            }
          } finally { this.playingMacro = false; }
          break;
        case "history-expand-line": {
          try {
            const result = history_expand(this.buffer, this.history, this.historyExpansionState ||= {});
            rl_replace_text(0, chars().length, result.line);
          } catch (error) { echo("\x07"); }
          break;
        }
        case "insert-comment": moveTo(0); rl_insert("#", 1, "edit"); submit(); break;
        case "interrupt":
          moveTo(chars().length);
          rl_redisplay();
          this.buffer = ""; this.cursor = 0; this.histIndex = null;
          this.search = null; this.escape = ""; this.editing = false;
          disablePaste(); echo("^C\r\n"); onSignal("SIGINT"); onLine(new Uint8Array([10])); break;
        case "quit": onSignal("SIGQUIT"); break;
        case "suspend": onSignal("SIGTSTP"); break;
        case "insert": rl_insert(key, count); break;
        default: echo("\x07"); break;
      }
      this.lastCommand = command || null;
      if(this.editing&&!this.search)rl_redisplay(this.prompt,this.displayRegion);
    };
`;
