// GTK/GdkGeometry uses client pixels, not decorated frame pixels.
// xfwm4 4.20 src/moveresize.c clientCheckSize floors to base + N * inc,
// then enforces the minimum. GTK also constrains its first configure.
export interface ClientGeometryHints {
	baseWidth: number;
	baseHeight: number;
	minWidth: number;
	minHeight: number;
	widthInc: number;
	heightInc: number;
}

export const copyGeometryHints = (hints: ClientGeometryHints): ClientGeometryHints => {
	const result = {...hints};
	for(const key of ['baseWidth','baseHeight','minWidth','minHeight','widthInc','heightInc'] as const){
		const value = result[key];
		if(!Number.isSafeInteger(value) || value < (key.endsWith('Inc') ? 1 : 0))
			throw Error('Invalid client geometry hint ' + key);
	}
	return result;
};

// Workarea fit takes precedence if even the client's minimum will not fit.
export const constrainClientAxis = (size: number, base: number, min: number, inc: number, limit: number): number => {
	const cap = Math.max(1, Math.floor(limit));
	const requested = Math.min(Math.trunc(size), cap);
	const aligned = base + Math.trunc((requested - base) / inc) * inc;
	return Math.min(cap, Math.max(1, min, aligned));
};

export const keyboardResizeIncrement = (inc: number): number =>
	inc * Math.max(1, Math.trunc(10 / inc));
