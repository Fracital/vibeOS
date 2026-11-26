// Re-anchor abulxt's terminal LINE_EDITING patch (main/vite.config.ts)
// on the pinned Dusk 1.0.1 bundle. Never modify node_modules in place.
// Dusk's job delivery remains owned by vibeOS installJobControl.
import { createHash } from 'node:crypto';
import vm from 'node:vm';

export const SHELL_PATCH_REVISION = 'dusk-line-editing-completion-v2';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const once = (text, anchor, replacement, name) => {
	if (text.split(anchor).length !== 2)
		throw Error('Dusk shell patch: expected one ' + name + ' anchor');
	return text.replace(anchor, () => replacement);
};

export const LINE_EDITING = String.raw`  processInput(input, raw, onEcho, onLine, onSignal) {
    // The shell arms editing at its prompt. Foreground programs retain
    // Dusk's original cooked/raw input and signal delivery.
    if (raw || !this.editing) {
      return this.processCookedInput(input, raw, onEcho, onLine, onSignal);
    }
    if (this.cursor === undefined) {
      this.cursor = Array.from(this.buffer).length;
      this.history ||= [];
      this.histIndex = null;
      this.draft = "";
      this.escape = "";
      this.decoder = new TextDecoder();
      this.search = null;
    }
    if (this.completing) {
      this.completionQueue.push(input);
      return;
    }
    const echo = (text) => onEcho(new TextEncoder().encode(text));
    const back = (n) => (n > 0 ? "\x1b[" + n + "D" : "");
    const forward = (n) => (n > 0 ? "\x1b[" + n + "C" : "");
    const width = (ch) => {
      const c = ch.codePointAt(0);
      if ((c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0xfe00 && c <= 0xfe0f)) return 0;
      if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1f64f) || (c >= 0x1f900 && c <= 0x1f9ff) || (c >= 0x20000 && c <= 0x3fffd)) return 2;
      return 1;
    };
    const cols = (list) => list.reduce((sum, ch) => sum + width(ch), 0);
    const chars = () => Array.from(this.buffer);
    const insert = (ch) => {
      const cs = chars();
      const tail = cs.slice(this.cursor);
      const tailText = tail.join("");
      this.buffer = cs.slice(0, this.cursor).join("") + ch + tailText;
      this.cursor += 1;
      echo(ch + tailText + back(cols(tail)));
    };
    const deleteBefore = () => {
      if (this.cursor === 0) return;
      const cs = chars();
      const removed = width(cs[this.cursor - 1]);
      const tail = cs.slice(this.cursor);
      const tailText = tail.join("");
      this.buffer = cs.slice(0, this.cursor - 1).join("") + tailText;
      this.cursor -= 1;
      echo(back(removed) + tailText + " ".repeat(removed) + back(cols(tail) + removed));
    };
    const deleteAt = () => {
      const cs = chars();
      if (this.cursor >= cs.length) return;
      const removed = width(cs[this.cursor]);
      const tail = cs.slice(this.cursor + 1);
      const tailText = tail.join("");
      this.buffer = cs.slice(0, this.cursor).join("") + tailText;
      echo(tailText + " ".repeat(removed) + back(cols(tail) + removed));
    };
    const moveTo = (position) => {
      const cs = chars();
      const target = Math.max(0, Math.min(cs.length, position));
      const span = cols(cs.slice(Math.min(target, this.cursor), Math.max(target, this.cursor)));
      echo(target > this.cursor ? forward(span) : back(span));
      this.cursor = target;
    };
    const wordStart = (cs, from) => {
      let i = from;
      while (i > 0 && cs[i - 1] === " ") i--;
      while (i > 0 && cs[i - 1] !== " ") i--;
      return i;
    };
    const wordLeft = () => {
      moveTo(wordStart(chars(), this.cursor));
    };
    const wordRight = () => {
      const cs = chars();
      let i = this.cursor;
      while (i < cs.length && cs[i] !== " ") i++;
      while (i < cs.length && cs[i] === " ") i++;
      moveTo(i);
    };
    const deleteWordBack = () => {
      const cs = chars();
      const i = wordStart(cs, this.cursor);
      if (i === this.cursor) return;
      const removed = cols(cs.slice(i, this.cursor));
      const tail = cs.slice(this.cursor);
      const tailText = tail.join("");
      this.buffer = cs.slice(0, i).join("") + tailText;
      this.cursor = i;
      echo(back(removed) + tailText + " ".repeat(removed) + back(cols(tail) + removed));
    };
    const replaceLine = (text) => {
      const cs = chars();
      const shown = cols(cs);
      echo(forward(cols(cs.slice(this.cursor))) + back(shown) + " ".repeat(shown) + back(shown) + text);
      this.buffer = text;
      this.cursor = Array.from(text).length;
    };
    const recall = (older) => {
      if (older) {
        if (this.histIndex === null) {
          if (this.history.length === 0) return;
          this.draft = this.buffer;
          this.histIndex = this.history.length;
        }
        if (this.histIndex === 0) return;
        this.histIndex -= 1;
        replaceLine(this.history[this.histIndex]);
      } else {
        if (this.histIndex === null) return;
        this.histIndex += 1;
        if (this.histIndex >= this.history.length) {
          this.histIndex = null;
          replaceLine(this.draft);
        } else {
          replaceLine(this.history[this.histIndex]);
        }
      }
    };
    // Ctrl+R: search backwards through the same history used by Up.
    const searchBack = (repeat = false) => {
      const s = this.search;
      const start = repeat ? s.index - 1 : this.history.length - 1;
      for (let i = start; i >= 0; i--) {
        if (this.history[i].includes(s.query)) {
          s.index = i;
          replaceLine(this.history[i]);
          return;
        }
      }
      echo("\x07");
    };
    const renderMatches = (matches) => {
      const names = matches.map(m => m.value.replace(/[\x00-\x1f\x7f]/g, ch => "^" + String.fromCharCode(ch.charCodeAt(0) ^ 64)));
      const maxWidth = Math.max(...names.map(s => cols(Array.from(s)))) + 2;
      const columns = Math.max(1, Math.floor((this.completionCols?.() || 80) / maxWidth));
      const rows = Math.ceil(names.length / columns);
      let output = "\r\n";
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
          const name = names[c * rows + r];
          if (name === undefined) break;
          output += name;
          if (names[(c + 1) * rows + r] !== undefined) output += " ".repeat(maxWidth - cols(Array.from(name)));
        }
        output += "\r\n";
      }
      echo(output + this.prompt + this.buffer + back(cols(chars().slice(this.cursor))));
    };
    const quoteWord = (word, quote, done) => {
      if (quote === "'") return "'" + word.replaceAll("'", "'\\''") + (done ? "'" : "");
      if (quote === '"') return '"' + word.replace(/[\\\"$\x60]/g, "\\$&") + (done ? '"' : "");
      return word.replace(/[\s\\'"\x60$!#&;|()<>*?\[\]{}]/g, "\\$&");
    };
    const complete = () => {
      if (!this.completion) { echo("\x07"); return; }
      const before = this.buffer, cursor = this.cursor, prefix = chars().slice(0, cursor).join("");
      const repeat = this.completionTab === prefix;
      this.completing = true;
      this.completionQueue = [];
      Promise.resolve().then(() => this.completion(prefix)).then(result => {
        if (!this.editing || this.buffer !== before || this.cursor !== cursor) return;
        const matches = result.matches;
        if (!matches.length) { echo("\x07"); this.completionTab = null; return; }
        let common = matches[0].value;
        for (const m of matches) while (!m.value.startsWith(common)) common = Array.from(common).slice(0,-1).join("");
        const unique = matches.length === 1;
        if (unique || common !== result.word) {
          const done = unique && !matches[0].directory;
          const part = Array.from(prefix).slice(0,result.start).join("") + quoteWord(common,result.quote,done) + (done ? " " : "");
          const tail = chars().slice(cursor).join("");
          replaceLine(part + tail);
          moveTo(Array.from(part).length);
          this.completionTab = unique ? null : part;
        } else if (repeat) {
          if (matches.length > 100) {
            this.completionConfirm = matches;
            echo("\r\nDisplay all " + matches.length + " possibilities? (y or n)");
          } else renderMatches(matches);
        } else { this.completionTab = prefix; echo("\x07"); }
      }).catch(() => echo("\x07")).finally(() => {
        const queued = this.completionQueue;
        this.completing = false;
        this.completionQueue = [];
        for (const chunk of queued) this.processInput(chunk, raw, onEcho, onLine, onSignal);
      });
    };
    const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
    const str = this.decoder.decode(bytes, { stream: true });
    for (const c of str) {
      const code = c.codePointAt(0);
      if (this.completing) { this.completionQueue.push(new TextEncoder().encode(c)); continue; }
      if (this.completionConfirm) {
        const matches = this.completionConfirm;
        if (c === "y" || c === "Y") { this.completionConfirm = null; renderMatches(matches); }
        else if (c === "n" || c === "N" || code === 3) {
          this.completionConfirm = null;
          echo("\r\n" + this.prompt + this.buffer + back(cols(chars().slice(this.cursor))));
        } else echo("\x07");
        continue;
      }
      if (code !== 9) this.completionTab = null;
      // After Enter, pass any typeahead in the same chunk to cooked stdin.
      if (!this.editing) {
        this.processCookedInput(new TextEncoder().encode(c), false, onEcho, onLine, onSignal);
        continue;
      }
      if (this.search) {
        if (code === 18) { searchBack(true); continue; }
        if (code === 127 || code === 8) {
          this.search.query = Array.from(this.search.query).slice(0, -1).join("");
          searchBack();
          continue;
        }
        if (code >= 32) { this.search.query += c; searchBack(); continue; }
        this.search = null;
      }
      if (this.escape === "\x1b") {
        this.escape = c === "[" || c === "O" ? "\x1b" + c : "";
        continue;
      }
      if (this.escape !== "") {
        this.escape += c;
        if (this.escape.length > 32) { this.escape = ""; continue; }
        if (code >= 0x40 && code <= 0x7e) {
          const seq = this.escape;
          this.escape = "";
          if (seq === "\x1b[D" || seq === "\x1bOD") moveTo(this.cursor - 1);
          else if (seq === "\x1b[C" || seq === "\x1bOC") moveTo(this.cursor + 1);
          else if (seq === "\x1b[A" || seq === "\x1bOA") recall(true);
          else if (seq === "\x1b[B" || seq === "\x1bOB") recall(false);
          else if (seq === "\x1b[H" || seq === "\x1bOH" || seq === "\x1b[1~" || seq === "\x1b[7~") moveTo(0);
          else if (seq === "\x1b[F" || seq === "\x1bOF" || seq === "\x1b[4~" || seq === "\x1b[8~") moveTo(chars().length);
          else if (seq === "\x1b[3~") deleteAt();
          else if (seq === "\x1b[1;5D") wordLeft();
          else if (seq === "\x1b[1;5C") wordRight();
          else if (seq === "\x1b[3;5~") deleteWordBack();
        }
        continue;
      }
      if (code === 27) {
        this.escape = "\x1b";
        continue;
      }
      if (code === 3) {
        moveTo(chars().length);
        this.buffer = "";
        this.cursor = 0;
        this.histIndex = null;
        this.search = null;
        this.escape = "";
        // No foreground job owns these bytes at the prompt. Submit an empty
        // line so the real shell redraws its own prompt and remains alive.
        this.editing = false;
        echo("^C\r\n");
        onSignal("SIGINT");
        onLine(new Uint8Array([10]));
        continue;
      }
      if (code === 4) {
        // Empty prompt is EOF; a nonempty buffer deletes at the cursor.
        if (this.buffer.length) deleteAt();
        else {
          this.editing = false;
          onLine(new Uint8Array(0));
        }
        continue;
      }
      if (code === 28) {
        onSignal("SIGQUIT");
        continue;
      }
      if (code === 26) {
        onSignal("SIGTSTP");
        continue;
      }
      if (code === 127 || code === 8) {
        deleteBefore();
        continue;
      }
      if (code === 23) {
        deleteWordBack();
        continue;
      }
      if (code === 1) {
        moveTo(0);
        continue;
      }
      if (code === 5) {
        moveTo(chars().length);
        continue;
      }
      // Ctrl+U and Ctrl+K erase the visible prefix/suffix respectively.
      if (code === 21) {
        const cs = chars();
        const removed = cols(cs.slice(0, this.cursor));
        const tail = cs.slice(this.cursor);
        this.buffer = tail.join("");
        this.cursor = 0;
        echo(back(removed) + this.buffer + " ".repeat(removed) + back(cols(tail) + removed));
        continue;
      }
      if (code === 11) {
        const cs = chars();
        const removed = cols(cs.slice(this.cursor));
        this.buffer = cs.slice(0, this.cursor).join("");
        echo(" ".repeat(removed) + back(removed));
        continue;
      }
      if (code === 12) {
        echo("\x1b[2J\x1b[H" + this.prompt + this.buffer + back(cols(chars().slice(this.cursor))));
        continue;
      }
      if (code === 18) {
        this.search = {query: "", index: this.history.length};
        searchBack();
        continue;
      }
      if (code === 13 || code === 10) {
        const line = this.buffer;
        moveTo(chars().length);
        this.buffer = "";
        this.cursor = 0;
        this.histIndex = null;
        if (line !== "" && this.history.at(-1) !== line) {
          this.history.push(line);
          if (this.history.length > this.historySize) this.history.shift();
        }
        this.search = null;
        this.editing = false;
        echo("\r\n");
        onLine(new TextEncoder().encode(line + "\n"));
        continue;
      }
      if (code === 9) { complete(); continue; }
      if (code >= 32) insert(c);
    }
    // Escape prefixes may be split across PTY writes.
  }`

