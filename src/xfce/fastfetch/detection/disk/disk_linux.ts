// fastfetch 2.71.0 src/detection/disk/disk_linux.c, vibeOS vkfs patch.
// Physical disks, udev metadata and btrfs are not available in the guest.
import type { Guest } from '../../guest';
export async function ffDetectDisk(guest: Guest) {
	const mounts = await guest.readText('/proc/mounts');
	const result = [];
	for (const line of (mounts ?? '').split('\n')) {
		const [mountFrom, mountpoint, filesystem] = line.split(/\s+/).map(s => s.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))));
		if (filesystem !== 'vkfs') continue;
		const stat = await guest.statvfs(mountpoint);
		if (!stat) continue;
		result.push({bytes:{free:stat.bfree * stat.frsize,total:stat.blocks * stat.frsize},files:{total:stat.files || null,used:stat.files ? stat.files - stat.ffree : null},filesystem,mountpoint,mountFrom,name:'',volumeType:['Regular'],createTime:null});
	}
	return result;
}
