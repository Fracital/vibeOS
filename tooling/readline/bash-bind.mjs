// Bash 5.2, builtins/bind.def: guest shell integration for readline bind.c.
import { EMACS_KEYMAP } from './emacs_keymap.mjs';
export const BASH_BIND = "const RL_EMACS_KEYMAP = " + JSON.stringify(EMACS_KEYMAP) + ";\n" + String.raw`
    const readlineConfig = rl_new_config();
    const readlineContext = () => ({application:"bash", term:historyVar("TERM") || "", home:historyVar("HOME") || "/home/user"});
    const readlineInit = () => {
      const context = readlineContext(), path = historyVar("INPUTRC");
      if (path !== undefined && path !== "") return rl_read_init_file(readlineConfig, path, historyRead, context);
      return rl_read_init_file(readlineConfig, context.home + "/.inputrc", historyRead, context) ||
        rl_read_init_file(readlineConfig, "/etc/inputrc", historyRead, context);
    };
    readlineInit();
    const bindBuiltin = script => {
      const args = historyArgs(script);
      if (args?.[0] !== "bind") return null;
      const error = text => { stderr.write("bash: bind: " + text + "\n"); return 1; };
      const oldMap = readlineConfig.keymap;
      try {
        let i = 1;
        if (args[i] === "-m") {
          const map = rl_get_keymap_by_name(args[i + 1]);
          if (!map) return error(args[i + 1] + ": invalid keymap name");
          readlineConfig.keymap = map;
          i += 2;
        }
        const map = readlineConfig.keymap;
        const bindings = map === "emacs-standard" ? {...RL_EMACS_KEYMAP, ...readlineConfig.maps[map]} : map === "emacs-meta" || map === "emacs-ctlx" ?
          Object.fromEntries(Object.entries({...RL_EMACS_KEYMAP,...readlineConfig.maps["emacs-standard"]}).filter(([seq])=>seq.startsWith(map === "emacs-meta" ? "\x1b" : "\x18")).map(([seq,fn])=>[seq.slice(1),fn])) : {...readlineConfig.maps[map]};
        const functions = [...new Set(Object.values(bindings).filter(value=>typeof value==="string"))].sort();
        const keyString = key => '"' + rl_untranslate_keyseq(key) + '"';
        const option = args[i++];
        if (option === "-f") return rl_read_init_file(readlineConfig, args[i], historyRead, readlineContext()) ? 0 : error(args[i] + ": cannot read file");
        if (option === "-l") { stdout.write(functions.join("\n") + "\n"); return 0; }
        if (option === "-p" || option === "-P") {
          for (const fn of functions) {
            const keys = Object.entries(bindings).filter(([,value])=>value===fn).map(([key])=>keyString(key));
            if (option === "-P") stdout.write(fn + " can be found on " + keys.join(", ") + ".\n");
            else for (const key of keys) stdout.write(key + ": " + fn + "\n");
          }
          return 0;
        }
        if (option === "-s" || option === "-S") {
          for (const [seq, value] of Object.entries(bindings)) if (value && typeof value === "object" && "macro" in value)
            stdout.write(keyString(seq) + ": " + keyString(value.macro) + "\n");
          return 0;
        }
        if (option === "-v" || option === "-V") {
          const variables = {...readlineConfig.variables, "editing-mode":readlineConfig.editingMode, keymap:readlineConfig.keymap};
          for (const key of Object.keys(variables).sort())
            stdout.write(option === "-v" ? "set " + key + " " + variables[key] + "\n" : key + " is set to " + variables[key] + "\n");
          return 0;
        }
        if (option === "-r") { rl_bind_keyseq(readlineConfig, rl_translate_keyseq(args[i] || ""), null); return 0; }
        if (option === "-u" || option === "-q") {
          const fn = args[i], keys = Object.entries(bindings).filter(([,value])=>value===fn).map(([key])=>key);
          if (option === "-u") { for (const key of keys) rl_bind_keyseq(readlineConfig, key, null); return 0; }
          if (!functions.includes(fn)) return error(fn + ": unknown function name");
          stdout.write(fn + " can be invoked via " + keys.map(keyString).join(", ") + ".\n");
          return 0;
        }
        if (option?.startsWith("-")) return error(option + ": unsupported option");
        // The shell quotes a binding as one argument: bind '"\\C-xq": "text"'.
        for (const binding of args.slice(i - 1)) if (!rl_parse_and_bind(readlineConfig, binding)) return error(binding + ": invalid key binding");
        return 0;
      } finally {
        // Explicit map selection is scoped to this invocation.
        if (args[1] === "-m") readlineConfig.keymap = oldMap;
      }
    };
`;