// The interpreter's history file is shared with other dsh processes.
// The worker uses the existing guest FS, not browser or host storage.
const HISTORY = String.raw`let historyFs=getFs2(),historyEnv=()=>({...(proc.env||{}),...(globalThis.__dshPromptEnv||{})}),historyPath=()=>historyEnv().HISTFILE||((historyEnv().HOME||"/home/user")+"/.dsh_history"),historySize=()=>{let n=Number(historyEnv().HISTSIZE||1000);return Number.isFinite(n)&&n>0?Math.min(Math.floor(n),100000):1000},historyLines=()=>{try{let s=historyFs.readFile(historyPath());return (typeof s==="string"?s:new TextDecoder().decode(s)).split("\n").filter(Boolean).slice(-historySize())}catch{return[]}},historySave=line=>{if(!line.trim())return;let a=historyLines();if(a.at(-1)===line)return;a.push(line);try{historyFs.writeFile(historyPath(),a.slice(-historySize()).join("\n")+"\n")}catch{}},historyBuiltin=script=>{if(!/^history(?:\s|$)/.test(script))return null;let arg=script.slice(7).trim();if(arg==="-c"){try{historyFs.writeFile(historyPath(),"");return 0}catch(e){stderr.write("history: "+String(e)+"\n");return 1}}if(arg&&!/^\d+$/.test(arg)){stderr.write("history: invalid argument: "+arg+"\n");return 2}let a=historyLines(),start=arg?Math.max(0,a.length-Number(arg)):0;for(let i=start;i<a.length;i++)stdout.write(String(i+1).padStart(5)+"  "+a[i]+"\n");return 0},prompt=()=>{let e=historyEnv(),h=e.HOME||"",c=dshCwdState||proc.cwd()||e.PWD||"/",d=h&&(c===h||c.startsWith(h+"/"))?"~"+c.slice(h.length):c,u=(e.USER||"user")+"@"+(e.HOSTNAME||"vibeos"),color=(e.TERM||"").includes("color"),p="\u2b22 "+(color?"\x1b[1;32m"+u+"\x1b[0m":u)+":"+(color?"\x1b[1;34m"+d+"\x1b[0m":d)+"$ ";try{ipc.send({f:"vibe.tty.prompt",prompt:p,history:historyLines(),size:historySize(),cwd:c,home:h,path:bash.state.env.get("PATH")||e.PATH||"/usr/bin:/bin",builtins:[...SHELL_BUILTINS,...bash.state.functions.keys(),...Array.from(bash.state.env.keys()).filter(k=>k.startsWith("BASH_ALIAS_")).map(k=>k.slice(11))],commands:[...bash.commands.keys()]})}catch{}stdout.write(p)};`;

