// Opt-in presentation boundary. The renderer owns complete device-pixel
// snapshots; the WM owns the canvas, lifetime, allocation and rounded clip.
// Structural typing avoids a dependency on the renderer implementation.
export interface ClientPaintGroupPresenter {
	readonly width: number;
	readonly height: number;
	present(canvas: HTMLCanvasElement, scale: number): void;
}
export interface ClientPaintFrame {
	readonly width: number;
	readonly height: number;
	readonly scale: number;
}
export interface ClientPaintHost {
	// Begin a new complete snapshot. The returned object is a one-shot token.
	// Until presentation succeeds the ordinary semantic DOM is visible.
	beginFrame(): ClientPaintFrame | undefined;
	presentComplete(frame: ClientPaintFrame, group: ClientPaintGroupPresenter): boolean;
	invalidate(): void;
	dispose(): void;
}

// Event-driven DPR watcher shared by active client snapshots.
// Uses matchMedia resolution queries + resize instead of a 60fps rAF loop.
interface ScaleWatch {scale: number; media?: MediaQueryList; onScale: () => void; listeners: Set<() => void>}
const scaleWatches = new WeakMap<Window, ScaleWatch>();
function watchScale(view: Window, listener: () => void): () => void {
	let watch = scaleWatches.get(view);
	if(!watch){
		const state: ScaleWatch = {scale: view.devicePixelRatio,onScale: () => {},listeners: new Set()};
		const rearm = (): void => {
			state.media?.removeEventListener('change',state.onScale);
			state.media = undefined;
			if(!state.listeners.size || !view.matchMedia)return;
			state.media = view.matchMedia(`(resolution: ${state.scale}dppx)`);
			state.media.addEventListener('change',state.onScale,{once:true});
		};
		state.onScale = (): void => {
			if(view.devicePixelRatio !== state.scale){
				state.scale = view.devicePixelRatio;
				for(const callback of [...state.listeners])callback();
			}
			rearm();
		};
		view.addEventListener('resize',state.onScale);
		scaleWatches.set(view,state);
		watch = state;
	}
	const state = watch;
	state.listeners.add(listener);
	if(state.listeners.size === 1 && view.matchMedia){
		state.media = view.matchMedia(`(resolution: ${state.scale}dppx)`);
		state.media.addEventListener('change',state.onScale,{once:true});
	}
	return () => {
		state.listeners.delete(listener);
		if(!state.listeners.size){
			state.media?.removeEventListener('change',state.onScale);
			state.media = undefined;
			view.removeEventListener('resize',state.onScale);
			if(scaleWatches.get(view) === state)scaleWatches.delete(view);
		}
	};
}

export function attachClientPaint(content: HTMLElement, semantic: HTMLElement): ClientPaintHost {
	if(semantic.parentElement !== content || content.childElementCount !== 1)
		throw Error('Client paint requires the sole direct semantic root');
	const document = content.ownerDocument;
	const view = document.defaultView;
	if(!view)throw Error('Client paint requires a window');
	const canvas = document.createElement('canvas');
	canvas.className = 'vo-client-paint-canvas';
	canvas.setAttribute('aria-hidden','true');
	canvas.hidden = true;
	canvas.width = canvas.height = 0;
	semantic.classList.add('vo-client-paint-semantic');
	content.prepend(canvas);

	let disposed = false;
	let pending: ClientPaintFrame | undefined;
	let presented: ClientPaintFrame | undefined;
	let stopScaleWatch: (() => void) | undefined;
	const allocation = (): ClientPaintFrame | undefined => {
		if(disposed || !content.isConnected || semantic.parentElement !== content ||
			canvas.parentElement !== content || content.childElementCount !== 2 ||
			content.scrollLeft !== 0 || content.scrollTop !== 0)return;
		const scale = view.devicePixelRatio;
		const width = Math.round(content.clientWidth * scale);
		const height = Math.round(content.clientHeight * scale);
		if(!Number.isFinite(scale) || scale <= 0 || !Number.isSafeInteger(width) ||
			!Number.isSafeInteger(height) || width <= 0 || height <= 0)return;
		return {width,height,scale};
	};
	const matches = (frame: ClientPaintFrame, current = allocation()): boolean =>
		current !== undefined && frame.width === current.width &&
		frame.height === current.height && frame.scale === current.scale;
	const invalidate = (): void => {
		pending = presented = undefined;
		stopScaleWatch?.();
		stopScaleWatch = undefined;
		content.classList.remove('vo-client-paint-ready');
		canvas.hidden = true;
	};
	const checkAllocation = (): void => {
		const frame = pending ?? presented;
		if(frame && !matches(frame))invalidate();
	};
	const observer = new ResizeObserver(checkAllocation);
	observer.observe(content);
	const children = new MutationObserver(checkAllocation);
	children.observe(content,{childList:true});
	content.addEventListener('scroll',checkAllocation);
	view.addEventListener('resize',checkAllocation);

	return {
		beginFrame() {
			invalidate();
			const frame = allocation();
			if(frame){
				pending = Object.freeze(frame);
				stopScaleWatch = watchScale(view,checkAllocation);
			}
			return pending;
		},
		presentComplete(frame,group) {
			if(disposed || frame !== pending)return false;
			if(!matches(frame) || group.width !== frame.width || group.height !== frame.height){
				invalidate();
				return false;
			}
			// Do not expose a partially written or failed frame. A synchronous
			// present must have installed the complete backing before return.
			try {
				group.present(canvas,frame.scale);
				if(disposed || pending !== frame)return false;
				if(canvas.width !== frame.width || canvas.height !== frame.height || !matches(frame)){
					invalidate();
					return false;
				}
			}catch(error){
				invalidate();
				throw error;
			}
			pending = undefined;
			presented = frame;
			canvas.hidden = false;
			content.classList.add('vo-client-paint-ready');
			return true;
		},
		invalidate,
		dispose() {
			if(disposed)return;
			disposed = true;
			invalidate();
			observer.disconnect();
			children.disconnect();
			content.removeEventListener('scroll',checkAllocation);
			view.removeEventListener('resize',checkAllocation);
			semantic.classList.remove('vo-client-paint-semantic');
			canvas.remove();
			// Release the backing store even if the renderer holds a reference.
			canvas.width = canvas.height = 0;
		},
	};
}
