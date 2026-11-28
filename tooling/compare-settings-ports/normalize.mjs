// Normalization masks the values that MUST differ between the reference
// (wasm) run and the candidate (JS port) run so the rest compares exactly.
// Each applied rule is recorded, so the harness prints exactly what it
// masked. Three kinds of value differ by construction:
//   - process ids: the two runs are different processes, and a spawn within
//     one run gets a fresh pid. Every collected pid maps to the token <pid>.
//   - timestamps: GLib log lines (g_message, g_critical) carry HH:MM:SS.mmm.
//   - window ids: the WM hands out vo-window-<serial> ids per run.
// Nothing else is touched: a different exit code, a different stderr string
// or a different xfconf write stays a difference.

const TIMESTAMP = () => /\b\d{2}:\d{2}:\d{2}\.\d{3}\b/g;
const WINDOW_ID = () => /vo-window-\d+/g;
const PID_KEYS = new Set(['pid', 'ppid', 'pgid', 'sid', 'launchPid', 'managerPid', 'childPid', 'childPpid']);

// Collect every integer the result marks as a pid, so string occurrences of
// those exact numbers (for example "(xfce4-settings-manager:1234):") can be
// masked without touching unrelated numbers such as a 640 px window width.
export function collectPids(value, into = new Set()) {
	if (Array.isArray(value)) {
		for (const item of value) collectPids(item, into);
	} else if (value && typeof value === 'object') {
		for (const [key, v] of Object.entries(value)) {
			if (PID_KEYS.has(key) && Number.isInteger(v) && v > 0) into.add(v);
			else collectPids(v, into);
		}
	}
	return into;
}

export function normalize(value, options = {}) {
	const applied = options.applied ?? new Set();
	const pids = options.pids ?? collectPids(value);
	const pidList = [...pids].filter((p) => Number.isInteger(p) && p > 0).sort((a, b) => b - a);
	const maskText = (input) => {
		let out = input;
		const stamped = out.replace(TIMESTAMP(), 'HH:MM:SS.mmm');
		if (stamped !== out) { applied.add('timestamp'); out = stamped; }
		const windowed = out.replace(WINDOW_ID(), 'vo-window-<n>');
		if (windowed !== out) { applied.add('windowId'); out = windowed; }
		// Longest pids first so a shorter pid is not a prefix match inside a
		// longer one; the word boundaries already prevent that, but ordering
		// keeps the applied set stable.
		for (const pid of pidList) {
			const masked = out.replace(new RegExp('\\b' + pid + '\\b', 'g'), '<pid>');
			if (masked !== out) { applied.add('pid'); out = masked; }
		}
		return out;
	};
	const walk = (v, key) => {
		if (typeof v === 'string') return maskText(v);
		if (Array.isArray(v)) return v.map((item) => walk(item, key));
		if (v && typeof v === 'object') {
			const out = {};
			for (const [k, val] of Object.entries(v)) out[k] = walk(val, k);
			return out;
		}
		if (typeof v === 'number' && PID_KEYS.has(key) && pids.has(v)) {
			applied.add('pid');
			return '<pid>';
		}
		return v;
	};
	return { value: walk(value, undefined), applied: [...applied].sort() };
}
