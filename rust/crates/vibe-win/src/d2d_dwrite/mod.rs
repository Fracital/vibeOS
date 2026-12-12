//! Modern Graphics & Text DLLs for vibeOS: `usp10.dll` (Uniscribe),
//! `dwrite.dll` (DirectWrite), `d2d1.dll` (Direct2D), `dxgi.dll`, and
//! `opengl32.dll` (`WGL`).
//!
//! Submodules:
//! - [`usp10`]: Uniscribe Complex Script Engine (`script_itemize`,
//!   `script_shape`, `script_place`, `script_break`, `script_cp_to_x`,
//!   `script_x_to_cp`).
//! - [`dwrite`]: DirectWrite (`DWriteFactory`, `DWriteTextFormat`,
//!   `DWriteTextLayout`, ClearType subpixel RGB coverage mask generator).
//! - [`d2d1`]: Direct2D (`D2D1RenderTarget`, `D2D1Brush`, `D2D1PathGeometry`,
//!   3x2 transform stack, clip stack, opacity layer stack, ClearType text).
//! - [`dxgi_gl`]: `dxgi.dll` (`DxgiFactory`, `DxgiAdapter`, `DxgiOutput`,
//!   `DxgiSwapChain`) and `opengl32.dll` (`OpenGl32Context`, WGL + GL 1.1 to
//!   4.6 state machine, matrix stacks, command recorder).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod d2d1;
pub mod dwrite;
pub mod dxgi_gl;
pub mod usp10;

