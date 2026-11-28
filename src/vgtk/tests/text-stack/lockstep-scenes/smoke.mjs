// Minimal scene used to check the lockstep harness itself.
export default async function(c){
	await c.scene('mousepad-smoke',async()=>{
		await c.launch(['mousepad'],'mousepad');
		await c.clickSelector('[data-native-port=mousepad] .g-text',true);
		await c.type('Hello world');
		await c.shot('typed','mousepad');
		await c.clickText('[data-native-port=mousepad] .g-menubar *','File',true);
		await c.shot('file-menu');
		await c.tab.key('Escape');await c.settle();
		await c.closeWindow('mousepad');
		await c.clickText('button,.g-button','Discard',true);
	});
}
