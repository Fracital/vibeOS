//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the hottest `gdi32.dll`
//! and `msimg32.dll` rendering engine paths profiled from `explorer.exe`.

#![forbid(unsafe_code)]

pub mod blitter;
pub mod dc_objects;

pub use blitter::{
    AC_SRC_ALPHA, AC_SRC_OVER, BLACKNESS, BlendFunction, CLR_INVALID, COMPLEXREGION, ColorRef,
    DSTINVERT, DibSurface, GRADIENT_FILL_RECT_H, GRADIENT_FILL_RECT_V, GRADIENT_FILL_TRIANGLE,
    GradientMesh, GradientRect, GradientTriangle, MERGECOPY, MERGEPAINT, NOTSRCCOPY, NOTSRCERASE,
    NULLREGION, PATCOPY, PATINVERT, PATPAINT, PixelFormat, Point, RGN_AND, RGN_COPY, RGN_DIFF,
    RGN_ERROR, RGN_OR, RGN_XOR, Rect, Region, SIMPLEREGION, SRCAND, SRCCOPY, SRCERASE, SRCINVERT,
    SRCPAINT, Size, StretchMode, SurfaceOrientation, TriVertex, WHITENESS, alpha_blend,
    alpha_blend_self, bit_blt, bit_blt_self, blend_pixel_porter_duff, colorref_to_rgba,
    eval_rop3_channel, get_b_value, get_g_value, get_r_value, gradient_fill, rgb,
    rgba_to_colorref, rop3_uses_source, stretch_blt, stretch_blt_self, transparent_blt,
    transparent_blt_self,
};
pub use dc_objects::{
    ANSI_FIXED_FONT, ANSI_VAR_FONT, BLACK_BRUSH, BLACK_PEN, BitmapInfoHeader, BrushStyle, DC_BRUSH,
    DC_PEN, DEFAULT_GUI_FONT, DEFAULT_PALETTE, DEFAULT_PAT_ROP, DEVICE_DEFAULT_FONT, DKGRAY_BRUSH,
    ETO_CLIPPED, ETO_OPAQUE, GRAY_BRUSH, GdiObject, GdiObjectTable, HOLLOW_BRUSH, Hbitmap, Hbrush,
    Hdc, Hfont, Hgdiobj, Hpalette, Hpen, Hrgn, LTGRAY_BRUSH, LogFontW, NULL_BRUSH, NULL_PEN,
    OEM_FIXED_FONT, OPAQUE, PS_DASH, PS_DOT, PS_NULL, PS_SOLID, PenObject, SYSTEM_FIXED_FONT,
    SYSTEM_FONT, TRANSPARENT, TextMetricW, WHITE_BRUSH, WHITE_PEN, is_stock_object, stock_handle,
};

/// Unified `gdi32.dll` + `msimg32.dll` hot-path rendering engine.
#[derive(Debug, Clone, Default)]
pub struct Gdi32HotEngine {
    pub objects: GdiObjectTable,
}

impl Gdi32HotEngine {
    pub fn new() -> Self {
        Self {
            objects: GdiObjectTable::new(),
        }
    }

    pub fn get_stock_object(&self, index: i32) -> Hgdiobj {
        self.objects.get_stock_object(index)
    }

    pub fn create_compatible_dc(&mut self, hdc: Hdc) -> Hdc {
        self.objects.create_compatible_dc(hdc)
    }

    pub fn delete_dc(&mut self, hdc: Hdc) -> bool {
        self.objects.delete_dc(hdc)
    }

    pub fn save_dc(&mut self, hdc: Hdc) -> i32 {
        self.objects.save_dc(hdc)
    }

    pub fn restore_dc(&mut self, hdc: Hdc, saved_dc: i32) -> bool {
        self.objects.restore_dc(hdc, saved_dc)
    }

    pub fn create_compatible_bitmap(&mut self, hdc: Hdc, width: i32, height: i32) -> Hbitmap {
        self.objects.create_compatible_bitmap(hdc, width, height)
    }

    pub fn create_dib_section(&mut self, hdc: Hdc, header: &BitmapInfoHeader) -> Option<Hbitmap> {
        self.objects.create_dib_section(hdc, header)
    }

    pub fn create_solid_brush(&mut self, color: ColorRef) -> Hbrush {
        self.objects.create_solid_brush(color)
    }

