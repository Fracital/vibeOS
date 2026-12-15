#![forbid(unsafe_code)]

//! Classic Windows inbox media and productivity tools:
//! - `mspaint.exe` / `pbrush.exe` (`MsPaintEngine` + BMP 8/24/32bpp codec)
//! - `sndrec32.exe` / `soundrec.exe` (`SoundRecorderEngine` + RIFF WAVE PCM codec)
//! - `clipbrd.exe` (`ClipbrdEngine` + `.CLP` 0xC350 / 0xC352 codec)
//! - `charmap.exe` (`CharmapEngine` + Windows-1252 / Symbol / Wingdings / Unicode grid)
//! - `cardfile.exe` (`CardfileEngine` + `.CRD` MGC / RRG binary codec)

pub mod mspaint;
pub mod sndrec_tools;

pub use mspaint::{
    BmpBitDepth, BmpError, BrushShape, CLASSIC_PALETTE_28, MsPaintEngine, PaintSelection,
    PaintTool, Rgba, ShapeStyle, bresenham_points, decode_bmp, encode_bmp_rgba,
};
pub use sndrec_tools::{
    CF_BITMAP, CF_DIB, CF_HDROP, CF_OEMTEXT, CF_TEXT, CF_UNICODETEXT, CLP_MAGIC_WIN31,
    CLP_MAGIC_WINNT, Card, CardfileEngine, CharEntry, CharmapCharset, CharmapEngine,
    ClipFormatEntry, ClipbrdEngine, ClpFileVersion, CrdFormat, MediaToolError,
    SoundRecorderEngine, SoundRecorderLayout, SoundRecorderRect, SoundRecorderTransport,
    SoundRecorderWindow, WaveFormat,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mspaint_palette_pencil_brush_eraser_eyedropper_and_undo_redo() {
        let mut paint = MsPaintEngine::new(32, 32);
        assert_eq!(paint.palette.len(), 28);
        assert_eq!(paint.fg_color, Rgba::rgb(0, 0, 0));
        assert_eq!(paint.bg_color, Rgba::rgb(255, 255, 255));

        assert!(paint.set_fg_palette(16)); // Red
        assert_eq!(paint.fg_color, Rgba::rgb(255, 0, 0));
        paint.pencil_dot(5, 5, false);
        assert_eq!(paint.get_pixel(5, 5), Some(Rgba::rgb(255, 0, 0)));

        // Brush stroke in Blue
        assert!(paint.set_fg_palette(20));
        paint.brush_stroke(10, 10, 14, 10, 1, BrushShape::Circle, false);
        assert_eq!(paint.get_pixel(12, 10), Some(Rgba::rgb(0, 0, 255)));
        assert_eq!(paint.get_pixel(12, 11), Some(Rgba::rgb(0, 0, 255)));

        // Eyedropper picks up Red from (5, 5)
        let sampled = paint.eyedropper(5, 5, false);
        assert_eq!(sampled, Some(Rgba::rgb(255, 0, 0)));
        assert_eq!(paint.fg_color, Rgba::rgb(255, 0, 0));

        // Eraser restores background white at (12, 10)
        paint.eraser_stroke(12, 10, 12, 10, 3);
        assert_eq!(paint.get_pixel(12, 10), Some(Rgba::rgb(255, 255, 255)));

        // Multi-level undo and redo
        assert!(paint.can_undo());
        assert!(paint.undo()); // Undo eraser
        assert_eq!(paint.get_pixel(12, 10), Some(Rgba::rgb(0, 0, 255)));
        assert!(paint.undo()); // Undo brush
        assert_eq!(paint.get_pixel(12, 10), Some(Rgba::rgb(255, 255, 255)));
        assert!(paint.can_redo());
        assert!(paint.redo()); // Redo brush
        assert_eq!(paint.get_pixel(12, 10), Some(Rgba::rgb(0, 0, 255)));
    }

    #[test]
    fn test_mspaint_shapes_and_iterative_flood_fill() {
        let mut paint = MsPaintEngine::new(40, 40);
        paint.fg_color = Rgba::rgb(0, 0, 0);
        paint.bg_color = Rgba::rgb(255, 255, 255);

        // Draw closed box outline from (5,5) to (25,25)
        paint.draw_rect(5, 5, 25, 25, ShapeStyle::Outline, 1, false);
        assert_eq!(paint.get_pixel(5, 5), Some(Rgba::rgb(0, 0, 0)));
        assert_eq!(paint.get_pixel(15, 15), Some(Rgba::rgb(255, 255, 255)));

        // Flood fill interior with Lime (palette index 18)
        paint.set_fg_palette(18);
        let filled = paint.fill_bucket(15, 15, false);
        // Interior is 19x19 = 361 pixels
        assert_eq!(filled, 19 * 19);
        assert_eq!(paint.get_pixel(15, 15), Some(Rgba::rgb(0, 255, 0)));
        // Exterior must remain white
        assert_eq!(paint.get_pixel(2, 2), Some(Rgba::rgb(255, 255, 255)));
        // Filling with the same color is a no-op
        assert_eq!(paint.fill_bucket(15, 15, false), 0);

        // Midpoint ellipse + Bresenham line + rounded rect smoke checks
        paint.set_fg_palette(20); // Blue
        paint.draw_ellipse(26, 26, 38, 36, ShapeStyle::FillAndOutline, 1, false);
        assert_eq!(paint.get_pixel(32, 31), Some(paint.bg_color)); // filled with bg
        assert_eq!(paint.get_pixel(32, 26), Some(Rgba::rgb(0, 0, 255))); // outline

        paint.set_fg_palette(16); // Red
        paint.draw_line(0, 0, 4, 4, 1, false);
        for i in 0..=4 {
            assert_eq!(paint.get_pixel(i, i), Some(Rgba::rgb(255, 0, 0)));
        }

        paint.draw_rounded_rect(0, 28, 12, 38, 3, ShapeStyle::FillOnly, 1, false);
        assert_eq!(paint.get_pixel(6, 33), Some(Rgba::rgb(255, 0, 0)));
        // Corner pixel outside radius stays untouched
        assert_eq!(paint.get_pixel(0, 28), Some(Rgba::rgb(255, 255, 255)));
    }

    #[test]
    fn test_mspaint_rect_select_transforms_and_clipboard() {
        let mut paint = MsPaintEngine::new(8, 8);
        let red = Rgba::rgb(255, 0, 0);
        let blue = Rgba::rgb(0, 0, 255);
        paint.set_pixel(1, 1, red);
        paint.set_pixel(2, 1, blue);

        assert!(paint.select_rect(1, 1, 2, 2));
        // Source region on canvas is cleared to bg_color
        assert_eq!(paint.get_pixel(1, 1), Some(paint.bg_color));

        // Flip horizontal inside floating selection: [red, blue] -> [blue, red]
        paint.flip_horizontal();
        paint.copy_selection();
        paint.commit_selection();
        assert_eq!(paint.get_pixel(1, 1), Some(blue));
        assert_eq!(paint.get_pixel(2, 1), Some(red));

        // Paste clipboard at (4, 4), flip vertical, rotate 90 CW, invert colors
        assert!(paint.paste_clipboard(4, 4));
        paint.flip_vertical();
        paint.rotate_90_cw();
        paint.invert_colors();
        paint.commit_selection();

        // After flip_v (bottom row is [blue, red]), rotate_90_cw puts bottom-left (blue) at top-left (4,4)
        // Inverted blue (0,0,255) = yellow (255,255,0)
        assert_eq!(paint.get_pixel(4, 4), Some(Rgba::rgb(255, 255, 0)));

        // Cut removes selection
        assert!(paint.select_rect(4, 4, 2, 2));
        assert!(paint.cut_selection());
        assert!(paint.selection().is_none());
        assert_eq!(paint.get_pixel(4, 4), Some(paint.bg_color));
    }

    #[test]
    fn test_mspaint_bmp_roundtrip_24_32_and_8bpp() {
        // Non-multiple-of-4 width (5x3) tests row stride padding!
        let mut paint = MsPaintEngine::new(5, 3);
        paint.set_pixel(0, 0, Rgba::rgba(255, 0, 0, 255));
        paint.set_pixel(2, 1, Rgba::rgba(0, 255, 0, 128));
        paint.set_pixel(4, 2, Rgba::rgba(0, 0, 255, 255));

        // 32bpp preserves full RGBA including alpha=128
        let bmp32 = paint.encode_bmp(BmpBitDepth::Bpp32);
        assert_eq!(&bmp32[0..2], b"BM");
        let dec32 = MsPaintEngine::from_bmp(&bmp32).expect("32bpp BMP decode");
        assert_eq!(dec32.width(), 5);
        assert_eq!(dec32.height(), 3);
        assert_eq!(dec32.pixels(), paint.pixels());

        // 24bpp preserves RGB with alpha=255
        let bmp24 = paint.encode_bmp(BmpBitDepth::Bpp24);
        let (w24, h24, px24) = decode_bmp(&bmp24).expect("24bpp BMP decode");
        assert_eq!((w24, h24), (5, 3));
        assert_eq!(px24[0], Rgba::rgb(255, 0, 0));
        assert_eq!(px24[1 * 5 + 2], Rgba::rgb(0, 255, 0));
        assert_eq!(px24[2 * 5 + 4], Rgba::rgb(0, 0, 255));

        // 8bpp indexed palette preserves exact RGB for <= 256 unique colors
        let bmp8 = paint.encode_bmp(BmpBitDepth::Bpp8);
        let (w8, h8, px8) = decode_bmp(&bmp8).expect("8bpp BMP decode");
        assert_eq!((w8, h8), (5, 3));
        assert_eq!(px8[0], Rgba::rgb(255, 0, 0));
        assert_eq!(px8[1 * 5 + 2], Rgba::rgb(0, 255, 0));
        assert_eq!(px8[2 * 5 + 4], Rgba::rgb(0, 0, 255));

        // Reject invalid magic
        assert_eq!(decode_bmp(b"PNG\x00"), Err(BmpError::TruncatedData));
        let mut bad = bmp24.clone();
        bad[0] = b'X';
        assert_eq!(decode_bmp(&bad), Err(BmpError::InvalidMagic));
    }

    #[test]
    fn test_sound_recorder_wav_roundtrip_8bit_mono_and_16bit_stereo() {
        // 16-bit stereo round-trip (bit-exact)
        let mut rec16 = SoundRecorderEngine::new(WaveFormat::pcm_44khz_16bit_stereo()).unwrap();
        let stereo_samples: Vec<i16> = vec![1000, -1000, 12345, -23456, i16::MAX, i16::MIN];
        rec16.record_samples(&stereo_samples);
        assert_eq!(rec16.frame_count(), 3);
        let wav16 = rec16.encode_wav();
        assert_eq!(&wav16[0..4], b"RIFF");
        assert_eq!(&wav16[8..12], b"WAVE");
        let dec16 = SoundRecorderEngine::decode_wav(&wav16).expect("decode 16-bit stereo WAV");
        assert_eq!(dec16.format(), rec16.format());
        assert_eq!(dec16.samples(), stereo_samples.as_slice());

        // 8-bit unsigned mono round-trip
        let mut rec8 = SoundRecorderEngine::new(WaveFormat::pcm_22khz_8bit_mono()).unwrap();
        let mono_8bit_aligned: Vec<i16> = vec![-32768, -16384, 0, 16384, 32512];
        rec8.append_samples(&mono_8bit_aligned);
        let wav8 = rec8.encode_wav();
        let dec8 = SoundRecorderEngine::decode_wav(&wav8).expect("decode 8-bit mono WAV");
        assert_eq!(dec8.format(), WaveFormat::pcm_22khz_8bit_mono());
        assert_eq!(dec8.samples(), mono_8bit_aligned.as_slice());
    }

    #[test]
    fn test_sound_recorder_transport_editing_and_classic_effects() {
        let fmt = WaveFormat {
            channels: 1,
            sample_rate: 1000,
            bits_per_sample: 16,
        };
        let mut rec = SoundRecorderEngine::new(fmt).unwrap();
        rec.record_samples(&[1000, 2000, 3000, 4000]);
        assert_eq!(rec.cursor_frame(), 4);

        // Seek & play
        rec.seek(1);
        rec.play();
        assert!(rec.is_playing());
        let played = rec.advance_playback(2);
        assert_eq!(played, vec![2000, 3000]);
        assert_eq!(rec.cursor_frame(), 3);
        rec.stop();

        // Insert at cursor 2
        rec.seek(2);
        rec.insert_at_cursor(&[500, 500]);
        assert_eq!(rec.samples(), &[1000, 2000, 500, 500, 3000, 4000]);

        // Mix at cursor 2
        rec.mix_at_cursor(&[100, 200]);
        assert_eq!(rec.samples(), &[1000, 2000, 600, 700, 3000, 4000]);

        // Delete before cursor (2) -> drops [1000, 2000]
        rec.delete_before_cursor();
        assert_eq!(rec.samples(), &[600, 700, 3000, 4000]);
        assert_eq!(rec.cursor_frame(), 0);

        // Delete after cursor (3) -> drops [4000]
        rec.seek(3);
        rec.delete_after_cursor();
        assert_eq!(rec.samples(), &[600, 700, 3000]);

        // Volume +25% and -25%
        rec.increase_volume();
        assert_eq!(rec.samples(), &[750, 875, 3750]);
        rec.decrease_volume();
        assert_eq!(rec.samples(), &[562, 656, 2812]);

        // Reverse
        rec.reverse();
        assert_eq!(rec.samples(), &[2812, 656, 562]);

        // Decrease speed 0.5x doubles frames, increase speed 2x halves frames
        rec.decrease_speed_half();
        assert_eq!(rec.frame_count(), 6);
        rec.increase_speed_2x();
        assert_eq!(rec.frame_count(), 3);
        assert_eq!(rec.samples(), &[2812, 656, 562]);

        // Echo adds delayed signal
        let mut echo_rec = SoundRecorderEngine::new(fmt).unwrap();
        let mut impulse = vec![0i16; 200];
        impulse[0] = 10000;
        echo_rec.record_samples(&impulse);
        echo_rec.add_echo(); // 100ms at 1000 Hz = 100 frames delay
        assert_eq!(echo_rec.samples()[0], 10000);
        assert_eq!(echo_rec.samples()[100], 5000);
    }

    #[test]
    fn test_clipbrd_clp_win31_and_winnt_roundtrip() {
        let mut clip = ClipbrdEngine::new();
        clip.set_text("Hello Windows 3.1!");
        clip.set_unicode_text("Hello Unicode!");
        clip.set_dib(vec![40, 0, 0, 0, 1, 0, 0, 0]);
        clip.set_hdrop(&["C:\\WINDOWS\\WIN.INI", "C:\\AUTOEXEC.BAT"]);
        clip.set_format(0xC001, "Rich Text Format", b"{\\rtf1 hi}".to_vec());

        // Win 3.1 format (0xC350)
        let clp31 = clip.encode_clp(ClpFileVersion::Win31);
        assert_eq!(u16::from_le_bytes([clp31[0], clp31[1]]), CLP_MAGIC_WIN31);
        let dec31 = ClipbrdEngine::decode_clp(&clp31).expect("decode Win3.1 CLP");
        assert_eq!(dec31.get_text().as_deref(), Some("Hello Windows 3.1!"));
        assert_eq!(dec31.get_unicode_text().as_deref(), Some("Hello Unicode!"));
        assert_eq!(dec31.get_dib(), Some(&[40u8, 0, 0, 0, 1, 0, 0, 0][..]));
        assert_eq!(
            dec31.get_hdrop(),
            Some(vec![
                "C:\\WINDOWS\\WIN.INI".to_string(),
                "C:\\AUTOEXEC.BAT".to_string()
            ])
        );
        assert!(dec31.has_format(0xC001));

        // Win NT format (0xC352)
        let clpnt = clip.encode_clp(ClpFileVersion::WinNt);
        assert_eq!(u16::from_le_bytes([clpnt[0], clpnt[1]]), CLP_MAGIC_WINNT);
        let decnt = ClipbrdEngine::decode_clp(&clpnt).expect("decode WinNT CLP");
        assert_eq!(decnt.get_text().as_deref(), Some("Hello Windows 3.1!"));
        assert_eq!(decnt.get_unicode_text().as_deref(), Some("Hello Unicode!"));
        assert_eq!(
            decnt.entries().iter().find(|e| e.format_id == 0xC001).map(|e| e.name.as_str()),
            Some("Rich Text Format")
        );
    }

    #[test]
    fn test_charmap_charsets_search_keystrokes_and_copy_buffer() {
        let mut cm = CharmapEngine::new();
        let w1252 = cm.grid_entries(CharmapCharset::Windows1252);
        assert!(w1252.len() > 200);

        // Search by name
        let euro_hits = cm.search("euro");
        assert_eq!(euro_hits.len(), 1);
        assert_eq!(euro_hits[0].character, '\u{20AC}');
        assert_eq!(euro_hits[0].keystroke.as_deref(), Some("Alt+0128"));

        // Search by hex codepoint
        let copy_hits = cm.search("U+00A9");
        assert_eq!(copy_hits.len(), 1);
        assert_eq!(copy_hits[0].character, '\u{00A9}');
        assert_eq!(copy_hits[0].keystroke.as_deref(), Some("Alt+0169"));

        // Select and copy buffer
        cm.select_entry(copy_hits[0].clone());
        assert!(cm.append_selected_to_buffer());
        cm.append_char_to_buffer(' ');
        cm.select_entry(euro_hits[0].clone());
        assert!(cm.append_selected_to_buffer());
        assert_eq!(cm.copy_buffer(), "\u{00A9} \u{20AC}");

        // Symbol & Wingdings grids
        cm.active_charset = CharmapCharset::Symbol;
        assert!(cm.search("infinity").iter().any(|e| e.codepoint == 0x221E));

        cm.active_charset = CharmapCharset::Wingdings;
        assert!(cm.search("scissors").iter().any(|e| e.codepoint == 0x2702));
    }

    #[test]
    fn test_cardfile_crd_mgc_rrg_sort_find_and_autodial() {
        let mut cf = CardfileEngine::new();
        cf.add_card("Zebra Repairs", "Call 555-0199 for service.");
        cf.add_card("Alpha Pizza", "Phone: (206) 555-0142\r\nOpen late.");
        cf.add_card("Middle Office", "Ext: 42");

        // Automatically sorted alphabetically
        assert_eq!(cf.cards()[0].index_line, "Alpha Pizza");
        assert_eq!(cf.cards()[1].index_line, "Middle Office");
        assert_eq!(cf.cards()[2].index_line, "Zebra Repairs");

        // Find (case-insensitive, searches both index and body)
        assert_eq!(cf.find("service", 0), Some(2));
        assert_eq!(cf.find("alpha", 1), Some(0)); // wraps around

        // Autodial extracts phone numbers
        assert_eq!(cf.autodial(0).as_deref(), Some("(206) 555-0142"));
        assert_eq!(cf.autodial(1), None); // "42" has fewer than 4 digits
        assert_eq!(cf.autodial(2).as_deref(), Some("555-0199"));

        // Duplicate and delete
        let dup_idx = cf.duplicate_card(0).unwrap();
        assert_eq!(cf.len(), 4);
        let removed = cf.delete_card(dup_idx).unwrap();
        assert_eq!(removed.index_line, "Alpha Pizza");
        assert_eq!(cf.len(), 3);

        // MGC binary round-trip
        let mgc = cf.encode_crd(CrdFormat::Mgc);
        assert_eq!(&mgc[0..3], b"MGC");
        let dec_mgc = CardfileEngine::decode_crd(&mgc).expect("decode MGC CRD");
        assert_eq!(dec_mgc.cards(), cf.cards());

        // RRG binary round-trip
        let rrg = cf.encode_crd(CrdFormat::Rrg);
        assert_eq!(&rrg[0..3], b"RRG");
        let dec_rrg = CardfileEngine::decode_crd(&rrg).expect("decode RRG CRD");
        assert_eq!(dec_rrg.cards(), cf.cards());
    }
}
