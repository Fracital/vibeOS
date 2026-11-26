// Shared release cases for Chromium CDP and headed Firefox BiDi.
// Run through the two smoke-clipboard drivers, against a full dev server.
import assert from 'node:assert/strict';

export async function clipboardReleaseCases({tab, frame, focus, appWindow, systemWrite, pass, pause, directFileClick = false}) {
	const source = '/home/user/Documents/clipboard-release';
	const filename = 'clipboard-release-probe.png';
	const path = source + '/' + filename;
	const destination = '/home/user/Desktop/clipboard-release-target';
	const png = await tab.eval(`(async()=>{
		const c=document.createElement('canvas');c.width=c.height=2;
		const ctx=c.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,2,2);
		return Array.from(new Uint8Array(await (await new Promise(r=>c.toBlob(r,'image/png'))).arrayBuffer()));
	})()`);
	let fileFailure;
	try {
		await tab.eval(`${frame}.vibeosSession.fs('write',${JSON.stringify(path)},new Uint8Array(${JSON.stringify(png)}))`);
		await tab.eval(`${frame}.vibeosSession.spawn(['thunar',${JSON.stringify(source)}])`);
		await tab.until('document.querySelector(\'.vo-window[data-gtk-app="native-thunar"] .vo-window-title\')?.textContent.includes("clipboard-release")','Thunar source',60000);
		await pause(600);
		if (directFileClick) {
			// Exercise a normal single-file copy. Firefox's separate Ctrl+A
			// holder-focus regression is tracked by native-port-plan.
			await systemWrite('clipboardsentinel');
			await focus('native-thunar',0.37,0.21);
		} else {
			await focus('native-thunar',0.65,0.55);
			await tab.key('a',2);
			await systemWrite('clipboardsentinel');
		}
		await tab.key('c',2);
		await tab.until(`navigator.clipboard.readText().then(t=>t.trim()===${JSON.stringify(path)})`,'Thunar copied path',15000);
		pass('real Thunar file copy exports its guest path');
		await tab.until(`import('/src/dom/guestClipboard.ts').then(m=>m.guestClipboardGet()?.path===${JSON.stringify(path)})`,'remote GTK file available to HTML',15000);
		// The full variant launches native Thunar for its usual File Manager
		// app ID. Open the retained HTML manager through its desktop icon
		// callback instead; the actual Paste menu below gets trusted input.
		await tab.eval(`import('/src/dom/fsPromises.ts').then(async m=>{await m.mkdir(${JSON.stringify(destination)},{recursive:true});window.dispatchEvent(new Event('vibeos:files-changed'));})`);
		const iconSelector = '.vo-desktop-icon[data-path="' + destination + '"]';
		await tab.until(`!!document.querySelector(${JSON.stringify(iconSelector)})`,'HTML desktop folder icon',15000);
		await tab.eval(`document.querySelector(${JSON.stringify(iconSelector)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
		await tab.until('!!document.querySelector(".vo-window[data-app-id=file-manager] .vo-files-menubar-button")','HTML file manager',15000);
		const edit = await tab.eval(`(()=>{const b=[...document.querySelectorAll('.vo-window[data-app-id=file-manager] .vo-files-menubar-button')].find(b=>b.textContent==='Edit');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		await tab.click(edit.x,edit.y);
		const paste = await tab.eval(`(()=>{const b=[...document.querySelectorAll('.vo-files-menu-item')].find(b=>b.textContent.trim()==='Paste');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,disabled:b.disabled};})()`);
		assert.ok(paste && !paste.disabled,'HTML File Manager Paste enabled by real Thunar claim');
		await tab.click(paste.x,paste.y);
		await tab.until(`import('/src/dom/fsPromises.ts').then(m=>m.readFile(${JSON.stringify(destination+'/'+filename)})).then(bytes=>JSON.stringify(Array.from(bytes))===${JSON.stringify(JSON.stringify(png))}).catch(()=>false)`,'HTML file paste preserves PNG bytes',15000);
		pass('real Thunar file pasted through HTML File Manager menu with identical bytes');
		await tab.eval('document.querySelector(".vo-window[data-app-id=file-manager] .vo-window-close").click()');
		// Retain the file owner until we verify its path in a GTK text consumer.
		const thunarMin = await tab.eval(`(()=>{const r=document.querySelector('.vo-window[data-gtk-app="native-thunar"] .vo-window-minimize').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		await tab.click(thunarMin.x,thunarMin.y);
		await pause(400);
		await focus('native-mousepad');
		await tab.key('a',2);
		await tab.key('v',2);
		await pause(800);
		await tab.key('a',2);
		await systemWrite('clipboardsentinel');
		await tab.key('c',2);
		await tab.until(`navigator.clipboard.readText().then(t=>t.trim()===${JSON.stringify(path)})`,'Thunar path pasted into GTK',15000);
		pass('real Thunar file path pasted into Mousepad');
	} catch (error) {
		fileFailure = error;
		console.error('FILE CASE FAIL', error.stack || error);
	}
	// A deterministic image-only peer exercises exactly the same host
	// protocol as the native worker. Real Ctrl+C is delivered to the holder.
	await focus('native-mousepad');
	await tab.eval(`(()=>{
		const bytes=new Uint8Array(${JSON.stringify(png)});
		let peer;
		peer=window.vibeosClipboardHost.connect(msg=>{
			if(msg.type==='selection-request')peer.receive({type:'selection-reply',request:msg.request,data:
				msg.target==='image/png'?{type:'image/png',format:8,bytes}:
				msg.target==='TARGETS'?{type:'ATOM',format:32,bytes:new Uint8Array(),atoms:['TARGETS','image/png']}:null});
		});
		window.clipboardImagePeer=peer;
		window.claimClipboardImage=()=>peer.receive({type:'selection-claim',selection:'CLIPBOARD',owner:1,timestamp:Date.now()});
	})()`);
	try {
		await systemWrite('imagesentinel');
		await tab.eval(`(()=>{const claim=e=>{if(e.isTrusted&&e.ctrlKey&&e.key.toLowerCase()==='c'){document.removeEventListener('keydown',claim,true);setTimeout(()=>window.claimClipboardImage(),80);}};document.addEventListener('keydown',claim,true);return true;})()`);
		await tab.key('c',2);
		await tab.until(`navigator.clipboard.read().then(items=>items.some(i=>i.types.includes('image/png')))`,'image-only keyboard clipboard',15000);
		const pixel = await tab.eval(`(async()=>{
			const item=(await navigator.clipboard.read()).find(i=>i.types.includes('image/png'));
			const bitmap=await createImageBitmap(await item.getType('image/png'));
			const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;
			const ctx=c.getContext('2d');ctx.drawImage(bitmap,0,0);
			return Array.from(ctx.getImageData(0,0,1,1).data);
		})()`);
		assert.deepEqual(pixel,[255,0,0,255]);
		pass('image-only GTK protocol claim exports PNG on real Ctrl+C, verified pixel');
	} finally {
		await tab.eval('(window.clipboardImagePeer.close(),true)');
	}
	if (fileFailure) throw fileFailure;
}
