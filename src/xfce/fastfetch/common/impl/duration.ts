// fastfetch 2.71.0 src/common/impl/duration.c
export function ffDurationAppendNum(totalSeconds: number, abbreviation = false, spaceBeforeUnit = true): string {
	const space = spaceBeforeUnit ? ' ' : '';
	if (totalSeconds < 60) return totalSeconds + space + (abbreviation ? 'sec' : 'second') + (totalSeconds === 1 ? '' : 's');
	const seconds = totalSeconds % 60;
	totalSeconds = Math.floor(totalSeconds / 60);
	if (seconds >= 30) totalSeconds++;
	const minutes = totalSeconds % 60;
	totalSeconds = Math.floor(totalSeconds / 60);
	const hours = totalSeconds % 24;
	const days = Math.floor(totalSeconds / 24);
	const parts: string[] = [];
	if (days > 0) parts.push(days + space + (abbreviation ? 'd' : (days === 1 ? 'day' : 'days') + (days >= 100 ? '(!)' : '')));
	if (hours > 0) parts.push(hours + space + (abbreviation ? 'h' : hours === 1 ? 'hour' : 'hours'));
	if (minutes > 0) parts.push(minutes + space + (abbreviation ? 'm' : minutes === 1 ? 'min' : 'mins'));
	return parts.join(abbreviation ? ' ' : ', ');
}
