// Focus only the headed Firefox process started by the smoke on its own Xvfb.
import {execFileSync} from 'node:child_process';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const command = (name,args) => execFileSync(name,args,{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:2000}).trim();
const properties = id => command('xprop',['-id',id,'WM_CLASS','_NET_WM_PID','_NET_WM_WINDOW_TYPE']);
const isNavigator = props => /^WM_CLASS\(STRING\) = "Navigator", "firefox(?:-esr)?"$/mi.test(props) && /^_NET_WM_WINDOW_TYPE\(ATOM\) = _NET_WM_WINDOW_TYPE_NORMAL$/m.test(props);

export async function focusFirefoxWindow(pid) {
	if(!process.env.DISPLAY)throw Error('headed Firefox requires an isolated display');
	let windowId;
	for(let i = 0; i < 50 && !windowId; i++){
		try {
			const ids = command('xdotool',['search','--onlyvisible','--pid',String(pid)]).split('\n').filter(Boolean);
			const matches = ids.filter(id=>{
				try {
					const props = properties(id);
					return isNavigator(props) && Number(props.match(/^_NET_WM_PID\(CARDINAL\) = (\d+)$/m)?.[1])===pid;
				}catch{return false;}
			});
			if(matches.length===1)windowId=matches[0];
		}catch{}
		if(!windowId)await pause(200);
	}
	if(!windowId)throw Error('unique Firefox Navigator window not found on isolated display');
	execFileSync('xdotool',['windowfocus','--sync',windowId],{timeout:3000});
}

// BiDi can emulate a viewport wider/taller than the physical browser window.
// Its devicePixelRatio is also emulated, so derive the physical scale from the
// real X window rather than multiplying coordinates by devicePixelRatio.
export function firefoxContentPoint(doc,win,screen) {
	const scale=win.width/doc.outerWidth;
	const left=Math.max(0,win.x,win.x+(doc.x-doc.screenX)*scale);
	const top=Math.max(0,win.y,win.y+(doc.y-doc.screenY)*scale);
	const right=Math.min(screen.width,win.x+win.width,left+doc.width*scale);
	const bottom=Math.min(screen.height,win.y+win.height,top+doc.height*scale);
	if(!Number.isFinite(scale)||scale<=0||!(right>left&&bottom>top))throw Error('Firefox content is not visible on isolated display');
	return {x:Math.round(Math.max(left,(right-Math.min(30*scale,(right-left)/2)))),y:Math.round((top+bottom)/2)};
}

export async function focusFirefoxContent(evaluate) {
	const id=command('xdotool',['getwindowfocus']);
	if(!isNavigator(properties(id)))throw Error('focused X window is not Firefox Navigator');
	const geo=Object.fromEntries(command('xdotool',['getwindowgeometry','--shell',id]).split('\n').map(line=>line.split('=')));
	const [width,height]=command('xdotool',['getdisplaygeometry']).split(/\s+/).map(Number);
	const doc=await evaluate('({x:window.mozInnerScreenX,y:window.mozInnerScreenY,screenX:window.screenX,screenY:window.screenY,width:innerWidth,height:innerHeight,outerWidth:outerWidth})');
	const {x,y}=firefoxContentPoint(doc,{x:Number(geo.X),y:Number(geo.Y),width:Number(geo.WIDTH),height:Number(geo.HEIGHT)},{width,height});
	execFileSync('xdotool',['mousemove',String(x),String(y),'click','1'],{timeout:3000});
	await pause(250);
	if(!await evaluate('document.hasFocus()'))throw Error('trusted X11 click did not focus Firefox content');
}
