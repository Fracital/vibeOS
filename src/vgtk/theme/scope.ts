// GTK style contexts follow the owning toplevel, including detached popup
// windows. Scope roots never carry two process theme classes.
export const defaultThemeScope='vgtk-theme';
export function applyThemeScope(root:HTMLElement,scope:string):void {
	if(!/^[a-zA-Z_][\w-]*$/.test(scope))throw Error('Invalid GTK theme scope');
	const prior=root.dataset.vgtkThemeScope;
	if(prior&&prior!==scope)root.classList.remove(prior);
	if(scope!==defaultThemeScope)root.classList.remove(defaultThemeScope);
	root.dataset.vgtkThemeScope=scope;root.classList.add(scope);
}
export function themeScopeOf(node:Element|null|undefined):string|undefined {
	for(let current=node;current;current=current.parentElement){
		const scope=(current as HTMLElement).dataset?.vgtkThemeScope;
		if(scope)return scope;
		if(current.classList.contains(defaultThemeScope))return defaultThemeScope;
	}
}
