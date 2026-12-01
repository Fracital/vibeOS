// The applets the session kernel runs with the JS BusyBox image in place of
// busybox.wasm (native-busybox, on by default). An applet is listed only
// when its corpus in tests/differential/corpus matches busybox.wasm byte for
// byte (stdout, stderr, wait status, files) under both oracle kernels;
// tests/certified.test.mjs checks each entry has a ported main and a corpus.
// 'busybox' is the dispatcher's own forms (no applet, --list, --help).
// Left out though ported: expr, whose ':' and match operators need the
// musl TRE regex (runtime/regex.ts is not ported).
export const certifiedApplets: readonly string[] = [
	'busybox',
	'[', '[[', 'basename', 'cat', 'chmod', 'clear', 'cp', 'cut', 'date', 'dirname', 'du', 'echo',
	'env', 'false', 'find', 'head', 'hexdump', 'id', 'ln', 'ls', 'md5sum', 'mkdir', 'mv', 'od', 'printenv',
	'printf', 'pwd', 'readlink', 'realpath', 'reset', 'rm', 'rmdir', 'seq', 'sha256sum', 'sleep',
	'sort', 'stat', 'stty', 'tail', 'tee', 'test', 'touch', 'tr', 'true', 'tty', 'uname', 'uniq',
	'wc', 'which', 'whoami', 'xargs', 'yes',
];
