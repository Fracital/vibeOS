// fastfetch 2.71.0 src/common/impl/time.c, ffTimeToFullStr only.
// Other time functions are not needed by the first set of modules.
export function ffTimeToFullStr(epoch: number, offset: number): string {
	const date = new Date(epoch + offset * 60_000);
	const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
	const mins = String(Math.abs(offset) % 60).padStart(2, '0');
	return date.toISOString().slice(0, -1) + (offset < 0 ? '-' : '+') + hours + mins;
}
