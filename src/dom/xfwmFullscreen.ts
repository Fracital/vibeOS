// The desktop owns the whole browser viewport. Fullscreen requires a user
// gesture; Keyboard Lock is optional and never prevents the browser's escape.
// The former key came from a default-on release, so even a stored true
// does not establish explicit consent to enter fullscreen.
const preference = 'vibeos.fullscreenMode.optIn';
export const fullscreenModeEnabled = (): boolean => {
	try {return localStorage.getItem(preference) === 'true';}
	catch {return false;}
};
let enabled = fullscreenModeEnabled();
let installed = false;
let pending = false;
let generation = 0;
type KeyboardLock = {lock(): Promise<void>; unlock(): void};
const keyboard = (): KeyboardLock | undefined =>
	(navigator as Navigator & {keyboard?: KeyboardLock}).keyboard;

const syncLock = (): void => {
	const current = ++generation;
	const device = keyboard();
	if(!device)return;
	if(!enabled || document.fullscreenElement !== document.documentElement){
		device.unlock();
		return;
	}
	void device.lock().then(() => {
		if(current !== generation && (!enabled || document.fullscreenElement !== document.documentElement))
			device.unlock();
	}).catch(() => {/* unsupported, denied, or focus changed */});
};
export const fullscreenGesture = (event: Event): void => {
	if(!event.isTrusted || !enabled || pending || document.fullscreenElement || !document.fullscreenEnabled)return;
	if(event.type === 'keydown' && ['Escape', 'Alt', 'Control', 'Meta', 'Shift'].includes((event as KeyboardEvent).key))return;
	pending = true;
	void document.documentElement.requestFullscreen().then(() => {
		// The setting may have been disabled while the request was pending.
		if(!enabled && document.fullscreenElement === document.documentElement)
			void document.exitFullscreen().catch(() => {});
	}).catch(() => {
		// A browser may reject a particular gesture. The next one can retry.
	}).finally(() => {pending = false;});
};
export const setFullscreenMode = (value: boolean): void => {
	enabled = value;
	try {localStorage.setItem(preference, String(value));} catch {}
	if(!value && document.fullscreenElement === document.documentElement)
		void document.exitFullscreen().catch(() => {});
	syncLock();
};
export const installFullscreenMode = (): void => {
	if(installed)return;
	installed = true;
	document.addEventListener('click', fullscreenGesture, true);
	document.addEventListener('keydown', fullscreenGesture, true);
	document.addEventListener('fullscreenchange', syncLock);
};
