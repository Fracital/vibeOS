// Add an optional constructor injection at the two guest transport
// boundaries. Default construction is unchanged; no global monkeypatch.
import {createHash} from 'node:crypto';
const sha = text=>createHash('sha256').update(text).digest('hex');
const checked = (source, expected, old, replacement) => {
	if(sha(source)!==expected)throw Error('Guest Wisp counter vendor hash changed; re-audit socket boundary');
	if(source.split(old).length!==2)throw Error('Guest Wisp counter constructor anchor changed');
	return source.replace(old,replacement);
};
const setter = 'let guestWebSocket;\nexport function setGuestWebSocketFactory(factory) { guestWebSocket = factory; }\n';
export function patchDuskCounters(nova,index,dusk) {
	return {
		'nova/nova_wasm.js': setter+checked(nova,'98302d2aa2d30e5c6162d98d19384e1fc921766e1c1029d00075a105e5627849','const ret = new WebSocket(getStringFromWasm0(arg0, arg1));','const ret = new (guestWebSocket ?? WebSocket)(getStringFromWasm0(arg0, arg1));'),
		'ssh/index.mjs': setter+checked(index,'c41576ff8cffbf08283ec15860984ba9408078da1ca9d99b062c3376c9e6f160','const s = globalThis.WebSocket;','const s = guestWebSocket ?? globalThis.WebSocket;'),
		'ssh/dusk.mjs': checked(dusk,'70c29d361361a71dfafda8fcfd60dc08bbf086499aa46bfff130b3c45c8e5cc1','from "./index.mjs"','from "./index.mjs"')+'\nexport {setGuestWebSocketFactory} from "./index.mjs";\n'
	};
}
