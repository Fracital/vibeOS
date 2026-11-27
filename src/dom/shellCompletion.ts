// Dusk readline-style completion. All lookup stays in the guest filesystem.
import type { FSBackend } from '@nightnetwork/dusk';
import type { GuestVfs } from './guestVfs';
import { normalizePath } from './guestFs';

export interface CompletionEnvironment {
	cwd: string;
	home: string;
	path: string;
	builtins: string[];
	commands: string[];
}
export interface CompletionMatch { value: string; directory: boolean }
export interface CompletionResult { start: number; word: string; quote: string; matches: CompletionMatch[] }
type Lookup = Pick<FSBackend, 'readdir'> & Pick<GuestVfs, 'stat'>;
const resolve = (cwd: string, path: string) => normalizePath(path.startsWith('/') ? path : cwd + '/' + path);

// Read shell words up to the cursor. Quoted spaces and backslash escapes
// belong to a word; command separators start a new command position.
export function completionWord(prefix: string) {
	let start = 0, word = '', quote = '', opening = '', escape = false, command = true, active = false;
	let redirects = false;
	const finish = () => {
		if (active) {
			if (!redirects && command && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) command = false;
			redirects = false;
		}
		active = false; word = ''; opening = ''; quote = '';
	};
	const chars = Array.from(prefix);
	for (let i = 0; i < chars.length; i++) {
		const c = chars[i];
		if (!active && !quote && !escape && !/[\s;|&()<>]/.test(c)) {start = i; active = true;}
		if (escape) {word += c; escape = false; continue;}
		if (c === '\\' && quote !== "'") {escape = true; continue;}
		if (quote) {if (c === quote) quote = ''; else word += c; continue;}
		if (c === "'" || c === '"') {if (!word && i === start) opening = c; quote = c; active = true; continue;}
		if (/\s/.test(c)) {finish(); start = i + 1; continue;}
		if (/[;|&()]/.test(c)) {finish(); command = true; redirects = false; start = i + 1; continue;}
		if (/[<>]/.test(c)) {finish(); redirects = true; start = i + 1; continue;}
		word += c;
	}
	return {start, word, quote: opening && quote === opening ? quote : '', command: command && !redirects};
}
export async function completeShell(prefix: string, env: CompletionEnvironment, fs: Lookup,
	registered: readonly string[], pid: number): Promise<CompletionResult> {
	const token = completionWord(prefix), {word,command} = token;
	const caller = {pid}, entries = new Map<string, boolean>();
	const add = (value: string, directory = false) => {
		if (!value.startsWith(word)) return;
		entries.set(value, directory);
	};
	const scan = async (dir: string, fragment: string, display: string, executable: boolean) => {
		let names: string[];
		try {names = await fs.readdir(dir, caller);} catch {return;}
		for (const name of names) {
			if (!name.startsWith(fragment) || name.startsWith('.') && !fragment.startsWith('.') || name === '.' || name === '..') continue;
			try {
				const info = await fs.stat(resolve(dir,name), caller);
				if (executable && (info.isDirectory || !(info.mode & 0o111))) continue;
				add(display + name + (info.isDirectory ? '/' : ''), info.isDirectory);
			} catch { /* vanished or inaccessible */ }
		}
	};
	if (command && !word.includes('/') && !word.startsWith('~')) {
		for (const name of env.builtins) add(name);
		const dirs = env.path.split(':').map(p => resolve(env.cwd, p || '.'));
		for (const dir of new Set(dirs)) {
			await scan(dir, word, '', true);
			// Dusk's registered commands are executable virtual /bin entries;
			// use the live registry, including launchers registered after boot.
			for (const key of registered) {
				if (key.includes('/')) {
					const slash = key.lastIndexOf('/');
					if (key.slice(0,slash) === dir) add(key.slice(slash+1));
				} else if (dir === '/bin') add(key);
			}
		}
		if (dirs.includes('/bin') || dirs.includes('/usr/bin')) for (const name of env.commands) add(name);
	} else {
		const slash = word.lastIndexOf('/'), display = word.slice(0, slash + 1);
		const fragment = word.slice(slash + 1);
		let directory = display || '.';
		if (directory.startsWith('~/')) directory = env.home + directory.slice(1);
		if (word === '~') add('~/',true);
		else await scan(resolve(env.cwd, directory), fragment, display, false);
	}
	return {start:token.start,word,quote:token.quote,matches:[...entries].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([value,directory])=>({value,directory}))};
}
