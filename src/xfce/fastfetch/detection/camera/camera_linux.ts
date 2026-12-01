// fastfetch 2.71.0 src/detection/camera/camera.h and camera_linux.c. The build
// found <linux/videodev2.h> (FF_HAVE_LINUX_VIDEODEV2), so detection opens
// /dev/video0..9 and queries each with VIDIOC_QUERYCAP and VIDIOC_G_FMT. The
// Guest has no plain open () with its errno (ENOENT ends the scan, ENXIO skips
// a node) and no ioctl, so detection stops with a PENDING error at the first
// open instead of guessing what the kernel answers.
import type { FF } from '../../common/ff';
import { ffOpenDeviceErrno } from '../../common/impl/io_unix';
import type { FFstrbuf } from '../../common/FFstrbuf';

export interface FFCameraResult { name: FFstrbuf; vendor: FFstrbuf; id: FFstrbuf; colorspace: FFstrbuf; width: number; height: number }

export async function ffDetectCamera(ff: FF, _result: FFCameraResult[]): Promise<string | null> {
	for (let i = 0; i <= 9; ++i) {
		const errno = await ffOpenDeviceErrno(ff, '/dev/video' + String.fromCharCode(i + 0x30));
		if (errno === 'ENOENT') break;
		if (errno === 'ENXIO') continue;
		return 'Failed to open /dev/videoN';
	}
	return null;
}
