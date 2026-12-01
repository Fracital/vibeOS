// fastfetch 2.71.0 src/modules/opengl/option.h and ffInitOpenGLOptions /
// ffDestroyOpenGLOptions (opengl.c), which GPU's detectByOpenGL also calls
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffModuleIcon } from '../defineModule';

export enum FFOpenGLLibrary { AUTO = 0, EGL = 1, GLX = 2 }
export interface FFOpenGLOptions { moduleArgs: FFModuleArgs; library: FFOpenGLLibrary }

export function ffInitOpenGLOptions(_ff: FF): FFOpenGLOptions {
	return { moduleArgs: ffOptionInitModuleArg(ffModuleIcon('OpenGL')), library: FFOpenGLLibrary.AUTO };
}
export function ffDestroyOpenGLOptions(_options: FFOpenGLOptions): void {}
