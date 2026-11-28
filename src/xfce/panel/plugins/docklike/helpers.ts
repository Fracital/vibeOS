// xfce4-docklike-plugin 0.5.1, src/Helpers.cpp. GPL-3.0-or-later.
// Help::String and the Help::Gtk timers. bufferToStdStringList and
// stdToBufferStringList are gchar** conversions with no counterpart (the
// key file reads and writes string arrays), getChildPosition is the index
// in Dock's box list, and cssClassAdd/Remove are the view's addCssClass.

// std::getline: a trailing delimiter yields no empty last token
export function split(str: string, list: string[], delim = ' '): void {
	if (str === '') return;
	const tokens = str.split(delim);
	if (tokens[tokens.length - 1] === '') tokens.pop();
	list.push(...tokens);
}

// std::tolower over unsigned chars in the C locale: ASCII only
export function toLowercase(str: string): string {
	return str.replace(/[A-Z]+/g, c => c.toLowerCase());
}

export function numericOnly(str: string): string {
	return str.replace(/[^0-9]/g, '');
}

// index -1 is std::string::npos: the last word
export function getWord(str: string, index: number, separator = ' '): string {
	if (index === -1) {
		// --str.end () of an empty string is undefined in the C++
		if (str === '') return '';
		let it = str.length - 1;
		while (it !== 0 && str[it] === separator)
			--it;

		const end = it + 1;

		while (it !== 0 && str[it] !== separator)
			--it;

		if (str[it] === separator)
			++it;

		return str.slice(it, end);
	}

	let it = 0;
	while (it !== str.length && str[it] === separator)
		++it;

	while (index > 0) {
		--index;
		while (it !== str.length && str[it] !== separator)
			++it;
		while (it !== str.length && str[it] === separator)
			++it;
	}
	if (it === str.length)
		return '';

	const start = it;

	while (it !== str.length && str[it] !== separator)
		++it;

	return str.slice(start, it);
}

// g_path_get_basename, then everything from the last '.' removed
export function pathBasename(str: string, removeSuffix = false): string {
	let basename: string;
	if (str === '') basename = '.';
	else {
		let last = str.length - 1;
		while (last >= 0 && str[last] === '/') last--;
		if (last === -1) basename = '/';
		else {
			let base = last;
			while (base >= 0 && str[base] !== '/') base--;
			basename = str.slice(base + 1, last + 1);
		}
	}
	if (removeSuffix) {
		const dot = basename.lastIndexOf('.');
		if (dot >= 0) basename = basename.slice(0, dot);
	}
	return basename;
}

// g_path_get_dirname
export function pathDirname(str: string): string {
	let base = str.lastIndexOf('/');
	if (base < 0) return '.';
	while (base > 0 && str[base] === '/') base--;
	return str.slice(0, base + 1);
}

// spaces, tabs and double quotes at both ends
export function trim(str: string): string {
	const skip = (c: string) => c === ' ' || c === '\t' || c === '"';
	let s = 0;
	while (s !== str.length && skip(str[s])) ++s;
	// std::string (s, e + 1) with s at end () reads past the string in the C++
	if (s === str.length) return '';
	let e = str.length - 1;
	while (e !== s && skip(str[e])) --e;
	return str.slice(s, e + 1);
}

// g_timeout_add: the function runs every mDuration ms until it returns false
export class Timeout {
	mDuration = 0;
	mFunction: () => boolean = () => false;
	mTimeoutId: ReturnType<typeof setTimeout> | 0 = 0;

	setup(ms: number, fn: () => boolean): void {
		this.mDuration = ms;
		this.mFunction = fn;
	}

	start(): void {
		this.stop();
		const tick = () => {
			const cont = this.mFunction();
			if (!cont) this.mTimeoutId = 0;
			// the function may have restarted or stopped the timer itself
			else if (this.mTimeoutId === id) id = this.mTimeoutId = setTimeout(tick, this.mDuration);
		};
		let id = setTimeout(tick, this.mDuration);
		this.mTimeoutId = id;
	}

	stop(): void {
		if (this.mTimeoutId) {
			clearTimeout(this.mTimeoutId);
			this.mTimeoutId = 0;
		}
	}
}

// g_idle_add
export class Idle {
	mFunction: () => boolean = () => false;
	mIdleId: ReturnType<typeof setTimeout> | 0 = 0;

	setup(fn: () => boolean): void {
		this.mFunction = fn;
	}

	start(): void {
		this.stop();
		const tick = () => {
			const cont = this.mFunction();
			if (!cont) this.mIdleId = 0;
			else if (this.mIdleId === id) id = this.mIdleId = setTimeout(tick, 0);
		};
		let id = setTimeout(tick, 0);
		this.mIdleId = id;
	}

	stop(): void {
		if (this.mIdleId !== 0) {
			clearTimeout(this.mIdleId);
			this.mIdleId = 0;
		}
	}
}
