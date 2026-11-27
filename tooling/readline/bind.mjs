// GNU Readline 8.2, bind.c: key notation, keymaps, and init-file input.
// The guest shell supplies file reads and environment values.
export const BIND = String.raw`
    const rl_translate_keyseq = text => {
      let result = "";
      for (let i = 0; i < text.length;) {
        let control = false, meta = false;
        while (text[i] === "\\" && /^[cCmM]-/.test(text.slice(i + 1))) {
          if (text[i + 1].toLowerCase() === "c") control = true;
          else meta = true;
          i += 3;
        }
        let ch = text[i++] || "";
        if (ch === "\\" && i < text.length) {
          ch = text[i++];
          const escapes = {a:"\x07", b:"\x08", d:"\x7f", e:"\x1b", E:"\x1b", f:"\x0c", n:"\n", r:"\r", t:"\t", v:"\x0b"};
          if (Object.hasOwn(escapes, ch)) ch = escapes[ch];
          else if (ch === "x") {
            const hex = /^[0-9a-fA-F]{1,2}/.exec(text.slice(i))?.[0];
            if (hex) { ch = String.fromCharCode(parseInt(hex,16)); i += hex.length; }
          } else if (/[0-7]/.test(ch)) {
            const oct = ch + (/^[0-7]{0,2}/.exec(text.slice(i))?.[0] || "");
            ch = String.fromCharCode(parseInt(oct,8)); i += oct.length - 1;
          }
        }
        if (control && ch) ch = ch === "?" ? "\x7f" : String.fromCharCode(ch.toUpperCase().charCodeAt(0) & 31);
        if (meta) result += "\x1b";
        result += ch;
      }
      return result;
    };
    const rl_untranslate_keyseq = seq => Array.from(seq).map(ch => {
      const code = ch.charCodeAt(0);
      if (code === 27) return "\\e";
      if (code === 127) return "\\C-?";
      if (code < 32) return "\\C-" + String.fromCharCode(code === 0 ? 64 : code + 96);
      if (ch === '"' || ch === "\\") return "\\" + ch;
      return ch;
    }).join("");
    const rl_new_config = () => ({
      editingMode: "emacs", keymap: "emacs-standard",
      maps: {"emacs-standard":{}, "vi-insertion":{}, "vi-move":{}},
      variables: {"bell-style":"audible", "enable-bracketed-paste":"on", "keyseq-timeout":"500",
        "completion-query-items":"100", "completion-ignore-case":"off", "show-all-if-ambiguous":"off"}
    });
    const rl_get_keymap_by_name = name => ({
      emacs:"emacs-standard", "emacs-standard":"emacs-standard", "emacs-meta":"emacs-meta",
      "emacs-ctlx":"emacs-ctlx", vi:"vi-move", "vi-command":"vi-move", "vi-move":"vi-move",
      "vi-insert":"vi-insertion", "vi-insertion":"vi-insertion"
    })[name];
    const rl_bind_keyseq = (config, seq, action, map = config.keymap) => {
      if (map === "emacs-meta") { seq = "\x1b" + seq; map = "emacs-standard"; }
      else if (map === "emacs-ctlx") { seq = "\x18" + seq; map = "emacs-standard"; }
      config.maps[map] ||= {};
      Object.defineProperty(config.maps[map], seq, {value:action, writable:true, enumerable:true, configurable:true});
    };
    const rl_set_variable = (config, name, value) => {
      if (name === "editing-mode") {
        if (value !== "emacs" && value !== "vi") return false;
        config.editingMode = value;
        config.keymap = value === "vi" ? "vi-insertion" : "emacs-standard";
      } else if (name === "keymap") {
        const map = rl_get_keymap_by_name(value);
        if (!map) return false;
        config.keymap = map;
      } else config.variables[name] = value;
      return true;
    };
    const rl_parse_and_bind = (config, text) => {
      const line = text.trim();
      if (!line || line.startsWith("#")) return true;
      const setting = /^set\s+([^\s]+)\s+([^\s#]+)/.exec(line);
      if (setting) return rl_set_variable(config, setting[1], setting[2]);
      const binding = /^"((?:\\.|[^"\\])*)"\s*:\s*(.*?)\s*$/.exec(line);
      const named = /^([^:\s]+)\s*:\s*(.*?)\s*$/.exec(line);
      if (!binding && !named) return false;
      const lhs = binding ? rl_translate_keyseq(binding[1]) :
        rl_translate_keyseq(named[1].replace(/^(?:Control|Ctrl|C)-/i,"\\C-").replace(/^(?:Meta|M)-/i,"\\M-"));
      let rhs = (binding || named)[2];
      if (!lhs || !rhs) return false;
      const macro = /^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/.exec(rhs);
      if (macro) rhs = {macro:rl_translate_keyseq(macro[1])};
      else rhs = rhs.split(/\s+/)[0];
      rl_bind_keyseq(config, lhs, rhs);
      return true;
    };
    const rl_read_init_file = (config, filename, read, context = {}, depth = 0) => {
      if (depth > 16) return false;
      let content;
      try { content = read(filename); } catch { return false; }
      const conditions = [];
      const active = () => conditions.every(Boolean);
      for (const raw of content.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith("$if ")) {
          const test = line.slice(4).trim(), eq = test.indexOf("=");
          let enabled;
          if (eq < 0) enabled = test === "bash" || test === context.application;
          else {
            const name = test.slice(0,eq), value = test.slice(eq + 1);
            if (name === "mode") enabled = config.editingMode === value;
            else if (name === "term") enabled = context.term === value || context.term?.split("-")[0] === value;
            else if (name === "application") enabled = context.application === value;
            else enabled = false;
          }
          conditions.push(!!enabled); continue;
        }
        if (line === "$else") { if (conditions.length) conditions.push(!conditions.pop()); continue; }
        if (line === "$endif") { conditions.pop(); continue; }
        if (!active()) continue;
        if (line.startsWith("$include ")) {
          let path = line.slice(9).trim();
          if (path.startsWith("~/")) path = (context.home || "/home/user") + path.slice(1);
          rl_read_init_file(config, path, read, context, depth + 1);
        } else rl_parse_and_bind(config, line);
      }
      return true;
    };
`;
