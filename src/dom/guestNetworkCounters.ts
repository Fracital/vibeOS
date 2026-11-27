// Guest Wisp relay DATA payload counters. These are not physical NIC
// counters, IP packets, TLS plaintext bytes, or delivered TCP bytes.
// Install only on the guest transport constructors, never global WebSocket.
export interface GuestNetworkSnapshot {
	rxBytes: number;
	rxPackets: number;
	txBytes: number;
	txPackets: number;
	operstate: 'up' | 'down';
}

type SocketConstructor = typeof WebSocket;
type SocketData = string | ArrayBufferLike | Blob | ArrayBufferView;

export function createGuestWispCounters(Base: SocketConstructor) {
	const open = new Set<WebSocket>();
	let rxBytes = 0, rxPackets = 0, txBytes = 0, txPackets = 0;
	let valid = true;
	// Wisp v1/v2: type (u8), stream ID (u32 LE), payload. Only DATA
	// frames for a nonzero stream contribute; ignore protocol control.
	const record = (data: ArrayBufferView | ArrayBufferLike, tx: boolean) => {
		try {
			const view = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
			if(view.length < 5 || view[0] !== 2 || !(view[1] || view[2] || view[3] || view[4])) return;
			const bytes = view.length - 5;
			if(tx) { txBytes += bytes; txPackets++; }
			else { rxBytes += bytes; rxPackets++; }
			valid &&= [rxBytes,rxPackets,txBytes,txPackets].every(Number.isSafeInteger);
		} catch { valid = false; }
	};
	const observe = (data: SocketData, tx: boolean) => {
		if(typeof data === 'string') return;
		if(data instanceof Blob) {
			// Most clients set binaryType=arraybuffer. Preserve Blob behavior
			// if they do not; count its actual contents once decoding completes.
			void data.arrayBuffer().then(bytes=>record(bytes,tx),()=>{valid=false;});
		} else record(data,tx);
	};
	class GuestWispSocket extends Base {
		constructor(url: string | URL, protocols?: string | string[]) {
			super(url,protocols);
			this.addEventListener('open',()=>open.add(this));
			this.addEventListener('close',()=>open.delete(this));
			this.addEventListener('message',e=>observe(e.data,false));
		}
		override send(data: SocketData) {
			const wasOpen = this.readyState === Base.OPEN;
			super.send(data);
			// Count payload accepted by the browser for an open relay socket,
			// not a claim that the peer received it.
			if(wasOpen)observe(data,true);
		}
	}
	return {Socket:GuestWispSocket,snapshot:():GuestNetworkSnapshot|null=>valid?{
		rxBytes,rxPackets,txBytes,txPackets,
		operstate:[...open].some(s=>s.readyState===Base.OPEN)?'up':'down',
	}:null};
}

const wanted = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('kernel-counters') === '1';
let collector: ReturnType<typeof createGuestWispCounters> | undefined;


export function installGuestWispFactory(module: {setGuestWebSocketFactory?: (factory: SocketConstructor)=>void}) {
	if(!wanted())return;
	if(typeof module.setGuestWebSocketFactory!=='function')throw Error('Guest Wisp counter transport not staged');
	collector??=createGuestWispCounters(WebSocket);
	module.setGuestWebSocketFactory(collector.Socket);
}
export const guestNetworkSnapshot = () => wanted()?(collector?.snapshot()??null):null;
