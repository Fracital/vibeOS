// applet mains of touch, cp, mv, stat, du, md5sum, sha256sum and date
import type { AppletMain } from './applet_main.ts';
import { touch_main } from '../coreutils/touch.ts';
import { cp_main } from '../coreutils/cp.ts';
import { mv_main } from '../coreutils/mv.ts';
import { stat_main } from '../coreutils/stat.ts';
import { du_main } from '../coreutils/du.ts';
import { md5_sha1_sum_main } from '../coreutils/md5_sha1_sum.ts';
import { date_main } from '../coreutils/date.ts';

export const mains: Record<string, AppletMain> = {
	touch: touch_main,
	cp: cp_main,
	mv: mv_main,
	stat: stat_main,
	du: du_main,
	md5sum: md5_sha1_sum_main,
	sha256sum: md5_sha1_sum_main,
	date: date_main,
};
