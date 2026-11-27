// Global renderer selectors are independent of individual port opt-ins.
// Keep the default URL unchanged and allow only supported selector values.
export function forwardGlobalNativeSelectors(pageQuery:URLSearchParams,sessionQuery:URLSearchParams):void{
	if(pageQuery.get('guest-local-time')==='1')sessionQuery.set('guest-local-time','1');
	if(pageQuery.get('kernel-counters')==='1')sessionQuery.set('kernel-counters','1');
	const text=pageQuery.get('vgtk-text');
	if(text==='js'||text==='wasm')sessionQuery.set('vgtk-text',text);
	if(pageQuery.get('native-button-paint')==='1')sessionQuery.set('native-button-paint','1');
}
