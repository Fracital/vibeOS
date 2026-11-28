// Global renderer selectors are independent of individual port opt-ins.
// Keep the default URL unchanged and allow only supported selector values.
export function forwardGlobalNativeSelectors(pageQuery:URLSearchParams,sessionQuery:URLSearchParams):void{
	if(pageQuery.get('guest-local-time')==='1')sessionQuery.set('guest-local-time','1');
	const counters=pageQuery.get('kernel-counters');
	if(counters==='0'||counters==='1')sessionQuery.set('kernel-counters',counters);
	// The TS text stack is the session default; native-all=0 turns every
	// JS port off and with it the TS text stack, unless vgtk-text says otherwise.
	const text=pageQuery.get('vgtk-text');
	if(text==='js'||text==='wasm')sessionQuery.set('vgtk-text',text);
	else if(pageQuery.get('native-all')==='0')sessionQuery.set('vgtk-text','wasm');
	if(pageQuery.get('native-button-paint')==='1')sessionQuery.set('native-button-paint','1');
}