pub use d2d1::{
    D2D1Bitmap, D2D1Brush, D2D1ColorF, D2D1Ellipse, D2D1Error, D2D1Figure, D2D1FillMode,
    D2D1GradientStop, D2D1LayerParameters, D2D1Matrix3x2F, D2D1PathGeometry, D2D1PathSegment,
    D2D1Point2F, D2D1RectF, D2D1RenderTarget, D2D1RoundedRect,
};
pub use dwrite::{
    DWriteClearTypeMask, DWriteFactory, DWriteFontStyle, DWriteFontWeight, DWriteHitTestMetrics,
    DWriteInlineStyle, DWriteLaidOutGlyph, DWriteLayoutLine, DWriteLineMetrics,
    DWriteParagraphAlignment, DWritePointHitTest, DWriteTextAlignment, DWriteTextFormat,
    DWriteTextLayout, DWriteTextMetrics, DWriteTextRange, DWriteTrimming,
    DWriteTrimmingGranularity, DWriteWordWrapping, rasterize_cleartype_glyph,
};
pub use dxgi_gl::{
    DxgiAdapter, DxgiAdapterDesc, DxgiBuffer, DxgiError, DxgiFactory, DxgiFormat, DxgiLuid,
    DxgiModeDesc, DxgiOutput, DxgiOutputDesc, DxgiSwapChain, DxgiSwapChainDesc, DxgiSwapEffect,
    GL_BACK, GL_COLOR_BUFFER_BIT, GL_DEPTH_BUFFER_BIT, GL_LEQUAL, GL_LESS, GL_MAT4_IDENTITY,
    GL_ONE_MINUS_SRC_ALPHA, GL_RENDERER, GL_SHADING_LANGUAGE_VERSION, GL_SRC_ALPHA,
    GL_STENCIL_BUFFER_BIT, GL_VENDOR, GL_VERSION, GlCapability, GlCommand, GlError,
    GlImmediateVertex, GlMat4, GlMatrixMode, GlPrimitiveMode, HdcHandle, OpenGl32Context,
    PFD_DOUBLEBUFFER, PFD_DRAW_TO_WINDOW, PFD_SUPPORT_OPENGL, PFD_TYPE_RGBA, PixelFormatDescriptor,
    VIBEOS_VIRTUAL_GPU_VRAM_BYTES, WglContextHandle, gl_mat4_mul,
};
pub use usp10::{
    AbcWidth, CaretHitTest, GLYPH_LIGATURE_FF, GLYPH_LIGATURE_FFI, GLYPH_LIGATURE_FFL,
    GLYPH_LIGATURE_FI, GLYPH_LIGATURE_FL, GlyphOffset, PlaceResult, ScriptAnalysis, ScriptId,
    ScriptItem, ScriptLogAttr, ScriptState, ScriptVisAttr, ShapeResult, char_to_glyph,
    classify_script, glyph_base_advance, is_combining_mark, kerning_pair_adjust, script_break,
    script_cp_to_x, script_itemize, script_place, script_shape, script_x_to_cp,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn end_to_end_uniscribe_dwrite_d2d1_dxgi_present_pipeline() {
        // 1. Uniscribe itemizes and shapes multi-script text with ligatures.
        let sample = "vibeOS final \u{0633}\u{0644}\u{0627}\u{0645} 2026 \u{65E5}\u{672C}";
        let items = script_itemize(sample, false);
        assert!(items.iter().any(|i| i.analysis.script == ScriptId::Latin));
        assert!(items.iter().any(|i| i.analysis.script == ScriptId::Arabic && i.analysis.rtl));
        assert!(items.iter().any(|i| i.analysis.script == ScriptId::Cjk));

        let chars: Vec<char> = sample.chars().collect();
        let latin_item = items.iter().find(|i| i.analysis.script == ScriptId::Latin).unwrap();
        let shaped = script_shape(
            &chars[latin_item.char_pos..latin_item.char_pos + latin_item.char_len],
            &latin_item.analysis,
            true,
        );
        let placed = script_place(&shaped.glyphs, &shaped.vis_attrs, &latin_item.analysis, 16);
        assert!(placed.abc.total_advance() > 0);

        // 2. DirectWrite lays out wrapped styled text.
        let dw_factory = DWriteFactory::new();
        let mut fmt = dw_factory.create_text_format(
            "Segoe UI",
            DWriteFontWeight::SEMI_BOLD,
            DWriteFontStyle::Normal,
            16.0,
            "en-US",
        );
        fmt.set_text_alignment(DWriteTextAlignment::Center)
            .set_paragraph_alignment(DWriteParagraphAlignment::Center);

        let mut layout = dw_factory.create_text_layout(sample, fmt, 180.0, 96.0);
        layout.set_underline(true, DWriteTextRange::new(0, 6));
        layout.set_color([255, 220, 80, 255], DWriteTextRange::new(0, 6));
        let metrics = layout.get_metrics();
        assert!(metrics.line_count >= 1);

        // 3. Direct2D draws background gradient, clipped rounded card, layer, bitmap, and text.
        let mut rt = D2D1RenderTarget::new(200, 120);
        rt.begin_draw().unwrap();
        rt.clear(D2D1ColorF::BLACK);

        let bg_brush = D2D1Brush::radial_gradient(
            D2D1Point2F::new(100.0, 60.0),
            120.0,
            80.0,
            vec![
                D2D1GradientStop {
                    position: 0.0,
                    color: D2D1ColorF::CORNFLOWER_BLUE,
                },
                D2D1GradientStop {
                    position: 1.0,
                    color: D2D1ColorF::rgb(0.05, 0.08, 0.16),
                },
            ],
        );
        rt.fill_rectangle(D2D1RectF::new(0.0, 0.0, 200.0, 120.0), &bg_brush);

        let badge = D2D1Bitmap::new_solid(12, 12, D2D1ColorF::GREEN);
        rt.draw_bitmap(&badge, D2D1RectF::new(4.0, 4.0, 16.0, 16.0), 1.0, None);
        assert_eq!(rt.pixel_rgba8(8, 8), [0, 255, 0, 255]);

        rt.draw_text_layout(
            D2D1Point2F::new(10.0, 12.0),
            &mut layout,
            &D2D1Brush::solid(D2D1ColorF::WHITE),
        );
        rt.end_draw().unwrap();

        // 4. Blit D2D framebuffer into a DXGI FlipDiscard swap chain and present.
        let dxgi = DxgiFactory::new();
        assert_eq!(
            dxgi.enum_adapters()[0].desc().dedicated_video_memory,
            256 * 1024 * 1024
        );
        let mut sc = dxgi
            .create_swap_chain(DxgiSwapChainDesc {
                width: 200,
                height: 120,
                format: DxgiFormat::R8G8B8A8Unorm,
                buffer_count: 2,
                swap_effect: DxgiSwapEffect::FlipDiscard,
                windowed: true,
            })
            .unwrap();

        sc.current_back_buffer_mut()
            .pixels
            .copy_from_slice(rt.pixels());
        sc.present(1).unwrap();

        assert_eq!(sc.present_count(), 1);
        assert_eq!(sc.front_buffer().pixels, rt.pixels());
    }

    #[test]
    fn end_to_end_wgl_opengl_scene_and_resize() {
        let mut gl = OpenGl32Context::new();
        let hdc: HdcHandle = 0xCAFE;
        let pfd = PixelFormatDescriptor::default();
        let pf = gl.wgl_choose_pixel_format(&pfd);
        assert!(pf > 0);
        gl.wgl_set_pixel_format(hdc, pf, pfd).unwrap();

        let ctx = gl.wgl_create_context(hdc).unwrap();
        gl.wgl_make_current(Some(hdc), Some(ctx)).unwrap();

        gl.gl_viewport(0, 0, 640, 480);
        gl.gl_matrix_mode(GlMatrixMode::Projection);
        gl.gl_load_identity();
        gl.gl_ortho(-1.0, 1.0, -1.0, 1.0, -1.0, 1.0);
        gl.gl_matrix_mode(GlMatrixMode::ModelView);
        gl.gl_load_identity();
        gl.gl_rotate(90.0, 0.0, 0.0, 1.0);
        let mv = gl.current_matrix().unwrap();
        assert!(mv[0].abs() < 1e-5 && (mv[1] - 1.0).abs() < 1e-5);

        gl.gl_enable(GlCapability::Blend);
        gl.gl_blend_func(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        gl.gl_draw_elements(GlPrimitiveMode::Triangles, 6, 0x1405);
        gl.wgl_swap_buffers(hdc).unwrap();

        assert_eq!(gl.gl_get_error(), GlError::NoError);
        assert!(gl.recorded_commands().len() >= 5);

        gl.wgl_delete_context(ctx).unwrap();
        assert_eq!(gl.current_context(), None);
    }
}
