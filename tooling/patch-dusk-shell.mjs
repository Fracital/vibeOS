// Re-anchor abulxt's terminal LINE_EDITING patch (main/vite.config.ts)
// on the pinned Dusk 1.0.1 bundle. Never modify node_modules in place.
// Dusk's job delivery remains owned by vibeOS installJobControl.
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { DISPLAY } from './readline/display.mjs';
import { ISEARCH } from './readline/isearch.mjs';
import { TEXT } from './readline/text.mjs';
import { UNDO } from './readline/undo.mjs';
import { KILL } from './readline/kill.mjs';
import { HISTORY_TOKENIZE, HISTORY_EXPAND } from './readline/histexpand.mjs';
import { VI_MODE } from './readline/vi_mode.mjs';
import { KEYMAPS } from './readline/keymaps.mjs';
import { BASH_HISTORY } from './readline/bash-history.mjs';
import { BIND } from './readline/bind.mjs';
import { BASH_BIND } from './readline/bash-bind.mjs';

export const SHELL_PATCH_REVISION = 'dusk-line-editing-readline-v7-shell-options';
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
      this.numericArg = null;
      this.quoted = null;
      this.charSearch = null;
      this.paste = null;
      this.mark = 0;
    }
    if (this.completing) {
      this.completionQueue.push(input);
      return;
    }
    const echo = (text) => onEcho(new TextEncoder().encode(this.readline?.variables?.["bell-style"] === "none" ? text.replaceAll("\x07","") : text));
    const disablePaste = () => { if (this.readline?.variables?.["enable-bracketed-paste"] === "on") echo("\x1b[?2004l"); };
    const back = (n) => "\b".repeat(Math.max(0,n));
    const forward = (n) => "\x1b[C".repeat(Math.max(0,n));
    const width = (ch) => {
      const c = ch.codePointAt(0);
      if (c < 32 || c === 127) return 2;
      if ((c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0xfe00 && c <= 0xfe0f)) return 0;
      if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1f64f) || (c >= 0x1f900 && c <= 0x1f9ff) || (c >= 0x20000 && c <= 0x3fffd)) return 2;
      return 1;
    };
    const cellWidth = (ch,column) => ch === "\t" ? 8-column%8 : width(ch);
    const promptCols = Array.from((this.prompt || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g,"")).reduce((sum,ch)=>sum+width(ch),0);
    const cols = (list,start=promptCols) => list.reduce((column,ch)=>column+cellWidth(ch,column),start)-start;
    const chars = () => Array.from(this.buffer);
    const columnAt = point => promptCols + cols(chars().slice(0,point));
    const remainingCols = (point=this.cursor) => cols(chars().slice(point),columnAt(point));
    const visible = (text,start=promptCols) => {
      let column=start,result="";
      for(const ch of text){
        const n=cellWidth(ch,column);
        result+=ch==="\t"?" ".repeat(n):/[\x00-\x1f\x7f]/.test(ch)?"^"+String.fromCharCode(ch.charCodeAt(0)^64):ch;
        column+=n;
      }
      return result;
    };
    const insertText = (text) => {
      const cs = chars(), start=this.cursor, length=Array.from(text).length;
      this.buffer=cs.slice(0,start).join("")+text+cs.slice(start).join("");
      if(this.mark>start)this.mark+=length;
      this.cursor+=length;
      if(this.highlightPaste)this.displayRegion=[start,this.cursor];
    };
    const moveTo = position => {
      this.cursor=Math.max(0,Math.min(chars().length,position));
    };
    const replaceLine = text => {
      this.buffer=text;
      this.cursor=Array.from(text).length;
    };
` + DISPLAY + String.raw`
    const recall = (older) => {
      const oldIndex = this.histIndex;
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
      if (oldIndex !== this.histIndex) this.undo = [];
    };
` + UNDO + TEXT + HISTORY_TOKENIZE + HISTORY_EXPAND + KILL + ISEARCH + String.raw`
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
      echo(output + this.prompt + visible(this.buffer) + back(remainingCols()));
      resetDisplay();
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
          rl_add_undo();
          replaceLine(part + tail);
          moveTo(Array.from(part).length);
          rl_redisplay();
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
    const submit = () => {
      const line = this.buffer;
      disablePaste();
      moveTo(chars().length);
      rl_redisplay();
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
    };
