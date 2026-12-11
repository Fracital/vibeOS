// vh_tex_gl.c: GL implementation of the texture seam (vh_tex.h), the texture code text.c,
// image.c, video.c and engine.c ran inline in KrunkNative. Built with VIBE_HTML_GL only.
// Every call preserves the caller's texture binding and unpack state, as the inline
// code did, because the host renders its own GL around the page.
#ifdef VIBE_HTML_GL
#include "vh_gl.h"
#include "vh_tex.h"

#include <stdlib.h>

static int mip_levels(int w, int h)
{
    int size = w > h ? w : h, levels = 1;
    while (size > 1) {
        size >>= 1;
        levels++;
    }
    return levels;
}

unsigned vh_tex_gl_create(const int w, const int h, const VhTexFormat fmt, const void *px, const int flags)
{
    GLint prev_tex = 0, prev_align = 4, prev_unpack = 0;
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &prev_tex);
    glGetIntegerv(GL_UNPACK_ALIGNMENT, &prev_align);
    glGetIntegerv(GL_PIXEL_UNPACK_BUFFER_BINDING, &prev_unpack);
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
    while (glGetError() != GL_NO_ERROR) {}
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, fmt == VH_TEX_R8 ? 1 : 4);
    const int smooth = (flags & VH_TEX_SMOOTH) != 0, nearest = (flags & VH_TEX_NEAREST) != 0;
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, nearest ? GL_NEAREST : smooth ? GL_LINEAR_MIPMAP_LINEAR : GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, nearest ? GL_NEAREST : GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, smooth ? mip_levels(w, h) - 1 : 0);
    void *zero = NULL;
    if (!px) zero = calloc((size_t) w * (size_t) h, (size_t) fmt);
    if (fmt == VH_TEX_R8) glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, w, h, 0, GL_RED, GL_UNSIGNED_BYTE, px ? px : zero);
    else glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, px ? px : zero);
    free(zero);
    if (smooth) glGenerateMipmap(GL_TEXTURE_2D);
    const GLenum err = glGetError();
    glPixelStorei(GL_UNPACK_ALIGNMENT, prev_align);
    glBindTexture(GL_TEXTURE_2D, (GLuint) prev_tex);
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, (GLuint) prev_unpack);
    if (err != GL_NO_ERROR) {
        glDeleteTextures(1, &tex);
        return 0;
    }
    return tex;
}

int vh_tex_gl_update(const unsigned tex, const int x, const int y, const int w, const int h, const VhTexFormat fmt,
                     const int smooth, const void *px)
{
    GLint prev_tex = 0, prev_align = 4, prev_unpack = 0, prev_active = GL_TEXTURE0;
    glGetIntegerv(GL_ACTIVE_TEXTURE, &prev_active);
    glActiveTexture(GL_TEXTURE0);
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &prev_tex);
    glGetIntegerv(GL_UNPACK_ALIGNMENT, &prev_align);
    glGetIntegerv(GL_PIXEL_UNPACK_BUFFER_BINDING, &prev_unpack);
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, fmt == VH_TEX_R8 ? 1 : 4);
    glTexSubImage2D(GL_TEXTURE_2D, 0, x, y, w, h, fmt == VH_TEX_R8 ? GL_RED : GL_RGBA, GL_UNSIGNED_BYTE, px);
    if (smooth) glGenerateMipmap(GL_TEXTURE_2D);
    glPixelStorei(GL_UNPACK_ALIGNMENT, prev_align);
    glBindTexture(GL_TEXTURE_2D, (GLuint) prev_tex);
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, (GLuint) prev_unpack);
    glActiveTexture((GLenum) prev_active);
    return 1;
}

void vh_tex_gl_destroy(unsigned tex)
{
    GLuint t = tex;
    glDeleteTextures(1, &t);
}

int vh_tex_gl_read(const unsigned tex, const VhTexFormat fmt, void *out)
{
#ifdef KN_GLES
    (void) tex; (void) fmt; (void) out;
    return 0;
#else
    GLint prev_tex = 0, prev_pack = 4;
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &prev_tex);
    glGetIntegerv(GL_PACK_ALIGNMENT, &prev_pack);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glGetTexImage(GL_TEXTURE_2D, 0, fmt == VH_TEX_R8 ? GL_RED : GL_RGBA, GL_UNSIGNED_BYTE, out);
    glPixelStorei(GL_PACK_ALIGNMENT, prev_pack);
    glBindTexture(GL_TEXTURE_2D, (GLuint) prev_tex);
    return 1;
#endif
}
#else
typedef int vh_tex_gl_not_compiled;
#endif
