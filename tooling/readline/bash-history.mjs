// Bash 5.2, builtins/history.def and builtins/fc.def: interactive history
// dispatch. Dusk's guest filesystem remains the sole history store.
export const BASH_HISTORY = String.raw`
    const historyExpansionState = {};
    let historyEnabled = true;
    const historyFs = getFs2();
    const historyEnv = () => ({...(proc.env || {}), ...(globalThis.__dshPromptEnv || {})});
    const historyVar = key => bash.state.env.get(key) ?? historyEnv()[key];
    const historyPath = () => historyVar("HISTFILE") ?? ((historyVar("HOME") || "/home/user") + "/.dsh_history");
    const historySize = () => {
      const value = Number(historyVar("HISTSIZE") ?? 1000);
      return Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), 0), 100000) : 1000;
    };
    const historyRead = path => {
      const bytes = historyFs.readFile(path);
      return typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
    };
    const historyLines = () => {
      try {
        const size = historySize();
        if (!size || !historyPath()) return [];
        return historyRead(historyPath()).split("\n").filter(Boolean).slice(-size);
      } catch { return []; }
    };
    const historyWrite = lines => {
      const path = historyPath(), size = historySize();
      if (path) historyFs.writeFile(path, size && lines.length ? lines.slice(-size).join("\n") + "\n" : "");
    };
    const historySave = line => {
      if (!line.trim() || !historySize()) return;
      const options = (historyVar("HISTCONTROL") || "").split(":");
      if ((options.includes("ignorespace") || options.includes("ignoreboth")) && line.startsWith(" ")) return;
      let lines = historyLines();
      if ((options.includes("ignoredups") || options.includes("ignoreboth")) && lines.at(-1) === line) return;
      if (options.includes("erasedups")) lines = lines.filter(entry => entry !== line);
      lines.push(line);
      try { historyWrite(lines); } catch {}
    };
    const historyUnquote = word => {
      let value = "", quote = "";
      for (let i = 0; i < word.length; i++) {
        const ch = word[i];
        if (ch === "\\" && quote !== "'" && i + 1 < word.length) {
          value += word[++i]; continue;
        }
        if (!quote && (ch === "'" || ch === '"')) { quote = ch; continue; }
        if (quote && ch === quote) { quote = ""; continue; }
        value += ch;
      }
      return value;
    };
    const historyArgs = script => {
      const words = history_tokenize(script);
      return words.some(word => /^[;&|()<>]+$/.test(word)) ? null : words.map(historyUnquote);
    };
    const historyBuiltin = script => {
      const args = historyArgs(script);
      if (args?.[0] !== "history") return null;
      const arg = args[1], rest = args.slice(2);
      const lines = historyLines();
      const error = text => { stderr.write("bash: history: " + text + "\n"); return 1; };
      try {
        if (arg === "-c") { historyWrite([]); return 0; }
        if (arg === "-s") { historySave(rest.join(" ")); return 0; }
        if (arg === "-p") {
          let status = 0;
          for (const word of rest) {
            try { stdout.write(history_expand(word, lines, historyExpansionState).line + "\n"); }
            catch { status = error(word + ": history expansion failed"); }
          }
          return status;
        }
        if (arg === "-d") {
          const offsets = /^(-?\d+)(?:-(-?\d+))?$/.exec(rest[0] || "");
          if (!offsets) return error((rest[0] || "") + ": history position out of range");
          const index = text => Number(text) < 0 ? lines.length + Number(text) : Number(text) - 1;
          const first = index(offsets[1]), last = offsets[2] === undefined ? first : index(offsets[2]);
          if (first < 0 || first >= lines.length || last < first || last >= lines.length)
            return error(rest[0] + ": history position out of range");
          lines.splice(first, last - first + 1);
          historyWrite(lines); return 0;
        }
        if (arg && !/^\d+$/.test(arg)) return error(arg + ": invalid option");
        const start = arg ? Math.max(0, lines.length - Number(arg)) : 0;
        for (let i = start; i < lines.length; i++) stdout.write(String(i + 1).padStart(5) + "  " + lines[i] + "\n");
        return 0;
      } catch (e) { return error(String(e.message || e)); }
    };
    const fc_gethnum = (word, entries, fallback) => {
      if (word === undefined) return fallback;
      if (/^-?\d+$/.test(word)) {
        const n = Number(word);
        return n < 0 ? Math.max(0, entries.length + n) : Math.min(entries.length - 1, n - 1);
      }
      return entries.findLastIndex(entry => entry.startsWith(word));
    };
    const fc_edit = async (text, editor) => {
      const path = "/tmp/dsh-fc-" + Math.random().toString(36).slice(2);
      try {
        historyFs.writeFile(path, text + "\n");
        const status = await runOnce(bash, editor + " " + path, "");
        if (status !== 0) return {status};
        return {status: 0, line: historyRead(path).replace(/\n+$/, "")};
      } catch (e) {
        stderr.write("bash: fc: " + String(e.message || e) + "\n");
        return {status: 1};
      } finally {
        try { historyFs.unlink(path); } catch {}
      }
    };
    const fc_builtin = async script => {
      const args = historyArgs(script);
      if (args?.[0] !== "fc") return null;
      const entries = historyLines();
      let list = false, reverse = false, numbers = true, immediate = false, editor;
      let i = 1;
      for (; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--") { i++; break; }
        if (!/^-[elnrs]+$/.test(arg)) break;
        for (const ch of arg.slice(1)) {
          if (ch === "l") list = true;
          if (ch === "n") numbers = false;
          if (ch === "r") reverse = true;
          if (ch === "s") immediate = true;
          if (ch === "e") editor = args[++i];
        }
      }
      if (editor === "-") immediate = true;
      const replacements = [];
      if (immediate) {
        while (args[i]?.includes("=")) {
          const arg = args[i++], sep = arg.indexOf("=");
          replacements.push([arg.slice(0, sep), arg.slice(sep + 1)]);
        }
      }
      const first = fc_gethnum(args[i], entries, Math.max(0, entries.length - (list ? 16 : 1)));
      const last = fc_gethnum(args[i + 1], entries, list ? entries.length - 1 : first);
      if (!entries.length || first < 0 || last < 0) {
        stderr.write("bash: fc: no command found\n"); return {status: 1};
      }
      let sequence = Array.from({length: Math.abs(last - first) + 1}, (_, n) => first + n * (last < first ? -1 : 1));
      if (reverse) sequence.reverse();
      if (list) {
        for (const n of sequence) stdout.write((numbers ? String(n + 1) + "\t " : "\t ") + entries[n] + "\n");
        return {status: 0};
      }
      let text = sequence.map(n => entries[n]).join("\n");
      if (immediate) {
        for (const [old, replacement] of replacements) text = text.split(old).join(replacement);
        stderr.write(text + "\n");
        return {status: 0, line: text};
      }
      return fc_edit(text, editor || historyVar("FCEDIT") || historyVar("EDITOR") || "vi");
    };
    const editAndExecute = async line => fc_edit(line, historyVar("VISUAL") || historyVar("EDITOR") || "emacs");
    const prompt = () => {
      const e = historyEnv(), h = e.HOME || "", c = dshCwdState || proc.cwd() || e.PWD || "/";
      const d = h && (c === h || c.startsWith(h + "/")) ? "~" + c.slice(h.length) : c;
      const u = (e.USER || "user") + "@" + (e.HOSTNAME || "vibeos"), color = (e.TERM || "").includes("color");
      const p = "\u2b22 " + (color ? "\x1b[1;32m" + u + "\x1b[0m" : u) + ":" + (color ? "\x1b[1;34m" + d + "\x1b[0m" : d) + "$ ";
      try {
        ipc.send({f: "vibe.tty.prompt", prompt: p, history: historyLines(), size: historySize(),
          readline: readlineConfig, cwd: c, home: h, path: bash.state.env.get("PATH") || e.PATH || "/usr/bin:/bin",
          builtins: [...SHELL_BUILTINS, "history", "fc", "bind", ...bash.state.functions.keys(),
            ...Array.from(bash.state.env.keys()).filter(k => k.startsWith("BASH_ALIAS_")).map(k => k.slice(11))],
          commands: [...bash.commands.keys()]});
      } catch {}
      stdout.write((readlineConfig.variables["enable-bracketed-paste"] === "off" ? "" : "\x1b[?2004h") + p);
    };
`;
