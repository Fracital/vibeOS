// WebDriver BiDi transport for the WM smokes. No page-synthesized input.
import {spawn, execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createConnection} from 'node:net';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const specialKeys = {Enter: '\uE007', Escape: '\uE00C', Tab: '\uE004', F2: '\uE032', F3: '\uE033', F4: '\uE034', F10: '\uE03A', Home: '\uE011', End: '\uE010', ArrowLeft: '\uE012', ArrowUp: '\uE013', ArrowRight: '\uE014', ArrowDown: '\uE015'};
const modifierKeys = [[1, '\uE00A'], [2, '\uE009'], [4, '\uE03D'], [8, '\uE008']];

export const startFirefox = async ({port, width, height, onError}) => {
	if(String(port) === '9357')throw Error('reserved CDP port');
	const occupied = await new Promise(resolve => {
		const socket = createConnection({port: Number(port), host: '127.0.0.1'});
		socket.once('connect', () => {socket.destroy(); resolve(true);});
		socket.once('error', () => resolve(false));
	});
	if(occupied)throw Error(`port ${port} already in use`);
	const profile = mkdtempSync('/tmp/vbwm-ff-');
	writeFileSync(join(profile, 'user.js'), 'user_pref("browser.shell.checkDefaultBrowser", false);\nuser_pref("browser.startup.homepage_override.mstone", "ignore");\n');
	const headed = process.env.VIBEOS_FIREFOX_HEADED === '1';
	if(headed && !process.env.DISPLAY)throw Error('headed Firefox requires an isolated display');
	const browser = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', [...(headed ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', String(port), 'about:blank'], {stdio:'ignore'});
	let socket;
	const stop = async () => {
		socket?.close();
		if(browser.exitCode == null && browser.signalCode == null){
			const exited = new Promise(resolve => browser.once('exit', resolve));
			browser.kill('SIGTERM');
			const timer = setTimeout(() => browser.kill('SIGKILL'), 5000);
			await exited;
			clearTimeout(timer);
		}
		rmSync(profile, {recursive:true, force:true});
	};
	try {
		for(let i = 0; i < 100 && !socket; i++){
			await pause(300);
			try {
				const s = new WebSocket(`ws://127.0.0.1:${port}/session`);
				await new Promise((resolve,reject) => {s.onopen = resolve; s.onerror = reject;});
				socket = s;
			} catch {}
		}
		if(!socket)throw Error('Firefox did not open its BiDi port');
		let serial = 0;
		const pending = new Map();
		const send = (method, params = {}) => new Promise((resolve,reject) => {
			const id = ++serial;
			const timer = setTimeout(() => {pending.delete(id); reject(Error(`BiDi timeout: ${method}`));}, 60000);
			pending.set(id, {resolve,reject,timer});
			socket.send(JSON.stringify({id,method,params}));
		});
		socket.onmessage = ({data}) => {
			const msg = JSON.parse(data);
			if(msg.type === 'event'){
				if(msg.method === 'log.entryAdded' && msg.params.type === 'javascript' && msg.params.level === 'error')onError?.(msg.params.text);
				return;
			}
			const p = pending.get(msg.id);
			if(!p)return;
			pending.delete(msg.id); clearTimeout(p.timer);
			if(msg.type === 'error')p.reject(Error(msg.message)); else p.resolve(msg.result);
		};
		await send('session.new', {capabilities:{}});
		await send('session.subscribe', {events:['log.entryAdded']});
		const {contexts} = await send('browsingContext.getTree');
		const context = contexts[0].context;
		if(headed){
			// Use only this process's window on the isolated Xvfb display.
			let windowId;
			for(let i = 0; i < 50 && !windowId; i++){
				try {windowId = execFileSync('xdotool',['search','--onlyvisible','--pid',String(browser.pid)],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\n')[0];} catch {}
				if(!windowId)await pause(200);
			}
			if(!windowId)throw Error('Firefox window not found on isolated display');
			execFileSync('xdotool',['windowfocus','--sync',windowId]);
		}
		await send('browsingContext.setViewport', {context, viewport:{width,height}, devicePixelRatio:1});
		const evaluate = async expression => {
			const r = await send('script.evaluate', {expression:`(async()=>JSON.stringify(await (${expression})))()`,target:{context},awaitPromise:true,resultOwnership:'none'});
			if(r.type === 'exception')throw Error(r.exceptionDetails.text);
			return r.result.type === 'undefined' ? undefined : JSON.parse(r.result.value);
		};
		const pointer = actions => send('input.performActions', {context,actions:[{type:'pointer',id:'wm-mouse',parameters:{pointerType:'mouse'},actions}]});
		const keys = actions => send('input.performActions', {context,actions:[{type:'key',id:'wm-keyboard',actions}]});
		return {stop, context, send, evaluate, pointer, keys,
			focusContent: async () => {
				if(!headed)return;
				const {x,y} = await evaluate('({x: Math.round(window.mozInnerScreenX+innerWidth-30), y: Math.round(window.mozInnerScreenY+innerHeight/2)})');
				execFileSync('xdotool',['mousemove','--sync',String(x),String(y),'click','1']);
				await pause(250);
			},
			move:(x,y)=>pointer([{type:'pointerMove',x:Math.round(x),y:Math.round(y),origin:'viewport',duration:0}]),
			press:()=>pointer([{type:'pointerDown',button:0}]),
			release:()=>pointer([{type:'pointerUp',button:0}]),
			easyDrag:async (from,to,button=0,mods=1)=>{
				const value=modifierKeys.find(([bit])=>bit===mods)?.[1];
				await keys([{type:'keyDown',value}]);
				try{
					await pointer([{type:'pointerMove',x:Math.round(from.x),y:Math.round(from.y),origin:'viewport',duration:0},{type:'pointerDown',button}]);
					for(let i=1;i<=10;i++)await pointer([{type:'pointerMove',x:Math.round(from.x+(to.x-from.x)*i/10),y:Math.round(from.y+(to.y-from.y)*i/10),origin:'viewport',duration:35}]);
					await pointer([{type:'pointerUp',button}]);
				}finally{await keys([{type:'keyUp',value}]);}
			},
			hold:async (key,down)=>{const value=modifierKeys.find(([bit])=>bit==={Alt:1,Control:2,Meta:4,Shift:8}[key])?.[1];await keys([{type:down?'keyDown':'keyUp',value}]);},
			cycleKey:async key=>{const value=specialKeys[key]??key;await keys([{type:'keyDown',value},{type:'keyUp',value}]);},
			key:async (key,mods=0)=>{
				const value = specialKeys[key] ?? key;
				const modifiers = modifierKeys.filter(([bit])=>mods&bit).map(([,k])=>k);
				await keys([...modifiers.map(value=>({type:'keyDown',value})),{type:'keyDown',value},{type:'keyUp',value},...modifiers.reverse().map(value=>({type:'keyUp',value}))]);
			},
		};
	} catch(error){await stop(); throw error;}
};
