#![forbid(unsafe_code)]
//! Zero-dependency Rust implementations of Windows inbox editors and calculator:
//! - `notepad.exe` (`NotepadEngine`)
//! - `wordpad.exe` / `write.exe` (`WordPadEngine`, RTF 1.x codec, Win 3.1 `.WRI` decoder)
//! - `calc.exe` (`CalcEngine`: Standard, Scientific, and Programmer modes)

pub mod calc;
pub mod notepad_wordpad;

pub use calc::{
    AngleUnit, BinaryOp, CalcEngine, CalcError, CalcMode, NumBase, UnaryOp, WordWidth,
};
pub use notepad_wordpad::{
    CharFormat, FindOptions, LineEnding, NotepadEngine, NotepadError, Paragraph, ParagraphAlign,
    RichDocument, RtfColor, RtfFont, RtfToken, StatusBarInfo, TextEncoding, TextRun,
    WRI_IDENT_OLE, WRI_IDENT_STD, WRI_PAGE_SIZE, WordPadEngine, WordPadError, WriDocument,
    WriHeader, decode_cp1252, decode_text_bytes, detect_encoding, detect_line_ending,
    encode_cp1252, encode_text_bytes, parse_rtf, parse_wri, serialize_rtf, tokenize_rtf,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(a: f64, b: f64, eps: f64) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn notepad_encoding_detection_and_roundtrip() {
        // UTF-8 without BOM
        let mut np = NotepadEngine::new();
        let utf8_src = "Hello, world! \u{20AC}\r\nLine 2";
        np.open_bytes(utf8_src.as_bytes(), None);
        assert_eq!(np.encoding(), TextEncoding::Utf8);
        assert_eq!(np.line_ending(), LineEnding::CrLf);
        assert_eq!(np.save_bytes(), utf8_src.as_bytes());

        // UTF-8 with BOM
        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice("Caf\u{00E9}\nLine 2".as_bytes());
        np.open_bytes(&utf8_bom, None);
        assert_eq!(np.encoding(), TextEncoding::Utf8Bom);
        assert_eq!(np.line_ending(), LineEnding::Lf);
        assert_eq!(np.text(), "Caf\u{00E9}\nLine 2");
        assert_eq!(np.save_bytes(), utf8_bom);

        // UTF-16LE with BOM
        let u16_text = "Win32 \u{2605}\rLine 2";
        let utf16_le = encode_text_bytes(u16_text, TextEncoding::Utf16Le);
        assert_eq!(&utf16_le[..2], &[0xFF, 0xFE]);
        np.open_bytes(&utf16_le, None);
        assert_eq!(np.encoding(), TextEncoding::Utf16Le);
        assert_eq!(np.line_ending(), LineEnding::Cr);
        assert_eq!(np.text(), "Win32 \u{2605}\nLine 2");
        assert_eq!(np.save_bytes(), utf16_le);

        // UTF-16BE with BOM
        let utf16_be = encode_text_bytes("BigEndian\r\nOK", TextEncoding::Utf16Be);
        assert_eq!(&utf16_be[..2], &[0xFE, 0xFF]);
        np.open_bytes(&utf16_be, None);
        assert_eq!(np.encoding(), TextEncoding::Utf16Be);
        assert_eq!(np.line_ending(), LineEnding::CrLf);
        assert_eq!(np.save_bytes(), utf16_be);

        // ANSI Windows-1252 (0x80 = Euro sign, 0xE9 = e-acute; invalid UTF-8)
        let cp1252_bytes: Vec<u8> = vec![b'P', b'r', b'i', b'c', b'e', b':', b' ', 0x80, b'9', b',', b' ', b'c', b'a', b'f', 0xE9];
        np.open_bytes(&cp1252_bytes, None);
        assert_eq!(np.encoding(), TextEncoding::Ansi1252);
        assert_eq!(np.text(), "Price: \u{20AC}9, caf\u{00E9}");
        assert_eq!(np.save_bytes(), cp1252_bytes);
    }

    #[test]
    fn notepad_log_header_time_date_goto_and_status_bar() {
        let mut np = NotepadEngine::new();
        np.open_bytes(b".LOG\r\nPrevious entry", Some("14:32 2026-12-12"));
        assert!(np.has_log_header());
        assert!(np.is_modified());
        assert_eq!(np.text(), ".LOG\nPrevious entry\n14:32 2026-12-12\n");
        assert_eq!(np.status_bar().position_text(), "Ln 4, Col 1");

        // F5 Time/Date insertion
        np.insert_time_date("14:35 2026-12-12");
        assert_eq!(np.status_bar().position_text(), "Ln 4, Col 17");

        // Ctrl+G Go To Line
        assert_eq!(np.go_to_line(2), Ok((2, 1)));
        assert_eq!(np.status_bar().position_text(), "Ln 2, Col 1");
        assert_eq!(
            np.go_to_line(99),
            Err(NotepadError::LineOutOfRange {
                requested: 99,
                total_lines: 4,
            })
        );

        // Word wrap toggle
        assert!(!np.word_wrap());
        np.toggle_word_wrap();
        assert!(np.word_wrap());
        assert!(np.status_bar().word_wrap);
    }

    #[test]
    fn notepad_find_replace_and_undo_redo() {
        let mut np = NotepadEngine::new();
        np.open_bytes(b"Alpha beta ALPHA gamma alpha", None);

        // Case-insensitive search with wrap-around
        let ci = FindOptions {
            match_case: false,
            wrap_around: true,
            search_up: false,
        };
        assert_eq!(np.find("alpha", ci), Some((0, 5)));
        assert_eq!(np.selected_text(), "Alpha");
        assert_eq!(np.find_next(), Some((11, 16)));
        assert_eq!(np.selected_text(), "ALPHA");
        assert_eq!(np.find_next(), Some((23, 28)));
        assert_eq!(np.selected_text(), "alpha");
        // Wrap around to first match
        assert_eq!(np.find_next(), Some((0, 5)));

        // Case-sensitive search without wrap
        np.set_cursor(1);
        let cs_nowrap = FindOptions {
            match_case: true,
            wrap_around: false,
            search_up: false,
        };
        assert_eq!(np.find("ALPHA", cs_nowrap), Some((11, 16)));
        assert_eq!(np.find_next(), None);

        // Replace selected match and advance
        assert!(np.replace("ALPHA", "OMEGA", ci));
        assert_eq!(np.text(), "Alpha beta OMEGA gamma alpha");
        assert_eq!(np.selected_text(), "alpha");

        // ReplaceAll in one undoable transaction
        let replaced = np.replace_all("alpha", "DELTA", false);
        assert_eq!(replaced, 2);
        assert_eq!(np.text(), "DELTA beta OMEGA gamma DELTA");

        // Undo/Redo stack
        assert!(np.undo());
        assert_eq!(np.text(), "Alpha beta OMEGA gamma alpha");
        assert!(np.undo());
        assert_eq!(np.text(), "Alpha beta ALPHA gamma alpha");
        assert!(!np.undo());
        assert!(np.redo());
        assert_eq!(np.text(), "Alpha beta OMEGA gamma alpha");
        assert!(np.redo());
        assert_eq!(np.text(), "DELTA beta OMEGA gamma DELTA");
    }

    #[test]
    fn wordpad_rtf_parse_and_serialize_roundtrip() {
        let rtf = concat!(
            "{\\rtf1\\ansi\\ansicpg1252\\deff0",
            "{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\fmodern Courier New;}}",
            "{\\colortbl;\\red255\\green0\\blue0;\\red0\\green128\\blue0;}",
            "\\pard\\qc\\b\\fs32\\cf1 Title\\b0\\fs24\\cf0\\par",
            "\\pard\\ql\\i Italic\\i0\\tab\\ul Under\\ulnone  \\'80 \\u945?\\par",
            "\\pard\\qr\\f1 Right\\par}"
        );

        let mut wp = WordPadEngine::new();
        wp.open_rtf(rtf).expect("parse valid RTF");

        let doc = wp.document();
        assert_eq!(doc.fonts.len(), 2);
        assert_eq!(doc.fonts[0].name, "Arial");
        assert_eq!(doc.fonts[1].name, "Courier New");
        assert_eq!(doc.colors.len(), 2);
        assert_eq!(doc.colors[0], RtfColor { r: 255, g: 0, b: 0 });
        assert_eq!(doc.colors[1], RtfColor { r: 0, g: 128, b: 0 });
        assert_eq!(doc.paragraphs.len(), 3);

        assert_eq!(doc.paragraphs[0].align, ParagraphAlign::Center);
        assert_eq!(doc.paragraphs[0].runs[0].text, "Title");
        assert!(doc.paragraphs[0].runs[0].format.bold);
        assert_eq!(doc.paragraphs[0].runs[0].format.font_size_half_pt, 32);
        assert_eq!(doc.paragraphs[0].runs[0].format.color_index, 1);

        assert_eq!(doc.paragraphs[1].align, ParagraphAlign::Left);
        assert_eq!(doc.paragraphs[1].plain_text(), "Italic\tUnder \u{20AC} \u{03B1}");

        assert_eq!(doc.paragraphs[2].align, ParagraphAlign::Right);
        assert_eq!(doc.paragraphs[2].runs[0].text, "Right");
        assert_eq!(doc.paragraphs[2].runs[0].format.font_index, 1);

        // Round-trip serialize -> parse
        let expected_doc = doc.clone();
        let serialized = wp.save_rtf();
        let reparsed = parse_rtf(&serialized).expect("reparse serialized RTF");
        assert_eq!(reparsed, expected_doc);
    }

    #[test]
    fn wordpad_wri_binary_decode() {
        // Build a synthetic Windows 3.1 .WRI file with 3 pages:
        // Page 0: 128-byte header
        // Page 1: CP1252 text body ("Hello Write 3.1!\r\nCaf\xE9 \x80")
        // Page 2: FFNTB font table with 2 fonts ("Arial", "Times New Roman")
        let mut wri = vec![0u8; WRI_PAGE_SIZE * 3];
        let body: &[u8] = b"Hello Write 3.1!\r\nCaf\xE9 \x80";
        let fc_mac = (WRI_PAGE_SIZE + body.len()) as u32;

        // Page 0 header fields
        wri[0x00..0x02].copy_from_slice(&WRI_IDENT_STD.to_le_bytes());
        wri[0x02..0x04].copy_from_slice(&0u16.to_le_bytes());
        wri[0x04..0x06].copy_from_slice(&0xAB00u16.to_le_bytes());
        wri[0x0E..0x12].copy_from_slice(&fc_mac.to_le_bytes());
        wri[0x12..0x14].copy_from_slice(&2u16.to_le_bytes()); // pnPara
        wri[0x14..0x16].copy_from_slice(&2u16.to_le_bytes()); // pnFntb = page 2
        wri[0x60..0x62].copy_from_slice(&3u16.to_le_bytes()); // pnMac = 3 pages

        // Page 1 text
        wri[WRI_PAGE_SIZE..WRI_PAGE_SIZE + body.len()].copy_from_slice(body);

        // Page 2 FFNTB
        let fntb = WRI_PAGE_SIZE * 2;
        wri[fntb..fntb + 2].copy_from_slice(&2u16.to_le_bytes()); // 2 fonts
        let mut p = fntb + 2;
        for name in [b"Arial\0".as_slice(), b"Times New Roman\0".as_slice()] {
            let entry_len = (1 + name.len()) as u16;
            wri[p..p + 2].copy_from_slice(&entry_len.to_le_bytes());
            p += 2;
            wri[p] = 0x20; // family byte
            p += 1;
            wri[p..p + name.len()].copy_from_slice(name);
            p += name.len();
        }

        let mut wp = WordPadEngine::new();
        let hdr = wp.open_wri(&wri).expect("parse valid .WRI");
        assert_eq!(hdr.ident, WRI_IDENT_STD);
        assert!(!hdr.has_ole);
        assert_eq!(hdr.fc_mac, fc_mac);
        assert_eq!(wp.plain_text(), "Hello Write 3.1!\nCaf\u{00E9} \u{20AC}");
        assert_eq!(wp.document().fonts.len(), 2);
        assert_eq!(wp.document().fonts[0].name, "Arial");
        assert_eq!(wp.document().fonts[1].name, "Times New Roman");

        // Invalid magic rejected
        let mut bad = wri.clone();
        bad[0] = 0x00;
        assert_eq!(parse_wri(&bad), Err(WordPadError::InvalidWriHeader));
    }

    #[test]
    fn calc_standard_exact_windows_semantics() {
        let mut c = CalcEngine::new(CalcMode::Standard);

        // Immediate execution: 2 + 3 * 4 = 20
        c.input_number("2");
        c.press_operator(BinaryOp::Add);
        c.input_number("3");
        c.press_operator(BinaryOp::Mul);
        assert_eq!(c.display(), "5");
        c.input_number("4");
        c.press_equals();
        assert_eq!(c.display(), "20");

        // Repeated '=' repeats last (operator, operand): * 4 -> 80 -> 320
        c.press_equals();
        assert_eq!(c.display(), "80");
        c.press_equals();
        assert_eq!(c.display(), "320");

        // Percentage semantics: 200 + 10 % = -> 220
        c.clear_all();
        c.input_number("200");
        c.press_operator(BinaryOp::Add);
        c.input_number("10");
        c.press_percent();
        assert_eq!(c.display(), "20");
        c.press_equals();
        assert_eq!(c.display(), "220");

        // Percentage semantics with multiply: 200 * 10 % = -> 20
        c.clear_all();
        c.input_number("200");
        c.press_operator(BinaryOp::Mul);
        c.input_number("10");
        c.press_percent();
        assert!(approx_eq(c.value(), 0.1, 1e-12));
        c.press_equals();
        assert_eq!(c.display(), "20");

        // Unary ops: 1/x, sqrt, x^2, +/-
        c.clear_all();
        c.input_number("4");
        c.apply_unary(UnaryOp::Reciprocal);
        assert!(approx_eq(c.value(), 0.25, 1e-12));
        c.apply_unary(UnaryOp::Sqrt);
        assert!(approx_eq(c.value(), 0.5, 1e-12));
        c.apply_unary(UnaryOp::Square);
        assert!(approx_eq(c.value(), 0.25, 1e-12));
        c.apply_unary(UnaryOp::Negate);
        assert!(approx_eq(c.value(), -0.25, 1e-12));
    }

    #[test]
    fn calc_standard_clear_backspace_memory_and_errors() {
        let mut c = CalcEngine::new(CalcMode::Standard);

        // Backspace and CE preserve pending op
        c.input_number("123");
        c.backspace();
        assert_eq!(c.display(), "12");
        c.press_operator(BinaryOp::Add);
        c.input_number("999");
        c.clear_entry();
        assert_eq!(c.display(), "0");
        c.input_number("8");
        c.press_equals();
        assert_eq!(c.display(), "20");

        // Memory register: MS, M+, M-, MR, MC
        c.memory_store();
        assert!(c.has_memory());
        c.clear_all();
        c.input_number("5");
        c.memory_add();
        c.input_number("3");
        c.memory_sub();
        c.memory_recall();
        assert_eq!(c.display(), "22");
        c.memory_clear();
        assert!(!c.has_memory());
        c.memory_recall();
        assert_eq!(c.display(), "0");

        // Divide by zero error and recovery
        c.input_number("7");
        c.press_operator(BinaryOp::Div);
        c.input_number("0");
        c.press_equals();
        assert_eq!(c.error(), Some(CalcError::DivideByZero));
        assert_eq!(c.display(), "Cannot divide by zero");
        c.input_digit('9');
        assert_eq!(c.error(), None);
        assert_eq!(c.display(), "9");
    }

    #[test]
    fn calc_scientific_trig_logs_factorial_precedence_and_parens() {
        let mut c = CalcEngine::new(CalcMode::Scientific);

        // Operator precedence: 2 + 3 * 4 = 14
        c.input_number("2");
        c.press_operator(BinaryOp::Add);
        c.input_number("3");
        c.press_operator(BinaryOp::Mul);
        c.input_number("4");
        c.press_equals();
        assert_eq!(c.display(), "14");

        // Nested parentheses: ((1 + 2) * (3 + 4)) = 21
        c.clear_all();
        c.open_paren();
        c.open_paren();
        c.input_number("1");
        c.press_operator(BinaryOp::Add);
        c.input_number("2");
        c.close_paren();
        c.press_operator(BinaryOp::Mul);
        c.open_paren();
        c.input_number("3");
        c.press_operator(BinaryOp::Add);
        c.input_number("4");
        c.close_paren();
        c.close_paren();
        assert_eq!(c.paren_depth(), 0);
        assert_eq!(c.display(), "21");

        // Trig in Degrees, Radians, Gradians
        c.clear_all();
        c.set_angle_unit(AngleUnit::Degrees);
        c.input_number("30");
        c.apply_unary(UnaryOp::Sin);
        assert!(approx_eq(c.value(), 0.5, 1e-12));

        c.clear_all();
        c.set_angle_unit(AngleUnit::Degrees);
        c.input_number("90");
        c.apply_unary(UnaryOp::Tan);
        assert_eq!(c.error(), Some(CalcError::InvalidInput));

        c.clear_all();
        c.set_angle_unit(AngleUnit::Radians);
        c.input_pi();
        c.apply_unary(UnaryOp::Cos);
        assert!(approx_eq(c.value(), -1.0, 1e-12));

        c.clear_all();
        c.set_angle_unit(AngleUnit::Gradians);
        c.input_number("100");
        c.apply_unary(UnaryOp::Sin);
        assert!(approx_eq(c.value(), 1.0, 1e-12));

        // ln(e) = 1, log10(1000) = 3, 2^10 = 1024, 5! = 120
        c.clear_all();
        c.input_e();
        c.apply_unary(UnaryOp::Ln);
        assert!(approx_eq(c.value(), 1.0, 1e-12));

        c.clear_all();
        c.input_number("1000");
        c.apply_unary(UnaryOp::Log10);
        assert!(approx_eq(c.value(), 3.0, 1e-12));

        c.clear_all();
        c.input_number("2");
        c.press_operator(BinaryOp::Pow);
        c.input_number("10");
        c.press_equals();
        assert_eq!(c.display(), "1024");

        c.clear_all();
        c.input_number("5");
        c.apply_unary(UnaryOp::Factorial);
        assert_eq!(c.display(), "120");
    }

    #[test]
    fn calc_programmer_bases_widths_and_bitwise_ops() {
        let mut c = CalcEngine::new(CalcMode::Programmer);
        c.set_width(WordWidth::Byte);
        c.set_base(NumBase::Hex);

        // 0xFF in Byte width: Hex FF, Dec -1, Oct 377, Bin 11111111
        c.input_number("FF");
        assert_eq!(c.display(), "FF");
        c.set_base(NumBase::Dec);
        assert_eq!(c.display(), "-1");
        c.set_base(NumBase::Oct);
        assert_eq!(c.display(), "377");
        c.set_base(NumBase::Bin);
        assert_eq!(c.display(), "11111111");

        // Bitwise NOT in Byte width: ~0x0F = 0xF0
        c.clear_all();
        c.set_base(NumBase::Hex);
        c.input_number("0F");
        c.apply_unary(UnaryOp::BitNot);
        assert_eq!(c.display(), "F0");

        // AND, OR, XOR, Lsh, Rsh in Word width
        c.clear_all();
        c.set_width(WordWidth::Word);
        c.set_base(NumBase::Hex);
        c.input_number("F0F0");
        c.press_operator(BinaryOp::BitAnd);
        c.input_number("0FF0");
        c.press_equals();
        assert_eq!(c.display(), "F0");

        c.press_operator(BinaryOp::BitOr);
        c.input_number("000F");
        c.press_equals();
        assert_eq!(c.display(), "FF");

        c.press_operator(BinaryOp::BitXor);
        c.input_number("AA");
        c.press_equals();
        assert_eq!(c.display(), "55");

        c.press_operator(BinaryOp::Lsh);
        c.input_number("4");
        c.press_equals();
        assert_eq!(c.display(), "550");

        c.press_operator(BinaryOp::Rsh);
        c.input_number("4");
        c.press_equals();
        assert_eq!(c.display(), "55");

        // Width truncation: Dword 0x12345678 -> Word 0x5678 -> Byte 0x78
        c.clear_all();
        c.set_width(WordWidth::Dword);
        c.input_number("12345678");
        c.set_width(WordWidth::Word);
        assert_eq!(c.display(), "5678");
        c.set_width(WordWidth::Byte);
        assert_eq!(c.display(), "78");
    }

    #[test]
    fn rtf_tokenizer_and_error_handling() {
        let tokens = tokenize_rtf("{\\rtf1\\b Hello\\b0}").expect("tokenize");
        assert_eq!(tokens.first(), Some(&RtfToken::GroupStart));
        assert_eq!(tokens.last(), Some(&RtfToken::GroupEnd));
        assert_eq!(parse_rtf("not rtf"), Err(WordPadError::InvalidRtfHeader));
        assert_eq!(parse_rtf("{\\rtf1 unclosed"), Err(WordPadError::UnbalancedBraces));
    }
}
