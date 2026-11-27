// GNU Readline 8.2, vi_mode.c: command and insertion mode editing.
// Initial command-mode subset, using the shared line discipline.
export const VI_MODE = String.raw`
    const viEnabled = this.readline?.editingMode === "vi";
    const rl_vi_movement_mode = () => {
      this.viCommandMode = true;
      this.viCount = "";
      this.viOperator = null;
      moveTo(Math.max(0, this.cursor - 1));
      this.lastCommand = "vi-move";
    };
    const rl_vi_insertion_mode = () => {
      this.viCommandMode = false;
      this.viOperator = null;
      this.viCount = "";
      this.lastCommand = "vi-insert";
    };
    const viLimit = () => Math.max(0, chars().length - 1);
    const viClass = (ch, big) => ch === undefined || /\s/u.test(ch) ? 0 : big || /[\p{L}\p{N}_]/u.test(ch) ? 1 : 2;
    const viWord = (key, n, p = this.cursor) => {
      const cs = chars(), big = key === key.toUpperCase();
      const cls = i => viClass(cs[i], big);
      while (n-- > 0) {
        if (key.toLowerCase() === "b") {
          p = Math.max(0,p-1);
          while(p > 0 && !cls(p)) p--;
          while(p > 0 && cls(p-1) === cls(p)) p--;
        } else if (key.toLowerCase() === "e") {
          p = Math.min(cs.length,p+1);
          while(p < cs.length && !cls(p)) p++;
          while(p+1 < cs.length && cls(p+1) === cls(p)) p++;
        } else {
          const kind = cls(p);
          while(p < cs.length && kind && cls(p) === kind) p++;
          while(p < cs.length && !cls(p)) p++;
        }
      }
      return p;
    };
    const rl_vi_dispatch = key => {
      if (!viEnabled) return false;
      if (!this.viCommandMode) return false;
      if (key === "\r" || key === "\n" || key === "\x03" || key === "\x0c" || key === "\x04") return false;
      if (this.viReplaceCount) {
        const n = Math.min(this.viReplaceCount, chars().length-this.cursor);
        this.viReplaceCount = 0;
        if (key.length === 1 && key >= " ") rl_replace_text(this.cursor,this.cursor+n,key.repeat(n),Math.min(viLimit(),this.cursor+n-1));
        else echo("\x07");
        return true;
      }
      if (/^[1-9]$/.test(key) || key === "0" && this.viCount) { this.viCount = (this.viCount || "") + key; return true; }
      let n = Math.min(100000,Number(this.viCount || 1));
      this.viCount = "";
      const point = this.cursor, length = chars().length;
      const motion = k => {
        switch(k) {
          case "h": case "\x1b[D": return point-n;
          case "l": case " ": case "\x1b[C": return point+n;
          case "0": return 0;
          case "^": return Math.max(0,chars().findIndex(c=>!/\s/u.test(c)));
          case "$": return length-1;
          case "w": case "W": case "b": case "B": case "e": case "E": return viWord(k,n);
          default: return null;
        }
      };
      if (this.viOperator) {
        const op = this.viOperator;
        this.viOperator = null;
        n *= op.count;
        const dest = key === op.key ? length : motion(key);
        if (dest === null) { echo("\x07"); return true; }
        const start = key === op.key ? 0 : Math.max(0,Math.min(point,dest));
        const end = Math.min(length,Math.max(point,dest) + (/^[eE$]$/.test(key)?1:0));
        if (op.key === "y") _rl_copy_to_kill_ring(chars().slice(start,end).join(""),true);
        else { rl_kill_text(start,end); moveTo(Math.min(viLimit(),start)); }
        if (op.key === "c") { moveTo(start); rl_vi_insertion_mode(); }
        return true;
      }
      const dest = motion(key);
      if (dest !== null) { moveTo(Math.max(0,Math.min(viLimit(),dest))); return true; }
      switch(key) {
        case "i": rl_vi_insertion_mode(); break;
        case "I": moveTo(0); rl_vi_insertion_mode(); break;
        case "a": moveTo(Math.min(length,point+1)); rl_vi_insertion_mode(); break;
        case "A": moveTo(length); rl_vi_insertion_mode(); break;
        case "d": case "c": case "y": this.viOperator = {key,count:n}; break;
        case "x": rl_delete(n); moveTo(Math.min(point,viLimit())); break;
        case "X": rl_rubout(n); break;
        case "D": case "C": rl_kill_text(point,length); if(key==="C") rl_vi_insertion_mode(); else moveTo(viLimit()); break;
        case "s": case "S": rl_kill_text(key==="S"?0:point,key==="S"?length:Math.min(length,point+n)); rl_vi_insertion_mode(); break;
        case "p": case "P": if(key==="p")moveTo(Math.min(length,point+1)); rl_yank(); moveTo(Math.max(0,this.cursor-1)); break;
        case "u": rl_undo_command(n); moveTo(Math.min(viLimit(),this.cursor)); break;
        case "U": rl_revert_line(); moveTo(Math.min(viLimit(),this.cursor)); break;
        case "r": this.viReplaceCount = n; break;
        case "k": case "\x1b[A": for(let i=0;i<n;i++)recall(true); moveTo(0); break;
        case "j": case "\x1b[B": for(let i=0;i<n;i++)recall(false); moveTo(0); break;
        case "v": this.editRequest = this.buffer; submit(); break;
        case "\x1b": this.viOperator = null; break;
        default: echo("\x07"); break;
      }
      this.lastCommand = "vi-command";
      return true;
    };
`;