// A worker enters line editing only at its interactive prompt. The same
// line discipline still handles foreground programs, with editing disabled.
const patchShellBinary = (source) => {
	const marker = 'const dshBinarySource = ';
	const at = source.indexOf(marker);
	if (at < 0 || source.indexOf(marker, at + marker.length) >= 0)
		throw Error('Dusk shell patch: missing or ambiguous shell literal');
	const start = at + marker.length;
	const end = source.indexOf(';\n', start);
	if (end < 0) throw Error('Dusk shell patch: unterminated shell literal');
	const literal = source.slice(start, end);
	if (!literal.startsWith("'") || !literal.endsWith("'"))
		throw Error('Dusk shell patch: changed shell literal encoding');
	// Decode the trusted, pinned local vendor literal, never shell/user input.
	let shell = vm.runInNewContext(literal, Object.create(null), { timeout: 1000 });
	if (typeof shell !== 'string') throw Error('Dusk shell patch: not a string');
	shell = once(shell, 'stdout.write("dsh$ ");', 'prompt();', 'prompt');
	shell = once(shell, '},exitCode=0;for(;;){prompt();',
		'},exitCode=0;' + HISTORY + 'for(;;){prompt();', 'interactive loop');
	shell = once(shell, 'if(script.length!==0){if(script==="exit"||script==="quit")',
		'if(script.length!==0){historySave(script);let hs=historyBuiltin(script);if(hs!==null){exitCode=hs;continue;}if(script==="exit"||script==="quit")',
		'interactive dispatch');
	// runOnce already tracks PWD. Retain the last shell environment for the
	// next prompt, so USER/HOSTNAME and the history variables are not static.
	shell = once(shell, 'nextPwd=result2.env?.PWD;',
		'nextPwd=result2.env?.PWD;globalThis.__dshPromptEnv=result2.env;', 'cwd and environment');
	return source.slice(0, start) + JSON.stringify(shell) + source.slice(end);
};

export const patchDuskShell = (source) => {
	const anchor = '  processInput(input, raw, onEcho, onLine, onSignal) {';
	let patched = once(source, anchor,
		LINE_EDITING + '\n' + '  processCookedInput(input, raw, onEcho, onLine, onSignal) {',
		'line discipline');
	patched = once(patched, '    setRawMode(raw) {\n      rawMode = raw;\n    },',
		`    setRawMode(raw) {
      rawMode = raw;
    },
    setPrompt(prompt, history, size, complete) {
      discipline.prompt = prompt;
      discipline.completion = complete;
      discipline.completionCols = () => cols;
      discipline.completionTab = null;
      discipline.completionConfirm = null;
      discipline.history = history.slice(-size);
      discipline.historySize = size;
      discipline.histIndex = null;
      discipline.draft = "";
      discipline.cursor = Array.from(discipline.buffer).length;
      discipline.escape = "";
      discipline.search = null;
      discipline.decoder ||= new TextDecoder();
      discipline.editing = true;
    },`, 'PTY prompt mode');
	patched = patchShellBinary(patched);
	return { patched, upstreamSha256: sha256(source), patchedSha256: sha256(patched) };
};
