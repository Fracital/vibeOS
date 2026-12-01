// fastfetch 2.71.0 src/detection/opengl/opengl.h and opengl_linux.c. The wasm
// build has ENABLE_EGL=OFF and ENABLE_GLX=OFF and is no Android build, so
// neither FF_HAVE_EGL nor FF_HAVE_GLX is defined and FF_HAVE_GL is 0.
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFOpenGLOptions } from '../../modules/opengl/option';

export interface FFOpenGLResult { version: FFstrbuf; renderer: FFstrbuf; vendor: FFstrbuf; slv: FFstrbuf; library: FFstrbuf }

export const FF_OPENGL_BUFFER_WIDTH = 1;
export const FF_OPENGL_BUFFER_HEIGHT = 1;

export async function ffDetectOpenGL(_ff: FF, _options: FFOpenGLOptions, _result: FFOpenGLResult): Promise<string | null> {
	return 'Fastfetch was built without gl support.';
}
