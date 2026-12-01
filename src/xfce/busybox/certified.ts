// The applets the session kernel runs with the JS BusyBox image in place of
// busybox.wasm (native-busybox, on by default). An applet is listed only
// when its corpus in tests/differential/corpus matches busybox.wasm byte for
// byte (stdout, stderr, wait status, files) under both oracle kernels;
// tests/certified.test.mjs checks each entry has a ported main and a corpus.
// 'busybox' is the dispatcher's own forms (no applet, --list, --help).
// Not listed: sh and hush, not ported yet.
export const certifiedApplets: readonly string[] = [
	'busybox',
	'[', '[[', 'basename', 'cat', 'chmod', 'clear', 'cp', 'cut', 'date', 'dirname', 'du', 'echo',
	'egrep', 'env', 'expr', 'false', 'fgrep', 'find', 'grep', 'head', 'hexdump', 'id', 'ln', 'ls',
	'md5sum', 'mkdir', 'mv', 'od', 'printenv', 'printf', 'pwd', 'readlink', 'realpath', 'reset', 'rm',
	'rmdir', 'sed', 'seq', 'sha256sum', 'sleep', 'sort', 'stat', 'stty', 'tail', 'tee', 'test',
	'touch', 'tr', 'true', 'tty', 'uname', 'uniq', 'vi', 'wc', 'which', 'whoami', 'xargs', 'yes',
];
