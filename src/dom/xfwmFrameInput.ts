// A browser frame is a separate event tree. Capture easy_click in accessible
// child documents, and make iframe hit testing transparent while the parent
// knows the configured modifier is held. An opaque cross-origin frame cannot
// report keys pressed inside it; its chrome must be focused first.
import {easyClickHeld} from './xfwmBehavior';

export type PointerPoint = (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => {x: number; y: number};
export const pagePoint: PointerPoint = event => ({x: event.clientX, y: event.clientY});

let modifierTracking = false;
const modifierClass = 'vo-xfwm-easy-click-held';
const modifier = (event: KeyboardEvent): void => {
	document.documentElement.classList.toggle(modifierClass, easyClickHeld(event));
};
export const installEasyClickModifier = (): void => {
	if(modifierTracking)return;
	modifierTracking = true;
	const style = document.createElement('style');
	style.textContent = `html.${modifierClass} .vo-window iframe, html.${modifierClass} iframe.vibe-browser-frame {pointer-events:none!important}`;
	document.head.append(style);
	window.addEventListener('keydown', modifier, true);
	window.addEventListener('keyup', modifier, true);
	window.addEventListener('blur', () => document.documentElement.classList.remove(modifierClass));
};

export const watchXfwmFrameInput = (container: HTMLElement, down: (event: PointerEvent, capture: HTMLElement, point: PointerPoint) => void): (() => void) => {
	const watch = (scope: ParentNode, point: PointerPoint): (() => void) => {
		const frames = new Map<HTMLIFrameElement, () => void>();
		const track = (): void => {
			const current = new Set(scope.querySelectorAll('iframe'));
			for(const [frame, cleanup] of frames){
				if(!current.has(frame)){cleanup(); frames.delete(frame);}
			}
			for(const frame of current){
				if(frames.has(frame))continue;
				let cleanupDoc = (): void => {};
				const load = (): void => {
					cleanupDoc();
					cleanupDoc = (): void => {};
					let doc: Document | null;
					try {doc = frame.contentDocument;} catch {return;}
					if(!doc?.documentElement)return;
					const child = doc;
					const childPoint: PointerPoint = event => {
						const rect = frame.getBoundingClientRect();
						const sx = rect.width / (frame.offsetWidth || rect.width || 1);
						const sy = rect.height / (frame.offsetHeight || rect.height || 1);
						return point({clientX: rect.left + (frame.clientLeft + event.clientX) * sx, clientY: rect.top + (frame.clientTop + event.clientY) * sy});
					};
					const onDown = (event: PointerEvent): void => down(event, child.documentElement, childPoint);
					const context = (event: MouseEvent): void => {
						if(easyClickHeld(event)){event.preventDefault(); event.stopImmediatePropagation();}
					};
					child.addEventListener('pointerdown', onDown, true);
					child.addEventListener('contextmenu', context, true);
					child.addEventListener('keydown', modifier, true);
					child.addEventListener('keyup', modifier, true);
					const stopNested = watch(child, childPoint);
					cleanupDoc = () => {
						stopNested();
						child.removeEventListener('pointerdown', onDown, true);
						child.removeEventListener('contextmenu', context, true);
						child.removeEventListener('keydown', modifier, true);
						child.removeEventListener('keyup', modifier, true);
					};
				};
				frame.addEventListener('load', load);
				load();
				frames.set(frame, () => {frame.removeEventListener('load', load); cleanupDoc();});
			}
		};
		const observer = new MutationObserver(track);
		observer.observe(scope, {childList: true, subtree: true});
		track();
		return () => {observer.disconnect(); for(const cleanup of frames.values())cleanup(); frames.clear();};
	};
	return watch(container, pagePoint);
};
