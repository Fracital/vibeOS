// The native kernel returns a final POSIX waitpid status, not an exit code.
// Decode only where a native wait result enters shell command semantics.
// Stopped and continued notifications are not final termination statuses.
export function shellExitStatus(status: number): number {
	if (!Number.isInteger(status) || status < 0 || status > 0xffff)
		throw new RangeError('Invalid wait status ' + status);
	const signal = status & 0x7f;
	if (signal === 0x7f) throw new RangeError('Non-final wait status ' + status);
	return signal ? 128 + signal : (status >>> 8) & 0xff;
}
