// POSIX regular expressions of busybox.wasm's libc: musl's TRE
// (src/regex/regcomp.c, regexec.c, tre-mem.c, regerror.c). Not ported
// yet: every entry point fails loudly instead of matching differently.

export const REG_EXTENDED = 1, REG_ICASE = 2, REG_NEWLINE = 4, REG_NOSUB = 8;
export const REG_NOTBOL = 1, REG_NOTEOL = 2;
export const REG_NOMATCH = 1;

export interface Regex {
	re_nsub: number;
}

export interface Regmatch {
	rm_so: number;
	rm_eo: number;
}

const missing = (): never => {
	throw new Error('busybox-js: musl regex (TRE) is not ported yet');
};

export function regcomp(pattern: string, cflags: number): { err: number; re: Regex | null } {
	void pattern;
	void cflags;
	return missing();
}

export function regexec(re: Regex, s: string, nmatch: number, pmatch: Regmatch[] | null, eflags: number): number {
	void re;
	void s;
	void nmatch;
	void pmatch;
	void eflags;
	return missing();
}

export function regfree(re: Regex): void {
	void re;
}

// regerror (): the message text of ERRCODE (not ported with the rest of TRE)
export function regerror(errcode: number, re: Regex | null): string {
	void errcode;
	void re;
	return missing();
}
