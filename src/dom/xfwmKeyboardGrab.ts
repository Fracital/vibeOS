// Page-local keyboard ownership, shared by the WM's modal operations.
// Browser and host OS reserved keys are outside this contract.
type Owner = 'logout' | 'picker' | 'move-resize' | 'cycle' | 'shortcut';
let active: {owner: Owner} | undefined;

export const keyboardGrabOwner = (): Owner | undefined => active?.owner;

export const tryGrabKeyboard = (owner: Owner): (() => void) | undefined => {
	if(active)return;
	const token = {owner};
	active = token;
	return () => {
		if(active === token)active = undefined;
	};
};

// Keep normal DOM key delivery inside the mapped GDK grab target. WM
// accelerators are suspended separately, not by cancelling its key events.
export const tryGrabLogoutKeyboard = (target: HTMLElement): (() => void) | undefined => {
	if(!target.isConnected || !target.getClientRects().length || getComputedStyle(target).visibility !== 'visible')return;
	const unlock = tryGrabKeyboard('logout');
	if(!unlock)return;
	const doc = target.ownerDocument;
	const view = doc.defaultView!;
	const previous = doc.activeElement;
	const tabindex = target.getAttribute('tabindex');
	if(tabindex === null)target.tabIndex = -1;
	let last = target.contains(previous) && previous instanceof HTMLElement ? previous : target;
	let held = true;
	const focus = (): void => {
		if(!target.contains(last) || !last.isConnected)last = target;
		last.focus({preventScroll:true});
		if(!target.contains(doc.activeElement))target.focus({preventScroll:true});
	};
	const guard = (event: FocusEvent): void => {
		if(target.contains(event.target as Node)){
			if(event.target instanceof HTMLElement)last = event.target;
			return;
		}
		event.stopImmediatePropagation();
		focus();
	};
	const keys = (event: KeyboardEvent): void => {
		if(target.contains(event.target as Node))return;
		event.preventDefault();
		event.stopImmediatePropagation();
		focus();
	};
	// Focus entering an iframe can produce a window blur without a focusin.
	const frameFocus = (): void => {
		queueMicrotask(() => {
			if(held && doc.activeElement instanceof HTMLIFrameElement && !target.contains(doc.activeElement))focus();
		});
	};
	const release = (): void => {
		if(!held)return;
		held = false;
		view.removeEventListener('focusin',guard,true);
		view.removeEventListener('keydown',keys,true);
		view.removeEventListener('keyup',keys,true);
		view.removeEventListener('blur',frameFocus);
		unlock();
		if(tabindex === null)target.removeAttribute('tabindex');
		if(previous instanceof HTMLElement && previous.isConnected)previous.focus({preventScroll:true});
	};
	view.addEventListener('focusin',guard,true);
	view.addEventListener('keydown',keys,true);
	view.addEventListener('keyup',keys,true);
	view.addEventListener('blur',frameFocus);
	focus();
	if(!target.contains(doc.activeElement)){
		release();
		return;
	}
	return release;
};
