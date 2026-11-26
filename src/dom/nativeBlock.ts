// Shared session registry contract. Backing objects stay on the host page.
import { fsError } from './guestFs';

export interface BlockInfo {
	path: string; name: string; major: number; minor: number; size: number;
	sectorSize: number; readOnly: boolean; backingName: string;
	parent?: string; partition?: number; offset: number;
}
export interface BlockDevice {
	info: BlockInfo;
	read(offset: number, length: number): Promise<Uint8Array>;
	write(offset: number, bytes: Uint8Array): Promise<void>;
	flush(): Promise<void>;
	discard?(offset:number,length:number):Promise<void>;
}
interface BlockLease { device: BlockDevice; release(): void | Promise<void> }
export interface SessionBlockRegistry {
	list(): BlockInfo[];
	acquire(path: string, options: {exclusive?: boolean; readOnly?: boolean}): BlockLease;
	procPartitions(): string;
	procMounts(): string;
	sysBlock(): Record<string, string | null>;
	subscribe(listener: () => void): () => void;
}
let registry: SessionBlockRegistry | undefined;
const listeners = new Set<() => void>();
const bindings = new Map<number, {device: BlockDevice; opens: number; ended: boolean}>();
export function installSessionBlockRegistry(value: SessionBlockRegistry): void {
	if (registry === value) return;
	if (registry) throw Error('session block registry already installed');
	registry = value;
	value.subscribe(() => { for (const listener of listeners) listener(); });
	for (const listener of listeners) listener();
}
export function onBlockChange(listener: () => void): () => void {
	listeners.add(listener); return () => { listeners.delete(listener); };
}
export const blockInfo = (path: string): BlockInfo | undefined => registry?.list().find(d => d.path === path);
export const blockSnapshot = () => ({
	devices: registry?.list() ?? [],
	partitions: registry?.procPartitions() ?? 'major minor  #blocks  name\n\n',
	mounts: registry?.procMounts() ?? '',
	sys: registry?.sysBlock() ?? {'/sys/block': null},
});
export const blockPath = (path: string) => /^\/dev\/loop\d+(?:p\d+)?$/.test(path);
export const blockRdev = ({major,minor}: BlockInfo) => ((major & 0xfff) << 8 | (minor & 0xff) | ((minor & ~0xff) << 12)) >>> 0;
export function bindBlockLease(pid: number, device: BlockDevice): () => void {
	if (!Number.isSafeInteger(pid) || pid <= 0 || bindings.has(pid) || !blockInfo(device.info.path)) throw fsError('EINVAL','bind block lease',device.info.path);
	const binding = {device,opens:0,ended:false};
	bindings.set(pid,binding);
	return () => { binding.ended=true; if(!binding.opens)bindings.delete(pid); };
}
export function openBlock(path: string, flags: number, pid: number): BlockLease {
	const info=blockInfo(path);
	if(!info || !registry) throw fsError('ENOENT','open',path);
	const write=(flags&3)!==0;
	if (write && info.readOnly) throw fsError('EROFS','open',path);
	const binding=bindings.get(pid);
	if(binding && !binding.ended && binding.device.info.path===path) {
		if(write&&binding.device.info.readOnly)throw fsError('EROFS','open',path);
		binding.opens++;
		let closed=false;
		return {device:binding.device,release(){if(closed)return;closed=true;if(--binding.opens===0&&binding.ended)bindings.delete(pid);}};
	}
	return registry.acquire(path,{readOnly:!write});
}
export function blockIoctl(device: BlockDevice, req: number): Uint8Array {
	const out=new Uint8Array((req===0x80081272||req===0x80041272)?8:4), view=new DataView(out.buffer);
	if(req===0x80081272||req===0x80041272)view.setBigUint64(0,BigInt(device.info.size),true);
	else if(req===0x1268)view.setInt32(0,device.info.sectorSize,true);
	else if(req===0x125e)view.setInt32(0,device.info.readOnly?1:0,true);
	else throw fsError('ENOTTY','ioctl',device.info.path);
	return out;
}
export async function blockRangeIoctl(device:BlockDevice,req:number,flags:number,bytes:Uint8Array|null):Promise<Uint8Array> {
	if(req!==0x1277&&req!==0x127f)return blockIoctl(device,req);
	const path=device.info.path;
	if((flags&3)===0||device.info.readOnly)throw fsError('EBADF','ioctl',path);
	if(!bytes||bytes.length!==16)throw fsError('EINVAL','ioctl',path);
	const view=new DataView(bytes.buffer,bytes.byteOffset,16);
	const offset=view.getBigUint64(0,true),length=view.getBigUint64(8,true);
	const sector=BigInt(device.info.sectorSize);
	if(offset%sector||length%sector||offset+length>BigInt(device.info.size))throw fsError('EINVAL','ioctl',path);
	const start=Number(offset),n=Number(length);
	if(req===0x1277&&device.discard)await device.discard(start,n);
	else {
		// Image-backed logical discard returns zeros. A backing which
		// cannot punch holes must not claim physical storage reclamation.
		const zero=new Uint8Array(65536);
		for(let at=0;at<n;at+=zero.length)await device.write(start+at,zero.subarray(0,Math.min(zero.length,n-at)));
	}
	await device.flush();
	return new Uint8Array(0);
}
export type { BlockLease };
