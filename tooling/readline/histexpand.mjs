// GNU Readline 8.2, histexpand.c: history_tokenize for argument extraction.
export const HISTORY_TOKENIZE = String.raw`
    const history_tokenize = (line) => {
      const words = [];
      let word = "", quote = "", escape = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (escape) { word += ch; escape = false; continue; }
        if (ch === "\\" && quote !== "'") { word += ch; escape = true; continue; }
        if (quote) { word += ch; if (ch === quote) quote = ""; continue; }
        if (ch === "'" || ch === '"' || ch === "\x60") { word += ch; quote = ch; continue; }
        if (/\s/.test(ch) || /[;&|()<>]/.test(ch)) {
          if (word) { words.push(word); word = ""; }
          if (!/\s/.test(ch)) {
            let op = ch;
            if ((ch === "&" || ch === "|" || ch === ";" || ch === "<" || ch === ">") && line[i + 1] === ch) op += line[++i];
            words.push(op);
          }
          continue;
        }
        word += ch;
      }
      if (word) words.push(word);
      return words;
    };
`;

// GNU Readline 8.2, histexpand.c: event and word designators, modifiers.
// Shared by the interactive shell and the editor's history-expand-line.
export const HISTORY_EXPAND = String.raw`
    const get_history_event = (line, start, history, state, quote, result) => {
      let i = start + 1, event, matchedWord;
      const first = line[i];
      if (first === "!") { event = history.at(-1); i++; }
      else if (first === "#") { event = result; i++; }
      else if (first === "?" ) {
        const end = line.indexOf("?", i + 1);
        const query = end < 0 ? line.slice(i + 1) : line.slice(i + 1, end);
        i = end < 0 ? line.length : end + 1;
        const term = query || state.search;
        if (term) {
          event = history.findLast(entry => entry.includes(term));
          if (event !== undefined) {
            state.search = term;
            matchedWord = history_tokenize(event).find(word => word.includes(term));
            state.matchedWord = matchedWord;
          }
        }
      } else if (/^[-]?\d/.test(line.slice(i))) {
        const match = /^-?\d+/.exec(line.slice(i))[0];
        const n = Number(match);
        event = n < 0 ? history.at(n) : history[n - 1];
        i += match.length;
      } else if (first === ":" || first === "^" || first === "$" || first === "*" || first === "%") {
        event = history.at(-1);
      } else {
        const begin = i;
        while (i < line.length && !/[\s:;|&()<>]/.test(line[i]) && line[i] !== quote &&
            !(i > begin && line[i] === "-")) i++;
        const prefix = line.slice(begin, i);
        event = history.findLast(entry => entry.startsWith(prefix));
      }
      if (event === undefined) throw Error(line.slice(start, i) + ": event not found");
      return {event, i, matchedWord};
    };
    const history_expand_internal = (line, start, history, state, quote, result) => {
      let {event, i, matchedWord} = get_history_event(line, start, history, state, quote, result);
      const words = history_tokenize(event), last = words.length - 1;
      let printOnly = false;
      if (line[i] === ":" && /[0-9^$*%\-]/.test(line[i + 1] || "")) i++;
      const wordIndex = () => {
        const ch = line[i];
        if (ch === "^") { i++; return 1; }
        if (ch === "$") { i++; return last; }
        const digits = /^\d+/.exec(line.slice(i));
        if (!digits) return null;
        i += digits[0].length;
        return Number(digits[0]);
      };
      if (line[i] === "%") {
        i++;
        event = matchedWord ?? state.matchedWord;
        if (event === undefined) throw Error(line.slice(start, i) + ": %: no previous word matched");
      } else if (/[0-9^$*\-]/.test(line[i] || "")) {
        let from, to;
        if (line[i] === "*") { i++; from = 1; to = last; }
        else {
          from = wordIndex() ?? 0;
          to = from;
          if (line[i] === "*") { i++; to = last; }
          else if (line[i] === "-") { i++; to = wordIndex() ?? last - 1; }
        }
        if (from < 0 || to > last || (from > to && !(from === 1 && to === 0)))
          throw Error(line.slice(start, i) + ": bad word specifier");
        event = words.slice(from, to + 1).join(" ");
      }
      const substitute = (old, replacement, global) => {
        if (!old || !event.includes(old)) throw Error(line.slice(start, i) + ": substitution failed");
        const rep = replacement.replace(/\\&|&/g, ch => ch === "&" ? old : "&");
        event = global ? event.split(old).join(rep) : event.replace(old, () => rep);
      };
      while (line[i] === ":") {
        i++;
        let mod = line[i++], global = false;
        if (mod === "g" || mod === "a") { global = true; mod = line[i++]; }
        switch (mod) {
          case "p": printOnly = true; break;
          case "h": {
            const slash = event.lastIndexOf("/");
            if (slash >= 0) event = event.slice(0, slash) || "/";
            break;
          }
          case "t": event = event.slice(event.lastIndexOf("/") + 1); break;
          case "r": {
            const dot = event.lastIndexOf(".");
            if (dot > event.lastIndexOf("/")) event = event.slice(0, dot);
            break;
          }
          case "e": {
            const dot = event.lastIndexOf(".");
            event = dot > event.lastIndexOf("/") ? event.slice(dot) : "";
            break;
          }
          case "q": case "x": {
            const escape = text => "'" + text.replaceAll("'", "'\\''") + "'";
            event = mod === "q" ? escape(event) : event.split(/\s+/).map(escape).join(" ");
            break;
          }
          case "s": {
            const delimiter = line[i++];
            if (!delimiter) throw Error(line.slice(start, i) + ": substitution failed");
            const field = (replacement = false) => {
              let value = "";
              while (i < line.length && line[i] !== delimiter) {
                if (line[i] === "\\" && line[i + 1] === delimiter) i++;
                else if (replacement && line[i] === "\\" && line[i + 1] === "&") { value += "\\"; i++; }
                value += line[i++];
              }
              if (line[i] === delimiter) i++;
              return value;
            };
            const old = field() || state.substitution?.old || state.search;
            const replacement = field(true);
            substitute(old, replacement, global);
            state.substitution = {old, replacement};
            break;
          }
          case "&": {
            const sub = state.substitution;
            if (!sub) throw Error(line.slice(start, i) + ": no previous substitution");
            substitute(sub.old, sub.replacement, global);
            break;
          }
          default: throw Error(line.slice(start, i) + ": unrecognized history modifier");
        }
      }
      return {event, i, printOnly};
    };
    const history_expand = (line, history, state = {}) => {
      if (line.startsWith("^")) {
        const match = /^\^([^\^]+)\^([^\^]*)\^?(.*)$/.exec(line);
        if (match) {
          const previous = history.at(-1);
          if (!previous?.includes(match[1])) throw Error(":s^" + match[1] + "^" + match[2] + "^: substitution failed");
          return {line: previous.replace(match[1], () => match[2]) + match[3], changed: true, printOnly: false};
        }
      }
      let result = "", quote = "", changed = false, printOnly = false;
      for (let i = 0; i < line.length;) {
        const ch = line[i];
        if (ch === "\\" && quote !== "'" && i + 1 < line.length) {
          result += line.slice(i, i + 2); i += 2; continue;
        }
        if (ch === "'" || ch === '"') {
          if (!quote) quote = ch;
          else if (quote === ch) quote = "";
          result += ch; i++; continue;
        }
        const next = line[i + 1];
        if (ch !== "!" || quote === "'" || !next || /[\s=(]/.test(next) || (quote === '"' && next === '"')) {
          result += ch; i++; continue;
        }
        const expansion = history_expand_internal(line, i, history, state, quote, result);
        result += expansion.event;
        i = expansion.i;
        changed = true;
        printOnly ||= expansion.printOnly;
      }
      return {line: result, changed, printOnly};
    };
`;