    pub fn create_pen(&mut self, style: u32, width: i32, color: ColorRef) -> Hpen {
        self.objects.create_pen(style, width, color)
    }

    pub fn create_font_indirect_w(&mut self, lf: &LogFontW) -> Hfont {
        self.objects.create_font_indirect_w(lf)
    }

    pub fn create_rect_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) -> Hrgn {
        self.objects.create_rect_rgn(left, top, right, bottom)
    }

    pub fn select_object(&mut self, hdc: Hdc, obj: Hgdiobj) -> Hgdiobj {
        self.objects.select_object(hdc, obj)
    }

    pub fn delete_object(&mut self, obj: Hgdiobj) -> bool {
        self.objects.delete_object(obj)
    }

    pub fn select_clip_rgn(&mut self, hdc: Hdc, hrgn: Hrgn) -> i32 {
        self.objects.select_clip_rgn(hdc, hrgn)
    }

    pub fn intersect_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> i32 {
        self.objects
            .intersect_clip_rect(hdc, left, top, right, bottom)
    }

    pub fn exclude_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> i32 {
        self.objects
            .exclude_clip_rect(hdc, left, top, right, bottom)
    }

    pub fn get_clip_box(&self, hdc: Hdc) -> (Rect, i32) {
        self.objects.get_clip_box(hdc)
    }

    pub fn set_bk_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        self.objects.set_bk_color(hdc, color)
    }

    pub fn set_bk_mode(&mut self, hdc: Hdc, mode: i32) -> i32 {
        self.objects.set_bk_mode(hdc, mode)
    }

    pub fn set_text_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        self.objects.set_text_color(hdc, color)
    }

    pub fn set_viewport_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        self.objects.set_viewport_org_ex(hdc, x, y)
    }

    pub fn set_window_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        self.objects.set_window_org_ex(hdc, x, y)
    }

    pub fn set_stretch_blt_mode(&mut self, hdc: Hdc, mode: StretchMode) -> StretchMode {
        self.objects.set_stretch_blt_mode(hdc, mode)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn bit_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        width: i32,
        height: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        rop: u32,
    ) -> bool {
        self.objects
            .bit_blt(dst_hdc, dst_x, dst_y, width, height, src_hdc, src_x, src_y, rop)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stretch_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        rop: u32,
    ) -> bool {
        self.objects.stretch_blt(
            dst_hdc, dst_x, dst_y, dst_w, dst_h, src_hdc, src_x, src_y, src_w, src_h, rop,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn alpha_blend(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        blend: BlendFunction,
    ) -> bool {
        self.objects.alpha_blend(
            dst_hdc, dst_x, dst_y, dst_w, dst_h, src_hdc, src_x, src_y, src_w, src_h, blend,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn transparent_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        cr_transparent: ColorRef,
    ) -> bool {
        self.objects.transparent_blt(
            dst_hdc,
            dst_x,
            dst_y,
            dst_w,
            dst_h,
            src_hdc,
            src_x,
            src_y,
            src_w,
            src_h,
            cr_transparent,
        )
    }

    pub fn gradient_fill(
        &mut self,
        hdc: Hdc,
        vertices: &[TriVertex],
        mesh: GradientMesh<'_>,
        mode: u32,
    ) -> bool {
        self.objects.gradient_fill(hdc, vertices, mesh, mode)
    }

    pub fn pat_blt(&mut self, hdc: Hdc, x: i32, y: i32, w: i32, h: i32, rop: u32) -> bool {
        self.objects.pat_blt(hdc, x, y, w, h, rop)
    }

    pub fn fill_rect(&mut self, hdc: Hdc, rect: Rect, hbrush: Hbrush) -> bool {
        self.objects.fill_rect(hdc, rect, hbrush)
    }

    pub fn frame_rect(&mut self, hdc: Hdc, rect: Rect, hbrush: Hbrush) -> bool {
        self.objects.frame_rect(hdc, rect, hbrush)
    }

    pub fn rectangle(&mut self, hdc: Hdc, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        self.objects.rectangle(hdc, left, top, right, bottom)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn round_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        ellipse_width: i32,
        ellipse_height: i32,
    ) -> bool {
        self.objects
            .round_rect(hdc, left, top, right, bottom, ellipse_width, ellipse_height)
    }

    pub fn move_to_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        self.objects.move_to_ex(hdc, x, y)
    }

    pub fn line_to(&mut self, hdc: Hdc, x: i32, y: i32) -> bool {
        self.objects.line_to(hdc, x, y)
    }

    pub fn polyline(&mut self, hdc: Hdc, points: &[Point]) -> bool {
        self.objects.polyline(hdc, points)
    }

    pub fn set_pixel(&mut self, hdc: Hdc, x: i32, y: i32, color: ColorRef) -> ColorRef {
        self.objects.set_pixel(hdc, x, y, color)
    }

    pub fn get_pixel(&self, hdc: Hdc, x: i32, y: i32) -> ColorRef {
        self.objects.get_pixel(hdc, x, y)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_di_bits_to_device(
        &mut self,
        hdc: Hdc,
        x_dest: i32,
        y_dest: i32,
        width: u32,
        height: u32,
        x_src: i32,
        y_src: i32,
        start_scan: u32,
        scan_lines: u32,
        bits: &[u8],
        bmi: &BitmapInfoHeader,
    ) -> i32 {
        self.objects.set_di_bits_to_device(
            hdc, x_dest, y_dest, width, height, x_src, y_src, start_scan, scan_lines, bits, bmi,
        )
    }

    pub fn ext_text_out_w(
        &mut self,
        hdc: Hdc,
        x: i32,
        y: i32,
        options: u32,
        clip_rect: Option<Rect>,
        text: &str,
    ) -> bool {
        self.objects
            .ext_text_out_w(hdc, x, y, options, clip_rect, text)
    }

    pub fn get_text_extent_point32_w(&self, hdc: Hdc, text: &str) -> Option<Size> {
        self.objects.get_text_extent_point32_w(hdc, text)
    }

    pub fn get_text_metrics_w(&self, hdc: Hdc) -> Option<TextMetricW> {
        self.objects.get_text_metrics_w(hdc)
    }

    pub fn surface(&self, hdc: Hdc) -> Option<&DibSurface> {
        self.objects.get_dc_surface(hdc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_15_standard_rop3_bitblt() {
        let p: u8 = 0b1010_1100; // 0xAC
        let s: u8 = 0b1100_0110; // 0xC6
        let d: u8 = 0b0101_0011; // 0x53

        let cases: [(u32, u8); 15] = [
            (SRCCOPY, s),
            (SRCPAINT, s | d),
            (SRCAND, s & d),
            (SRCINVERT, s ^ d),
            (SRCERASE, s & !d),
            (NOTSRCCOPY, !s),
            (NOTSRCERASE, !(s | d)),
            (MERGECOPY, p & s),
            (MERGEPAINT, !s | d),
            (PATCOPY, p),
            (PATPAINT, p | !s | d),
            (PATINVERT, p ^ d),
            (DSTINVERT, !d),
            (BLACKNESS, 0x00),
            (WHITENESS, 0xFF),
        ];

        let mut src = DibSurface::new(2, 2, PixelFormat::Rgba32);
        src.clear([s, s, s, 255]);

        for (rop, expected) in cases {
            let mut dst = DibSurface::new_with_layout(
                2,
                2,
                16, // padded stride + bottom-up orientation check
                PixelFormat::Bgra32,
                SurfaceOrientation::BottomUp,
            );
            dst.clear([d, d, d, 255]);
            dst.clear_dirty();

            let ok = bit_blt(
                &mut dst,
                0,
                0,
                2,
                2,
                Some(&src),
                0,
                0,
                rop,
                [p, p, p, 255],
                None,
            );
            assert!(ok, "BitBlt failed for ROP {rop:#010x}");
            let px = dst.get_pixel_rgba(1, 1).unwrap();
            assert_eq!(
                [px[0], px[1], px[2]],
                [expected, expected, expected],
                "ROP {rop:#010x} mismatch"
            );
            assert_eq!(dst.dirty_rect(), Some(Rect::new(0, 0, 2, 2)));
        }
    }

    #[test]
    fn test_overlapping_self_bitblt_both_directions() {
        // Horizontal + vertical overlapping shift right/down and left/up on the same surface.
        let mut surf = DibSurface::new(6, 6, PixelFormat::Rgba32);
        for y in 0..6 {
            for x in 0..6 {
                surf.set_pixel_rgba(x, y, [(x * 10 + y) as u8, (y * 20) as u8, 128, 255]);
            }
        }
        let original = surf.clone();

        // Shift 3x3 block from (0,0) to (1,1) (overlapping down-right).
        assert!(bit_blt_self(
            &mut surf,
            1,
            1,
            3,
            3,
            0,
            0,
            SRCCOPY,
            [0; 4],
            None
        ));
        for y in 0..3 {
            for x in 0..3 {
                assert_eq!(
                    surf.get_pixel_rgba(x + 1, y + 1),
                    original.get_pixel_rgba(x, y),
                    "overlap down-right mismatch at ({x},{y})"
                );
            }
        }

        // Now shift 3x3 block from (2,2) to (1,1) (overlapping up-left).
        let before_ul = surf.clone();
        assert!(bit_blt_self(
            &mut surf,
            1,
            1,
            3,
            3,
            2,
            2,
            SRCCOPY,
            [0; 4],
            None
        ));
        for y in 0..3 {
            for x in 0..3 {
                assert_eq!(
                    surf.get_pixel_rgba(x + 1, y + 1),
                    before_ul.get_pixel_rgba(x + 2, y + 2),
                    "overlap up-left mismatch at ({x},{y})"
                );
            }
        }
    }

    #[test]
    fn test_stretch_blt_nearest_and_halftone_bilinear() {
        let mut src = DibSurface::new(2, 1, PixelFormat::Rgba32);
        src.set_pixel_rgba(0, 0, [0, 0, 0, 255]);
        src.set_pixel_rgba(1, 0, [200, 100, 50, 255]);

        let mut dst_nearest = DibSurface::new(5, 1, PixelFormat::Rgba32);
        assert!(stretch_blt(
            &mut dst_nearest,
            0,
            0,
            5,
            1,
            Some(&src),
            0,
            0,
            2,
            1,
            SRCCOPY,
            StretchMode::ColorOnColor,
            [0; 4],
            None,
        ));
        assert_eq!(dst_nearest.get_pixel_rgba(0, 0), Some([0, 0, 0, 255]));
        assert_eq!(dst_nearest.get_pixel_rgba(4, 0), Some([200, 100, 50, 255]));

        let mut dst_half = DibSurface::new(5, 1, PixelFormat::Rgba32);
        assert!(stretch_blt(
            &mut dst_half,
            0,
            0,
            5,
            1,
            Some(&src),
            0,
            0,
            2,
            1,
            SRCCOPY,
            StretchMode::Halftone,
            [0; 4],
            None,
        ));
        // Midpoint x=2 in a 5px span should interpolate halfway between 0 and (200, 100, 50).
        let mid = dst_half.get_pixel_rgba(2, 0).unwrap();
        assert!((mid[0] as i32 - 100).abs() <= 1, "mid R={}", mid[0]);
        assert!((mid[1] as i32 - 50).abs() <= 1, "mid G={}", mid[1]);
        assert!((mid[2] as i32 - 25).abs() <= 1, "mid B={}", mid[2]);
    }

    #[test]
    fn test_alpha_blend_exact_premultiplied_porter_duff() {
        // Premultiplied source: color=(100, 50, 25), alpha=128; sca=200; dst=(60, 120, 240, 255).
        // Exact formula: sa = (128 * 200) / 255 = 100; out = (src * 200 + dst * 155) / 255.
        let mut src = DibSurface::new(2, 2, PixelFormat::Rgba32);
        src.clear([100, 50, 25, 128]);
        let mut dst = DibSurface::new(2, 2, PixelFormat::Rgba32);
        dst.clear([60, 120, 240, 255]);

        let blend = BlendFunction::src_over(200, true);
        assert!(alpha_blend(&mut dst, 0, 0, 2, 2, &src, 0, 0, 2, 2, blend, None));

        let sa = (128u32 * 200) / 255;
        let expected = [
            ((100 * 200 + 60 * (255 - sa)) / 255) as u8,
            ((50 * 200 + 120 * (255 - sa)) / 255) as u8,
            ((25 * 200 + 240 * (255 - sa)) / 255) as u8,
            ((128 * 200 + 255 * (255 - sa)) / 255).min(255) as u8,
        ];
        assert_eq!(dst.get_pixel_rgba(1, 1), Some(expected));

        // Constant-alpha only mode (AC_SRC_ALPHA cleared).
        let mut dst2 = DibSurface::new(1, 1, PixelFormat::Rgba32);
        dst2.clear([10, 20, 30, 255]);
        let blend_const = BlendFunction::src_over(128, false);
        assert!(alpha_blend(
            &mut dst2,
            0,
            0,
            1,
            1,
            &src,
            0,
            0,
            1,
            1,
            blend_const,
            None
        ));
        assert_eq!(
            dst2.get_pixel_rgba(0, 0),
            Some([
                ((100 * 128 + 10 * 127) / 255) as u8,
                ((50 * 128 + 20 * 127) / 255) as u8,
                ((25 * 128 + 30 * 127) / 255) as u8,
                255,
            ])
        );
    }

    #[test]
    fn test_transparent_blt_chroma_key_and_scaling() {
        let key = rgb(255, 0, 255); // magenta chroma key
        let mut src = DibSurface::new(2, 1, PixelFormat::Rgba32);
        src.set_pixel_rgba(0, 0, [255, 0, 255, 255]); // transparent
        src.set_pixel_rgba(1, 0, [10, 200, 30, 255]); // opaque

        let mut dst = DibSurface::new(4, 2, PixelFormat::Rgba32);
        dst.clear([40, 40, 40, 255]);

        assert!(transparent_blt(
            &mut dst, 0, 0, 4, 2, &src, 0, 0, 2, 1, key, None
        ));
        // Left half stays dst background; right half receives scaled opaque pixel.
        assert_eq!(dst.get_pixel_rgba(0, 0), Some([40, 40, 40, 255]));
        assert_eq!(dst.get_pixel_rgba(1, 1), Some([40, 40, 40, 255]));
        assert_eq!(dst.get_pixel_rgba(2, 0), Some([10, 200, 30, 255]));
        assert_eq!(dst.get_pixel_rgba(3, 1), Some([10, 200, 30, 255]));
    }

    #[test]
    fn test_gradient_fill_h_v_and_barycentric_triangle() {
        // Horizontal gradient: red -> blue across 5 pixels.
        let mut surf = DibSurface::new(5, 5, PixelFormat::Rgba32);
        let verts_h = [
            TriVertex::from_rgba8(0, 0, 255, 0, 0, 255),
            TriVertex::from_rgba8(5, 2, 0, 0, 255, 255),
        ];
        let rects = [GradientRect {
            upper_left: 0,
            lower_right: 1,
        }];
        assert!(gradient_fill(
            &mut surf,
            &verts_h,
            GradientMesh::Rects(&rects),
            GRADIENT_FILL_RECT_H,
            None,
        ));
        assert_eq!(surf.get_pixel_rgba(0, 0), Some([255, 0, 0, 255]));
        assert_eq!(surf.get_pixel_rgba(2, 0), Some([127, 0, 127, 255]));
        assert_eq!(surf.get_pixel_rgba(4, 0), Some([0, 0, 255, 255]));

        // Vertical gradient: black -> green across 3 rows.
        let verts_v = [
            TriVertex::from_rgba8(0, 2, 0, 0, 0, 255),
            TriVertex::from_rgba8(2, 5, 0, 200, 0, 255),
        ];
        assert!(gradient_fill(
            &mut surf,
            &verts_v,
            GradientMesh::Rects(&rects),
            GRADIENT_FILL_RECT_V,
            None,
        ));
        assert_eq!(surf.get_pixel_rgba(0, 2), Some([0, 0, 0, 255]));
        assert_eq!(surf.get_pixel_rgba(0, 3), Some([0, 100, 0, 255]));
        assert_eq!(surf.get_pixel_rgba(0, 4), Some([0, 200, 0, 255]));

        // Barycentric triangle: R, G, B at corners of a 10x10 right triangle.
        let mut tri_surf = DibSurface::new(12, 12, PixelFormat::Rgba32);
        let tri_verts = [
            TriVertex::from_rgba8(0, 0, 255, 0, 0, 255),
            TriVertex::from_rgba8(9, 0, 0, 255, 0, 255),
            TriVertex::from_rgba8(0, 9, 0, 0, 255, 255),
        ];
        let tris = [GradientTriangle {
            vertex1: 0,
            vertex2: 1,
            vertex3: 2,
        }];
        assert!(gradient_fill(
            &mut tri_surf,
            &tri_verts,
            GradientMesh::Triangles(&tris),
            GRADIENT_FILL_TRIANGLE,
            None,
        ));
        // Centroid (3, 3) has equal barycentric weights (1/3, 1/3, 1/3) -> ~(85, 85, 85).
        let center = tri_surf.get_pixel_rgba(3, 3).unwrap();
        assert!((center[0] as i32 - 85).abs() <= 1, "tri R={}", center[0]);
        assert!((center[1] as i32 - 85).abs() <= 1, "tri G={}", center[1]);
        assert!((center[2] as i32 - 85).abs() <= 1, "tri B={}", center[2]);
        // Outside triangle (8, 8) remains untouched.
        assert_eq!(tri_surf.get_pixel_rgba(8, 8), Some([0, 0, 0, 0]));
    }

    #[test]
    fn test_combine_rgn_exact_clipping() {
        let r1 = Region::create_rect_rgn(0, 0, 10, 10);
        let r2 = Region::create_rect_rgn(4, 4, 8, 8);

        let (diff, c_diff) = Region::combine_rgn(&r1, Some(&r2), RGN_DIFF);
        assert_eq!(c_diff, COMPLEXREGION);
        assert!(diff.pt_in_region(1, 1));
        assert!(!diff.pt_in_region(5, 5)); // punched hole
        assert!(diff.rect_in_region(Rect::new(0, 0, 5, 5)));
        assert!(!diff.rect_in_region(Rect::new(4, 4, 8, 8)));

        let (and_rgn, c_and) = Region::combine_rgn(&r1, Some(&r2), RGN_AND);
        assert_eq!(c_and, SIMPLEREGION);
        assert_eq!(and_rgn.get_rgn_box().0, Rect::new(4, 4, 8, 8));

        let (xor_rgn, c_xor) = Region::combine_rgn(&r1, Some(&r2), RGN_XOR);
        assert_eq!(c_xor, COMPLEXREGION);
        assert_eq!(xor_rgn, diff);

        let (mut or_rgn, c_or) = Region::combine_rgn(&diff, Some(&r2), RGN_OR);
        assert_eq!(c_or, SIMPLEREGION);
        assert_eq!(or_rgn.get_rgn_box().0, Rect::new(0, 0, 10, 10));

        assert_eq!(or_rgn.offset_rgn(5, 2), SIMPLEREGION);
        assert_eq!(or_rgn.get_rgn_box().0, Rect::new(5, 2, 15, 12));

        let (copied, c_copy) = Region::combine_rgn(&or_rgn, None, RGN_COPY);
        assert_eq!(c_copy, SIMPLEREGION);
        assert_eq!(copied, or_rgn);

        // Verify BitBlt respects the punched-hole complex clip region.
        let mut dst = DibSurface::new(10, 10, PixelFormat::Rgba32);
        dst.clear([10, 10, 10, 255]);
        assert!(bit_blt(
            &mut dst,
            0,
            0,
            10,
            10,
            None,
            0,
            0,
            WHITENESS,
            [0; 4],
            Some(&diff),
        ));
        assert_eq!(dst.get_pixel_rgba(1, 1), Some([255, 255, 255, 255]));
        assert_eq!(dst.get_pixel_rgba(5, 5), Some([10, 10, 10, 255]));
    }

    #[test]
    fn test_dc_save_restore_stock_safety_and_primitives() {
        let mut engine = Gdi32HotEngine::new();
        let hdc = engine.create_compatible_dc(0);
        let hbmp = engine.create_compatible_bitmap(hdc, 32, 24);
        assert_ne!(engine.select_object(hdc, hbmp), 0);

        // Stock object DeleteObject must return true and leave the stock object usable.
        let white_brush = engine.get_stock_object(WHITE_BRUSH);
        let gui_font = engine.get_stock_object(DEFAULT_GUI_FONT);
        assert!(is_stock_object(white_brush));
        assert!(engine.delete_object(white_brush));
        assert!(engine.delete_object(gui_font));
        assert_ne!(engine.select_object(hdc, white_brush), 0);
        assert_ne!(engine.select_object(hdc, gui_font), 0);

        // SaveDC / RestoreDC with origin, colors, brush, and clip region.
        let red_brush = engine.create_solid_brush(rgb(255, 0, 0));
        let blue_pen = engine.create_pen(PS_SOLID, 1, rgb(0, 0, 255));
        engine.select_object(hdc, red_brush);
        engine.select_object(hdc, blue_pen);
        engine.set_bk_color(hdc, rgb(20, 30, 40));
        engine.set_bk_mode(hdc, TRANSPARENT);
        engine.set_text_color(hdc, rgb(250, 240, 230));
        engine.set_viewport_org_ex(hdc, 2, 2);

        let level1 = engine.save_dc(hdc);
        assert_eq!(level1, 1);
        engine.set_viewport_org_ex(hdc, 10, 10);
        engine.set_bk_mode(hdc, OPAQUE);
        assert_eq!(engine.intersect_clip_rect(hdc, 0, 0, 5, 5), SIMPLEREGION);
        let _level2 = engine.save_dc(hdc);
        assert_eq!(engine.exclude_clip_rect(hdc, 1, 1, 3, 3), COMPLEXREGION);

        // Restore back to level 1 (discards level 2 too).
        assert!(engine.restore_dc(hdc, level1));
        assert_eq!(engine.get_clip_box(hdc).1, SIMPLEREGION);
        assert_eq!(engine.set_viewport_org_ex(hdc, 0, 0), Some(Point::new(2, 2)));
        assert_eq!(engine.set_bk_mode(hdc, OPAQUE), TRANSPARENT);

        // Drawing primitives: Rectangle, RoundRect, MoveToEx/LineTo, Polyline, SetPixel/GetPixel.
        assert!(engine.rectangle(hdc, 1, 1, 10, 10));
        assert_eq!(engine.get_pixel(hdc, 1, 1), rgb(0, 0, 255)); // blue border
        assert_eq!(engine.get_pixel(hdc, 5, 5), rgb(255, 0, 0)); // red fill

        assert!(engine.round_rect(hdc, 12, 1, 24, 12, 6, 6));
        assert_eq!(engine.get_pixel(hdc, 18, 6), rgb(255, 0, 0));

        assert_eq!(engine.move_to_ex(hdc, 0, 20), Some(Point::new(0, 0)));
        assert!(engine.line_to(hdc, 5, 20));
        assert_eq!(engine.get_pixel(hdc, 0, 20), rgb(0, 0, 255));
        assert_eq!(engine.get_pixel(hdc, 4, 20), rgb(0, 0, 255));

        assert!(engine.polyline(hdc, &[Point::new(0, 22), Point::new(4, 22), Point::new(4, 23)]));
        assert_eq!(engine.set_pixel(hdc, 30, 22, rgb(12, 34, 56)), rgb(12, 34, 56));
        assert_eq!(engine.get_pixel(hdc, 30, 22), rgb(12, 34, 56));

        // Text metrics, extent, and ExtTextOutW with ETO_OPAQUE | ETO_CLIPPED.
        let tm = engine.get_text_metrics_w(hdc).unwrap();
        assert!(tm.height >= 8);
        let ext = engine.get_text_extent_point32_w(hdc, "HI").unwrap();
        assert_eq!(ext.cx, 2 * tm.ave_char_width);
        assert!(engine.ext_text_out_w(
            hdc,
            0,
            12,
            ETO_OPAQUE | ETO_CLIPPED,
            Some(Rect::new(0, 12, 16, 20)),
            "HI",
        ));

        // SetDIBitsToDevice (top-down 32bpp BGRA).
        let dib_bits = [0x11u8, 0x22, 0x33, 0xFF, 0x44, 0x55, 0x66, 0xFF];
        let bmi = BitmapInfoHeader::top_down(2, 1, 32);
        let copied = engine.set_di_bits_to_device(hdc, 28, 0, 2, 1, 0, 0, 0, 1, &dib_bits, &bmi);
        assert_eq!(copied, 1);
        assert_eq!(engine.get_pixel(hdc, 28, 0), rgb(0x33, 0x22, 0x11));
        assert_eq!(engine.get_pixel(hdc, 29, 0), rgb(0x66, 0x55, 0x44));

        assert!(engine.delete_object(red_brush));
        assert!(engine.delete_object(blue_pen));
        assert!(engine.delete_object(hbmp));
        assert!(engine.delete_dc(hdc));
    }
}
