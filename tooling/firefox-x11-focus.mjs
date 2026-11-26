// Focus only the headed Firefox process started by the smoke on its own Xvfb.
import {execFileSync} from 'node:child_process';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function focusFirefoxWindow(pid) {
	if(!process.env.DISPLAY)throw Error('headed Firefox requires an isolated display');
	let windowId;
	for(let i = 0; i < 50 && !windowId; i++){
		try {windowId = execFileSync('xdotool',['search','--onlyvisible','--pid',String(pid)],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\n')[0];} catch {}
		if(!windowId)await pause(200);
	}
	if(!windowId)throw Error('Firefox window not found on isolated display');
	execFileSync('xdotool',['windowfocus','--sync',windowId]);
}

export async function focusFirefoxContent(evaluate) {
	const {x,y} = await evaluate('({x: Math.round(window.mozInnerScreenX+innerWidth-30), y: Math.round(window.mozInnerScreenY+innerHeight/2)})');
	execFileSync('xdotool',['mousemove','--sync',String(x),String(y),'click','1']);
	await pause(250);
}