` + VI_MODE + KEYMAPS + String.raw`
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
          echo("\r\n" + this.prompt + visible(this.buffer) + back(remainingCols()));
          resetDisplay();
        } else echo("\x07");
        continue;
      }
      if (code !== 9) this.completionTab = null;
      // After Enter, pass any typeahead in the same chunk to cooked stdin.
      if (!this.editing) {
        this.processCookedInput(new TextEncoder().encode(c), false, onEcho, onLine, onSignal);
        continue;
      }
      if (this.paste !== null) {
        this.paste += c;
        if (this.paste.endsWith("\x1b[201~")) {
          const paste = this.paste.slice(0,-6).replace(/\r\n?/g,"\n");
          this.paste = null;
          this.highlightPaste = true;
          try { rl_insert(paste, 1, "edit"); } finally { this.highlightPaste = false; }
          rl_redisplay(this.prompt,this.displayRegion);
          this.pasteHighlighted = true;
          this.lastCommand = "paste";
        }
        continue;
      }
      if (this.pasteHighlighted) { this.pasteHighlighted=false; this.displayRegion=null; }
      if (this.quoted !== null) {
        rl_insert(c, this.quoted, "edit");
        this.quoted = null;
        this.lastCommand = "quoted-insert";
        rl_redisplay();
        continue;
      }
      if (this.charSearch !== null) {
        rl_char_search(c, this.charSearch);
        this.charSearch = null;
        rl_redisplay();
        continue;
      }
      const searchEscape = this.search && code === 27;
      if (this.search && _rl_isearch_dispatch(c, code)) continue;
      if (this.searchEscapeTimer !== undefined) {
        clearTimeout(this.searchEscapeTimer);
        this.searchEscapeTimer = undefined;
      }
      if (this.extraPrefix || customPrefix(this.escape + c)) {
        const seq = (this.extraPrefix || this.escape) + c;
        this.escape = "";
        clearTimeout(this.extraPrefixTimer);
        this.extraPrefix = "";
        if (customPrefix(seq)) {
          this.extraPrefix = seq;
          const timeout = Number(this.readline?.variables?.["keyseq-timeout"] ?? 500);
          if (timeout > 0) this.extraPrefixTimer = setTimeout(() => {
            if (this.extraPrefix !== seq) return;
            this.extraPrefix = "";
            if (Object.hasOwn(keymap,seq)) rl_dispatch(seq);
            else if (Array.from(seq).length === 1) rl_dispatch(seq);
            else echo("\x07");
          }, timeout);
        } else if (Object.hasOwn(keymap,seq)) rl_dispatch(seq);
        else {
          for (const k of seq) rl_dispatch(k);
        }
        continue;
      }
      if (viEnabled && this.escape === "\x1b" && c !== "[" && c !== "O") {
        this.escape = "";
        if (!this.viCommandMode) rl_vi_movement_mode();
        if (c !== "\x1b") rl_dispatch(c);
        continue;
      }
      if (this.escape === "\x18") {
        this.escape = "";
        rl_dispatch("\x18" + c);
        continue;
      }
      if (this.escape === "\x1b" || this.escape === "\x1b\x1b") {
        if (c === "[" || c === "O" || (c === "\x1b" && this.escape === "\x1b")) {
          this.escape += c;
        } else {
          const key = this.escape + c;
          this.escape = "";
          rl_dispatch(key);
        }
        continue;
      }
      if (this.escape !== "") {
        this.escape += c;
        if (this.escape.length > 32) { this.escape = ""; continue; }
        if (code >= 0x40 && code <= 0x7e) {
          const key = this.escape;
          this.escape = "";
          rl_dispatch(key);
        }
        continue;
      }
      if (code === 27 || code === 24) {
        this.escape = c;
        // A standalone ESC terminates isearch. Readline waits briefly
        // for an arrow or Meta sequence before consuming its prefix.
        if (searchEscape || viEnabled && code === 27) this.searchEscapeTimer = setTimeout(() => {
          if (this.escape === "\x1b") { this.escape = ""; if (viEnabled && !this.viCommandMode) { rl_vi_movement_mode(); rl_redisplay(); } }
          this.searchEscapeTimer = undefined;
        }, 100);
        continue;
      }
      rl_dispatch(c);
    }
    // Escape prefixes may be split across PTY writes.
  }`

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
	// Dusk's interactive loop intercepts a bare node line before runOnce,
	// bypassing the PATH resolver and job-control IPC completely. Delete
	// that legacy shortcut: all executable invocations use the same shell
	// dispatcher, including aliases, functions and registered foregrounds.
	shell = once(shell, 'if(script==="node"){try{await runNodeRepl(stdout,stderr,readLine)}catch(e){stderr.write("node: "+String(e)+`\n`)}continue}', '', 'legacy in-shell REPL shortcut');
	shell = once(shell, '},exitCode=0;for(;;){prompt();',
		'},exitCode=0;' + HISTORY_TOKENIZE + HISTORY_EXPAND + BIND + BASH_HISTORY + BASH_BIND + 'for(;;){prompt();', 'interactive loop');
	shell = once(shell, 'if(script.length!==0){if(script==="exit"||script==="quit")',
		String.raw`let editRequest=null;try{editRequest=ipc.send({f:"vibe.tty.takeEdit"}).value??null}catch{}
        if(editRequest!==null){let result=await editAndExecute(editRequest);exitCode=result.status;if(result.line===undefined)continue;script=result.line;}
        if(script.length!==0){
          if(historyEnabled){let expanded;try{expanded=history_expand(script,historyLines(),historyExpansionState)}catch(e){stderr.write("bash: "+e.message+"\n");exitCode=1;continue;}
            if(expanded.changed){script=expanded.line;stdout.write(script+"\n");}
            if(expanded.printOnly){historySave(script);continue;}}
          if(/^(?:set [+-]H|set [+-]o histexpand)$/.test(script)){historySave(script);historyEnabled=script.includes("-");exitCode=0;continue;}
          let fcr=await fc_builtin(script);if(fcr!==null){exitCode=fcr.status;if(fcr.line===undefined){historySave(script);continue;}script=fcr.line;}
          const hargs=historyArgs(script),nosave=hargs?.[0]==="history"&&["-s","-p"].includes(hargs[1]);
          if(!nosave)historySave(script);
          let hs=historyBuiltin(script);if(hs!==null){exitCode=hs;continue;}
          let bs=bindBuiltin(script);if(bs!==null){exitCode=bs;continue;}
          if(/^set -o (vi|emacs)$/.test(script)){rl_set_variable(readlineConfig,"editing-mode",script.slice(7));exitCode=0;continue;}
          if(script==="exit"||script==="quit")`,
		'interactive dispatch');
	// Bash.exec copies interpreter state for each invocation. Export the
	// actual cwd separately from PWD: a user assignment to PWD does not chdir.
	// runOnce must not replace the cwd with its initial process.env.PWD.
	shell = once(shell, 'new Interpreter(interpreterOptions,execState).executeScript(ast);return metadata',
		'new Interpreter(interpreterOptions,execState).executeScript(ast);execResult.vibeCwd=execState.cwd;execResult.vibePreviousDir=execState.previousDir;return metadata', 'actual interpreter cwd');
	shell = once(shell, 'nextPwd=result2.env?.PWD;',
		'nextPwd=result2.vibeCwd;globalThis.__dshPromptEnv=result2.env;if(typeof result2.vibePreviousDir==="string")bash.state.previousDir=result2.vibePreviousDir;', 'cwd and environment');
	// Bash.exec is also used recursively for child shells. Only runOnce owns
	// the persistent shell options; commit even when execution aborts early.
	// SHELLOPTS is a derived, readonly view, never the source of the flags.
	shell = once(shell, 'normalized=commandLine;options?.rawScript',
		'normalized=commandLine;execState.vibeInteractive=!!options?.vibeInteractive;execState.env.set("SHELLOPTS",buildShellopts(execState.options));options?.rawScript', 'derived shell options');
	shell = once(shell, 'finally{defenseHandle?.deactivate()}',
		'finally{if(options?.vibePersistOptions){this.state.options={...execState.options};this.state.env.set("SHELLOPTS",buildShellopts(this.state.options))}defenseHandle?.deactivate()}', 'persistent shell options');
	// Bash ignores noexec in an interactive shell. Without this guard, making
	// options persistent would trap the prompt in a permanent no-op state.
	shell = once(shell, 'runOnce=async(bash,script,stdin,positionalArgs=[],scriptName="dsh")=>',
		'runOnce=async(bash,script,stdin,positionalArgs=[],scriptName="dsh",interactive=!1)=>', 'interactive runOnce');
	shell = once(shell, 'function setShellOption(ctx,optionKey,value){optionKey!==null',
		'function setShellOption(ctx,optionKey,value){if(ctx.state.vibeInteractive&&optionKey==="noexec")return;optionKey!==null', 'interactive noexec');
	shell = once(shell, 'if(key)if(setFlag)key==="vi"?ctx.state.options.emacs=!1:key==="emacs"&&(ctx.state.options.vi=!1),ctx.state.options[key]=!0,updateShellopts(ctx);else if(unsetFlag)ctx.state.options[key]=!1,updateShellopts(ctx);',
		'if(key)if(setFlag)setShellOption(ctx,key,!0);else if(unsetFlag)setShellOption(ctx,key,!1);', 'shopt set-option dispatch');
	// A real unhandled errexit ends an interactive Bash shell. Do not infer
	// this from an arbitrary nonzero result (conditional failures are legal).
	shell = once(shell, 'if(error instanceof ErrexitError)return appendOutput(error.stdout,error.stderr),exitCode=error.exitCode,this.ctx.state.lastExitCode=exitCode,this.ctx.state.env.set("?",String(exitCode)),{stdout,stderr,exitCode,env:mapToRecord(this.ctx.state.env)};',
		'if(error instanceof ErrexitError)return appendOutput(error.stdout,error.stderr),exitCode=error.exitCode,this.ctx.state.lastExitCode=exitCode,this.ctx.state.env.set("?",String(exitCode)),{stdout,stderr,exitCode,vibeExit:!0,env:mapToRecord(this.ctx.state.env)};', 'errexit exit result');
	// The upstream pipeline already scopes the environment of each non-lastpipe
	// stage. Scope option mutations identically so child changes do not commit.
	shell = once(shell, 'new Map(ctx.state.env):null,result2;try{result2=await executeCommand2(command,stdin)}',
		'new Map(ctx.state.env):null,savedOptions=savedEnv?{...ctx.state.options}:null,result2;try{result2=await executeCommand2(command,stdin)}', 'pipeline option snapshot');
	shell = once(shell, 'else throw savedEnv&&(ctx.state.env=savedEnv),error',
		'else throw savedEnv&&(ctx.state.env=savedEnv,ctx.state.options=savedOptions),error', 'pipeline exceptional option restore');
	shell = once(shell, 'savedEnv&&(ctx.state.env=savedEnv),pipestatusExitCodes',
		'savedEnv&&(ctx.state.env=savedEnv,ctx.state.options=savedOptions),pipestatusExitCodes', 'pipeline option restore');
	// Both command-substitution implementations already save env and cwd.
	// Preserve the parent options too; ordinary Bash substitutions clear -e
	// unless POSIX mode is active (the vendor has no inherit_errexit option).
	const substitutionSnapshot='savedSuppressVerbose=ctx.state.suppressVerbose;ctx.state.suppressVerbose=!0;';
	const substitutionRestore=[
		'ctx.state.env=savedEnv,ctx.state.cwd=savedCwd,ctx.state.suppressVerbose=savedSuppressVerbose',
		'ctx.state.env=savedEnv,ctx.state.cwd=savedCwd,ctx.state.bashPid=savedBashPid'
	];
	const twice=(anchor,replacement,name)=>{
		if(shell.split(anchor).length!==3)throw Error('Dusk shell patch: expected two '+name+' anchors');
		shell=shell.split(anchor).join(replacement);
	};
	twice(substitutionSnapshot,
		'savedSuppressVerbose=ctx.state.suppressVerbose,savedOptions={...ctx.state.options};ctx.state.suppressVerbose=!0;if(!ctx.state.options.posix){ctx.state.options.errexit=!1;updateShellopts(ctx)}', 'substitution option snapshot');
	for(const anchor of substitutionRestore)twice(anchor,'ctx.state.options=savedOptions,'+anchor,'substitution option restore');
	// The special quoted-default expansion path must be allowed to inspect
	// an unset variable, just like the general parameter expansion path.
	shell = once(shell, 'isSet=await isVariableSet(ctx,varName),varValue=await getVariable2(ctx,varName),isEmpty2=varValue===""',
		'isSet=await isVariableSet(ctx,varName),varValue=await getVariable2(ctx,varName,!1),isEmpty2=varValue===""', 'quoted default under nounset');
	return source.slice(0, start) + JSON.stringify(shell) + source.slice(end);
};

export const patchDuskShell = (source) => {
	const anchor = '  processInput(input, raw, onEcho, onLine, onSignal) {';
	let patched = once(source, anchor,
		LINE_EDITING + '\n' + '  processCookedInput(input, raw, onEcho, onLine, onSignal) {',
		'line discipline');
	patched = once(patched, '      masterDataCb == null ? void 0 : masterDataCb(transformed);\n    },',
		String.raw`      masterDataCb == null ? void 0 : masterDataCb(transformed);
      // Ctrl+O places the next history line after the new shell prompt.
      if (discipline.operateNext && discipline.editing && !rawMode) {
        discipline.promptTail = ((discipline.promptTail || "") + new TextDecoder().decode(transformed)).slice(-discipline.prompt.length);
        if (discipline.promptTail === discipline.prompt) {
          const next = discipline.operateNext;
          discipline.operateNext = null;
          discipline.promptTail = "";
          discipline.buffer = next.line;
          discipline.cursor = Array.from(next.line).length;
          const index = discipline.history[next.index] === next.line ? next.index : discipline.history.lastIndexOf(next.line);
          discipline.histIndex = index < 0 ? null : index;
          masterDataCb?.(new TextEncoder().encode(next.line.replace(/[\x00-\x1f\x7f]/g, ch => "^" + String.fromCharCode(ch.charCodeAt(0) ^ 64))));
        }
      }
    },`, 'operate-and-get-next output');
	patched = once(patched, '    setRawMode(raw) {\n      rawMode = raw;\n    },',
		`    setRawMode(raw) {
      rawMode = raw;
    },
    takeEditRequest() {
      const request = discipline.editRequest ?? null;
      discipline.editRequest = null;
      return request;
    },
    setPrompt(prompt, history, size, complete, readline) {
      discipline.prompt = prompt;
      discipline.readline = readline;
      discipline.viCommandMode = false;
      discipline.viOperator = null;
      discipline.viCount = "";
      discipline.viReplaceCount = 0;
      discipline.promptTail = "";
      discipline.completion = complete;
      discipline.completionCols = () => cols;
      discipline.completionTab = null;
      discipline.completionConfirm = null;
      discipline.history = size > 0 ? history.slice(-size) : [];
      discipline.historySize = size;
      discipline.histIndex = null;
      discipline.draft = "";
      discipline.cursor = Array.from(discipline.buffer).length;
      discipline.escape = "";
      discipline.extraPrefix = "";
      clearTimeout(discipline.extraPrefixTimer);
      clearTimeout(discipline.searchEscapeTimer);
      discipline.searchEscapeTimer = undefined;
      discipline.search = null;
      discipline.undo = [];
      discipline.lastCommand = null;
      discipline.numericArg = null;
      discipline.quoted = null;
      discipline.charSearch = null;
      discipline.paste = null;
      discipline.pasteHighlighted = false;
      discipline.displayState = null;
      discipline.displayRegion = null;
      discipline.mark = 0;
      discipline.decoder ||= new TextDecoder();
      discipline.editing = true;
    },`, 'PTY prompt mode');
	patched = patchShellBinary(patched);
	return { patched, upstreamSha256: sha256(source), patchedSha256: sha256(patched) };
};
