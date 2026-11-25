// Thunar 4.21.7 c5787ce8, thunar/thunar-util.c: humanize_file_time.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial: C.UTF-8 English date formatting for the reference session.
// Arbitrary locale and the full GLib strftime extension set are pending.
// Input timestamps are milliseconds from vgtk FileInfo, not GLib seconds.
const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const two = (number: number) => String(number).padStart(2,'0');
function dateFormat(date: Date, format: string): string {
	const year = date.getFullYear(), month = date.getMonth(), day = date.getDate();
	const hour = date.getHours(), minute = date.getMinutes(), second = date.getSeconds();
	const dateText = two(month+1)+'/'+two(day)+'/'+two(year%100);
	const timeText = two(hour)+':'+two(minute)+':'+two(second);
	const values: Record<string,string> = {
		'%':'%',Y:String(year),y:two(year%100),m:two(month+1),d:two(day),e:String(day).padStart(2,' '),
		H:two(hour),I:two(hour%12||12),M:two(minute),S:two(second),p:hour<12?'AM':'PM',
		A:days[date.getDay()],a:days[date.getDay()].slice(0,3),B:months[month],b:months[month].slice(0,3),
		x:dateText,X:timeText,c:days[date.getDay()].slice(0,3)+' '+months[month].slice(0,3)+' '+String(day).padStart(2,' ')+' '+timeText+' '+year,
		F:String(year)+'-'+two(month+1)+'-'+two(day),T:timeText,R:two(hour)+':'+two(minute),
	};
	return format.replace(/%([%A-Za-z])/g,(token,key) => values[key] ?? token);
}
export function humanizeFileTime(ms: number | undefined, dateStyle: string, dateCustomStyle: string | null, now = new Date()): string {
	if (!ms || !Number.isFinite(ms)) return 'Unknown';
	const file = new Date(ms);
	if (!Number.isFinite(file.getTime())) return 'Unknown';
	const style = dateStyle.replace('THUNAR_DATE_STYLE_','');
	if (style === 'SIMPLE' || style === 'SHORT' || style === 'CUSTOM_SIMPLE') {
		const diff = (Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) - Date.UTC(file.getFullYear(),file.getMonth(),file.getDate())) / 86400000;
		if (diff === 0 || diff === 1) {
			const day = diff === 0 ? 'Today' : 'Yesterday';
			return style === 'SHORT' ? day+' at '+dateFormat(file,'%X') : day;
		}
		if (style === 'CUSTOM_SIMPLE') return dateFormat(file,dateCustomStyle ?? '');
		const weekday = diff > 1 && diff < 7;
		return dateFormat(file,style === 'SIMPLE' ? weekday?'%A':'%x' : weekday?'%A at %X':'%x at %X');
	}
	if (style === 'LONG') return dateFormat(file,'%c');
	if (style === 'YYYYMMDD') return dateFormat(file,'%Y-%m-%d %H:%M:%S');
	if (style === 'MMDDYYYY') return dateFormat(file,'%m-%d-%Y %H:%M:%S');
	if (style === 'DDMMYYYY') return dateFormat(file,'%d-%m-%Y %H:%M:%S');
	return dateFormat(file,dateCustomStyle ?? '');
}
