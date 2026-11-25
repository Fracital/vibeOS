// fastfetch 2.71.0 src/detection/terminalshell/terminalshell_linux.c.
// Guest parent traversal and environment fallbacks. Non-Xfce terminal
// version probes and OS-specific process discovery are not yet translated.
import type { Guest } from '../../guest';
const basename = (s: string) => s.slice(s.lastIndexOf('/') + 1);
async function process(guest: Guest, pid: number) {
	const stat = await guest.readText('/proc/' + pid + '/stat');
	const m = /^(\d+) \((.*)\) \S+ (\d+) \d+ \d+ (-?\d+)/.exec(stat ?? '');
	if (!m) return undefined;
	const exe = (await guest.readText('/proc/' + pid + '/cmdline') ?? '').split('\0')[0] || m[2];
	return {pid,ppid:+m[3],processName:m[2],exe,exeName:basename(exe),exePath:await guest.readLink?.('/proc/' + pid + '/exe') ?? '',tty:+m[4]};
}
export async function ffDetectShell(guest: Guest) {
	let pid = guest.identity.ppid;
	const seen = new Set<number>();
	while(pid > 1 && !seen.has(pid)) {
		seen.add(pid);
		const p = await process(guest,pid);
		if (!p) break;
		if (/^(dsh|sh|bash|zsh|fish|dash|ksh|ash)$/.test(p.exeName)) return {exe:p.exe,exeName:p.exeName,exePath:p.exePath,pid:p.pid,ppid:p.ppid,processName:p.processName,prettyName:p.exeName,version:'',tty:p.tty || null};
		pid = p.ppid;
	}
	const exe = guest.env.SHELL || guest.identity.userShell;
	return {exe,exeName:basename(exe),exePath:'',pid:0,ppid:0,processName:basename(exe),prettyName:basename(exe),version:'',tty:null};
}
export async function ffDetectTerminal(guest: Guest) {
	let pid = guest.identity.ppid;
	const seen = new Set<number>();
	while(pid > 1 && !seen.has(pid)) {
		seen.add(pid);
		const p = await process(guest,pid);
		if (!p) break;
		if (p.exeName === 'xfce4-terminal') {
			const version = (await guest.run([p.exe,'--version'])).stdout.match(/xfce4-terminal\s+(\S+)/i)?.[1] ?? '';
			return {processName:p.processName,exe:p.exe,exeName:p.exeName,exePath:p.exePath,pid:p.pid,ppid:p.ppid,prettyName:'xfce4-terminal',version,tty:''};
		}
		pid = p.ppid;
	}
	const exe = guest.env.TERM_PROGRAM || guest.env.TERM || '';
	return {processName:exe,exe,exeName:basename(exe),exePath:'',pid:0,ppid:0,prettyName:exe,version:'',tty:''};
}
