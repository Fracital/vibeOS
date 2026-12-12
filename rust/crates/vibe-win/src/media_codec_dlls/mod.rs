#![forbid(unsafe_code)]

//! Wave 130: Zero-dependency safe Rust rewrite of the top missing Windows Multimedia,
//! Audio, Video, Print Spooler, and Color Management DLLs:
//! `avrt.dll`, `mmdevapi.dll`, `audioses.dll`, `wdmaud.drv`, `msacm32.dll`, `midimap.dll`,
//! `avifil32.dll`, `msvfw32.dll`, `quartz.dll`, `mfplat.dll`, `mf.dll`,
//! `winspool.drv`, `localspl.dll`, `spoolss.dll`, `mscms.dll`, and `icm32.dll`.

pub mod audio_media_foundation;
pub mod print_color_dlls;

pub use audio_media_foundation::*;
pub use print_color_dlls::*;

/// Unified facade owning all 16 multimedia, codec, print spooler, and color management DLLs.
pub struct MediaCodecPrintSuite {
    pub audio: AudioStackDlls,
    pub video: VideoDirectShowMf,
    pub print: PrintSpoolerDlls,
    pub color: ColorMgmtDlls,
}

impl Default for MediaCodecPrintSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaCodecPrintSuite {
    pub const COVERED_DLLS: &'static [&'static str] = &[
        "avrt.dll",
        "mmdevapi.dll",
        "audioses.dll",
        "wdmaud.drv",
        "msacm32.dll",
        "midimap.dll",
        "avifil32.dll",
        "msvfw32.dll",
        "quartz.dll",
        "mfplat.dll",
        "mf.dll",
        "winspool.drv",
        "localspl.dll",
        "spoolss.dll",
        "mscms.dll",
        "icm32.dll",
    ];

    pub fn new() -> Self {
        Self {
            audio: AudioStackDlls::new(),
            video: VideoDirectShowMf::new(),
            print: PrintSpoolerDlls::new(),
            color: ColorMgmtDlls::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        Self::COVERED_DLLS
    }

    pub fn has_dll(name: &str) -> bool {
        Self::COVERED_DLLS
            .iter()
            .any(|d| d.eq_ignore_ascii_case(name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_suite_registry_covers_all_16_dlls() {
        let suite = MediaCodecPrintSuite::new();
        assert_eq!(MediaCodecPrintSuite::covered_dlls().len(), 16);
        for dll in [
            "avrt.dll",
            "mmdevapi.dll",
            "audioses.dll",
            "wdmaud.drv",
            "msacm32.dll",
            "midimap.dll",
            "avifil32.dll",
            "msvfw32.dll",
            "quartz.dll",
            "mfplat.dll",
            "mf.dll",
            "winspool.drv",
            "localspl.dll",
            "spoolss.dll",
            "mscms.dll",
            "icm32.dll",
        ] {
            assert!(MediaCodecPrintSuite::has_dll(dll), "missing {dll}");
        }
        assert_eq!(
            suite.print.get_default_printer_w().unwrap(),
            "Microsoft Print to PDF"
        );
    }

    #[test]
    fn test_avrt_mmcss_thread_characteristics_and_revert() {
        let mut audio = AudioStackDlls::new();
        let mut task_idx = 0u32;
        let h = audio
            .av_set_mm_thread_characteristics_w("Pro Audio", &mut task_idx)
            .unwrap();
        assert_ne!(task_idx, 0);
        let task = audio.get_mmcss_task(h).unwrap();
        assert_eq!(task.priority, AvrtPriority::Critical);
        assert_eq!(task.task_name, "Pro Audio");

        audio
            .av_set_mm_thread_priority(h, AvrtPriority::High)
            .unwrap();
        assert_eq!(audio.get_mmcss_task(h).unwrap().priority, AvrtPriority::High);

        audio.av_revert_mm_thread_characteristics(h).unwrap();
        assert!(audio.get_mmcss_task(h).is_none());
        assert_eq!(
            audio.av_revert_mm_thread_characteristics(h),
            Err(E_HANDLE)
        );
    }

    #[test]
    fn test_mmdevapi_and_audioses_wasapi_render_capture_ring_buffer() {
        let mut audio = AudioStackDlls::new();
        let all = audio.enum_audio_endpoints(DataFlow::All, DEVICE_STATE_ACTIVE);
        assert_eq!(all.len(), 2);

        let render_ep = audio
            .get_default_audio_endpoint(DataFlow::Render, DeviceRole::Console)
            .unwrap();
        let capture_ep = audio
            .get_default_audio_endpoint(DataFlow::Capture, DeviceRole::Communications)
            .unwrap();
        assert_eq!(render_ep.data_flow, DataFlow::Render);
        assert_eq!(capture_ep.data_flow, DataFlow::Capture);

        // Render client ring buffer round-trip
        let render_client = audio.activate_audio_client(&render_ep.id).unwrap();
        let fmt = WaveFormatEx::pcm(2, 48_000, 16);
        audio
            .audio_client_initialize(render_client, AudioShareMode::Shared, 0, 200_000, fmt)
            .unwrap();
        let buf_frames = audio.audio_client_get_buffer_size(render_client).unwrap();
        assert_eq!(buf_frames, 960);

        audio.audio_client_start(render_client).unwrap();
        let bytes_needed = audio.render_client_get_buffer(render_client, 4).unwrap();
        assert_eq!(bytes_needed, 16);
        let pcm_in: Vec<u8> = (0u8..16u8).collect();
        audio
            .render_client_release_buffer(render_client, 4, &pcm_in, 0)
            .unwrap();
        assert_eq!(
            audio.audio_client_get_current_padding(render_client).unwrap(),
            4
        );

        let drained = audio.drain_rendered_frames(render_client, 4).unwrap();
        assert_eq!(drained, pcm_in);
        assert_eq!(
            audio.audio_client_get_current_padding(render_client).unwrap(),
            0
        );

        // Silent flag writes zeros
        audio.render_client_get_buffer(render_client, 2).unwrap();
        audio
            .render_client_release_buffer(render_client, 2, &[], AUDCLNT_BUFFERFLAGS_SILENT)
            .unwrap();
        assert_eq!(
            audio.drain_rendered_frames(render_client, 2).unwrap(),
            vec![0u8; 8]
        );

        // Capture client ring buffer round-trip
        let cap_client = audio.activate_audio_client(&capture_ep.id).unwrap();
        audio
            .audio_client_initialize(cap_client, AudioShareMode::Shared, 0, 200_000, fmt)
            .unwrap();
        audio.push_capture_frames(cap_client, 3, &[0x11; 12]).unwrap();
        assert_eq!(
            audio.capture_client_get_next_packet_size(cap_client).unwrap(),
            3
        );
        let (cap_data, cap_frames, flags) = audio.capture_client_get_buffer(cap_client).unwrap();
        assert_eq!(cap_frames, 3);
        assert_eq!(flags, 0);
        assert_eq!(cap_data, vec![0x11; 12]);
        audio
            .capture_client_release_buffer(cap_client, cap_frames)
            .unwrap();
    }

    #[test]
    fn test_wdmaud_and_midimap_gm_event_router() {
        let mut audio = AudioStackDlls::new();
        assert_eq!(audio.wod_message(0, WODM_GETNUMDEVS, 0).unwrap(), 1);
        assert_eq!(audio.wid_get_num_devs(), 1);
        let caps = audio.wod_get_dev_caps(0).unwrap();
        assert_eq!(caps.channels, 2);

        audio.wod_message(0, WODM_OPEN, 0).unwrap();
        audio.wod_message(0, WODM_SETVOLUME, 0x8000_8000).unwrap();
        assert_eq!(
            audio.wod_message(0, WODM_GETVOLUME, 0).unwrap(),
            0x8000_8000
        );
        audio.wod_message(0, WODM_WRITE, 1024).unwrap();
        audio.wod_message(0, WODM_CLOSE, 0).unwrap();

        // General MIDI mapper with channel remapping
        let midi = audio.midi_map_open();
        audio.midi_map_set_channel_route(midi, 0, 3).unwrap();
        // Program Change channel 0 -> program 40 (Violin)
        let ev_pc = audio.midi_short_msg(midi, 0x00_0028_C0).unwrap();
        assert_eq!(
            ev_pc,
            MidiEventKind::ProgramChange {
                channel: 3,
                program: 40
            }
        );
        assert_eq!(gm_instrument_name(40), "Violin");

        // Note On channel 0 -> note 60, velocity 110
        let ev_on = audio.midi_short_msg(midi, 0x00_6E_3C_90).unwrap();
        assert_eq!(
            ev_on,
            MidiEventKind::NoteOn {
                channel: 3,
                note: 60,
                velocity: 110
            }
        );
        let session = audio.get_midi_session(midi).unwrap();
        assert_eq!(session.channels[3].program, 40);
        assert_eq!(session.channels[3].active_notes.get(&60), Some(&110));

        audio.midi_long_msg(midi, &[0xF0, 0x7E, 0x7F, 0x09, 0x01, 0xF7]).unwrap();
        audio.midi_reset(midi).unwrap();
        assert!(audio.get_midi_session(midi).unwrap().channels[3]
            .active_notes
            .is_empty());
        audio.midi_map_close(midi).unwrap();
    }

    #[test]
    fn test_msacm32_pcm_bit_depth_channel_and_rate_conversion() {
        let mut audio = AudioStackDlls::new();
        assert!(audio.acm_get_version() >= 0x0500_0000);

        // 8-bit unsigned mono 22050 Hz -> 16-bit signed stereo 44100 Hz
        let src_fmt = WaveFormatEx::pcm(1, 22_050, 8);
        let dst_fmt = WaveFormatEx::pcm(2, 44_100, 16);
        let stream = audio.acm_stream_open(src_fmt, dst_fmt, 0).unwrap();

        // 4 mono 8-bit samples: silence (128), +max (255), silence (128), -max (0)
        let src = [128u8, 255u8, 128u8, 0u8];
        let est = audio.acm_stream_size(stream, src.len()).unwrap();
        assert_eq!(est, 8 * 4); // 8 stereo 16-bit frames = 32 bytes

        let dst = audio.acm_stream_convert(stream, &src).unwrap();
        assert_eq!(dst.len(), 32);
        // First stereo frame should be near 0
        let l0 = i16::from_le_bytes([dst[0], dst[1]]);
        let r0 = i16::from_le_bytes([dst[2], dst[3]]);
        assert_eq!(l0, 0);
        assert_eq!(r0, 0);
        // Frame 2 corresponds to src[1] = 255 -> positive near max, L == R
        let l2 = i16::from_le_bytes([dst[8], dst[9]]);
        let r2 = i16::from_le_bytes([dst[10], dst[11]]);
        assert!(l2 > 30_000);
        assert_eq!(l2, r2);
        audio.acm_stream_close(stream).unwrap();

        // 16-bit PCM -> 32-bit IEEE float conversion
        let pcm16 = WaveFormatEx::pcm(1, 48_000, 16);
        let f32_fmt = WaveFormatEx::ieee_float(1, 48_000);
        let s2 = audio.acm_stream_open(pcm16, f32_fmt, 0).unwrap();
        let input16 = 16384i16.to_le_bytes();
        let out_f32 = audio.acm_stream_convert(s2, &input16).unwrap();
        let val = f32::from_le_bytes([out_f32[0], out_f32[1], out_f32[2], out_f32[3]]);
        assert!((val - 0.5).abs() < 0.001, "expected ~0.5, got {val}");
        audio.acm_stream_close(s2).unwrap();
    }

    #[test]
    fn test_avifil32_riff_parser_and_msvfw32_ic_decompress() {
        let mut video = VideoDirectShowMf::new();
        video.avi_file_init();

        // Build a synthetic 2x2 AVI with 2 MRLE8 frames
        // Frame 0: 2 pixels of 0xAA, EOL, 2 pixels of 0x55, EOB
        let frame0 = vec![2, 0xAA, 0, 0, 2, 0x55, 0, 1];
        let frame1 = vec![2, 0x10, 0, 0, 2, 0x20, 0, 1];
        let avi_bytes = build_minimal_avi(2, 2, 30, *b"MRLE", &[frame0.clone(), frame1.clone()]);

        let h_avi = video.avi_file_open_memory(&avi_bytes).unwrap();
        let info = video.avi_file_info(h_avi).unwrap();
        assert_eq!(info.main_header.width, 2);
        assert_eq!(info.main_header.height, 2);
        assert_eq!(info.main_header.total_frames, 2);
        assert_eq!(info.streams.len(), 1);
        assert_eq!(&info.streams[0].header.fcc_type, b"vids");
        assert_eq!(&info.streams[0].header.fcc_handler, b"MRLE");

        let chunk0 = video.avi_stream_read(h_avi, 0, 0).unwrap().to_vec();
        assert_eq!(chunk0, frame0);

        // Decompress via msvfw32.dll ICOpen + ICDecompress
        let hic = video
            .ic_open(*b"vidc", *b"MRLE", ICMODE_DECOMPRESS)
            .unwrap();
        let ic_info = video.ic_get_info(hic).unwrap();
        assert_eq!(ic_info.name, "MSRLE");
        let src_bih = BitmapInfoHeader {
            width: 2,
            height: 2,
            bit_count: 8,
            compression: 1,
            size_image: chunk0.len() as u32,
        };
        let dst_bih = BitmapInfoHeader {
            width: 2,
            height: 2,
            bit_count: 8,
            compression: 0,
            size_image: 4,
        };
        let decoded = video.ic_decompress(hic, &src_bih, &chunk0, &dst_bih).unwrap();
        assert_eq!(decoded, vec![0xAA, 0xAA, 0x55, 0x55]);
        video.ic_close(hic).unwrap();

        // Also test YUY2 -> BGRA32 decompression (white pixels: Y=235, U=128, V=128)
        let hic_yuy2 = video
            .ic_open(*b"vidc", *b"YUY2", ICMODE_DECOMPRESS)
            .unwrap();
        let yuy2_bih = BitmapInfoHeader {
            width: 2,
            height: 1,
            bit_count: 16,
            compression: u32::from_le_bytes(*b"YUY2"),
            size_image: 4,
        };
        let bgra_bih = BitmapInfoHeader {
            width: 2,
            height: 1,
            bit_count: 32,
            compression: 0,
            size_image: 8,
        };
        let bgra = video
            .ic_decompress(hic_yuy2, &yuy2_bih, &[235, 128, 235, 128], &bgra_bih)
            .unwrap();
        assert_eq!(bgra, vec![255, 255, 255, 255, 255, 255, 255, 255]);
        video.ic_close(hic_yuy2).unwrap();

        video.avi_file_release(h_avi).unwrap();
        video.avi_file_exit();
    }

    #[test]
    fn test_quartz_directshow_graph_builder_and_media_control() {
        let mut video = VideoDirectShowMf::new();
        let g = video.graph_create();
        video.graph_render_file(g, "C:\\Media\\intro.avi").unwrap();

        let graph = video.get_graph(g).unwrap();
        assert_eq!(graph.filters.len(), 4);
        assert!(graph.filters.contains_key("AVI Splitter"));
        assert!(graph.filters.contains_key("Video Renderer"));
        assert_eq!(video.media_control_get_state(g).unwrap(), FilterState::Stopped);

        video.media_control_run(g).unwrap();
        assert_eq!(video.media_control_get_state(g).unwrap(), FilterState::Running);
        video.media_seeking_set_position(g, 50_000_000).unwrap();
        assert_eq!(video.get_graph(g).unwrap().current_pos_100ns, 50_000_000);

        video.media_control_pause(g).unwrap();
        assert_eq!(video.media_control_get_state(g).unwrap(), FilterState::Paused);

        video.media_control_stop(g).unwrap();
        assert_eq!(video.media_control_get_state(g).unwrap(), FilterState::Stopped);
        assert_eq!(video.get_graph(g).unwrap().current_pos_100ns, 0);
    }

    #[test]
    fn test_mfplat_and_mf_media_types_samples_buffers_and_session() {
        let mut video = VideoDirectShowMf::new();
        assert_eq!(video.mf_create_media_type(), Err(MF_E_NOT_INITIALIZED));

        video.mf_startup(MF_VERSION, MFSTARTUP_FULL).unwrap();
        assert!(video.mf_is_initialized());

        let mt = video.mf_create_media_type().unwrap();
        video
            .mf_set_attribute(mt, MF_MT_MAJOR_TYPE, MfAttributeValue::Guid(MF_MEDIA_TYPE_VIDEO))
            .unwrap();
        video
            .mf_set_attribute(mt, MF_MT_SUBTYPE, MfAttributeValue::Guid(MF_VIDEO_FORMAT_NV12))
            .unwrap();
        let frame_size = (1920u64 << 32) | 1080u64;
        video
            .mf_set_attribute(mt, MF_MT_FRAME_SIZE, MfAttributeValue::Uint64(frame_size))
            .unwrap();
        assert_eq!(
            video.mf_get_attribute(mt, &MF_MT_SUBTYPE).unwrap(),
            &MfAttributeValue::Guid(MF_VIDEO_FORMAT_NV12)
        );

        let b1 = video.mf_create_memory_buffer(16).unwrap();
        let b2 = video.mf_create_memory_buffer(16).unwrap();
        video.mf_buffer_write(b1, b"HEAD").unwrap();
        video.mf_buffer_write(b2, b"BODY").unwrap();
        assert_eq!(video.mf_buffer_read(b1).unwrap(), b"HEAD");

        let sample = video.mf_create_sample().unwrap();
        video.mf_sample_add_buffer(sample, b1).unwrap();
        video.mf_sample_add_buffer(sample, b2).unwrap();
        video
            .mf_sample_set_timing(sample, 100_000, 333_333)
            .unwrap();
        let contiguous = video.mf_sample_convert_to_contiguous_buffer(sample).unwrap();
        assert_eq!(contiguous, b"HEADBODY");

        let session = video.mf_create_media_session().unwrap();
        video
            .mf_session_set_topology(session, "file:///C:/Videos/clip.mp4")
            .unwrap();
        video.mf_session_start(session, 0).unwrap();
        assert_eq!(
            video.get_mf_session(session).unwrap().state,
            MfSessionState::Started
        );
        video.mf_session_stop(session).unwrap();
        video.mf_session_close(session).unwrap();
        assert_eq!(
            video.get_mf_session(session).unwrap().state,
            MfSessionState::Closed
        );

        video.mf_shutdown().unwrap();
        assert!(!video.mf_is_initialized());
    }

    #[test]
    fn test_winspool_localspl_spoolss_full_print_job_and_devmode() {
        let mut spool = PrintSpoolerDlls::new();
        assert!(!spool.localspl_port_monitors().is_empty());

        let printers = spool
            .enum_printers_w(PRINTER_ENUM_LOCAL, None, 2)
            .unwrap();
        assert!(printers.len() >= 3);

        let default_name = spool.get_default_printer_w().unwrap();
        let hp = spool.open_printer_w(Some(&default_name), None).unwrap();

        // Update DevMode via DocumentPropertiesW
        let mut dm_in = DevMode::default_for_device(&default_name);
        dm_in.orientation = DMORIENT_LANDSCAPE;
        dm_in.paper_size = DMPAPER_A4;
        dm_in.copies = 3;
        let dm_out = spool
            .document_properties_w(
                hp,
                &default_name,
                Some(&dm_in),
                DM_IN_BUFFER | DM_OUT_BUFFER | DM_UPDATE,
            )
            .unwrap();
        assert_eq!(dm_out.orientation, DMORIENT_LANDSCAPE);
        assert_eq!(dm_out.paper_width_tenths_mm, 2100);
        assert_eq!(dm_out.copies, 3);

        // Spool a 2-page document
        let job_id = spool
            .start_doc_printer_w(
                hp,
                1,
                DocInfo1 {
                    doc_name: "Invoice.pdf".to_string(),
                    output_file: Some("C:\\Users\\dev\\Invoice.pdf".to_string()),
                    datatype: Some("RAW".to_string()),
                },
            )
            .unwrap();
        spool.start_page_printer(hp).unwrap();
        assert_eq!(spool.write_printer(hp, b"%PDF-1.7\nPage1\n").unwrap(), 15);
        spool.end_page_printer(hp).unwrap();
        spool.start_page_printer(hp).unwrap();
        assert_eq!(spool.write_printer(hp, b"Page2\n%%EOF").unwrap(), 11);
        spool.end_page_printer(hp).unwrap();
        spool.end_doc_printer(hp).unwrap();

        let job = spool.get_job(job_id).unwrap();
        assert_eq!(job.state, PrintJobState::Spooled);
        assert_eq!(job.pages, 2);
        assert_eq!(job.spool_data, b"%PDF-1.7\nPage1\nPage2\n%%EOF");
        assert!(spool.spoolss_routed_call_count() >= 8);

        spool.close_printer(hp).unwrap();
        assert_eq!(spool.close_printer(hp), Err(ERROR_INVALID_HANDLE));
    }

    #[test]
    fn test_mscms_and_icm32_srgb_linear_xyz_color_transforms() {
        let mut cm = ColorMgmtDlls::new();
        let srgb_profile = cm
            .get_standard_color_space_profile_w(None, LCS_SRGB)
            .unwrap();
        assert!(srgb_profile.ends_with("sRGB Color Space Profile.icm"));
        assert_eq!(cm.cm_get_info(1), 0x4D53_4654);

        let p_srgb = cm.open_color_profile_w(&srgb_profile).unwrap();
        let p_xyz = cm.open_color_profile_w("D65_XYZ.icc").unwrap();
        let xform_srgb_to_xyz = cm
            .cm_create_transform_ext(p_srgb, p_xyz, RenderingIntent::RelativeColorimetric)
            .unwrap();
        let xform_xyz_to_srgb = cm.create_color_transform_w(
            ColorSpace::XyzD65,
            ColorSpace::Srgb,
            RenderingIntent::RelativeColorimetric,
        );
        let xform_srgb_to_lin = cm.create_color_transform_w(
            ColorSpace::Srgb,
            ColorSpace::LinearRgb,
            RenderingIntent::Perceptual,
        );

        // sRGB (1.0, 1.0, 1.0) -> D65 white point (0.95047, 1.0, 1.08883)
        let white_xyz = cm
            .translate_colors(xform_srgb_to_xyz, &[ColorValue::Srgb([1.0, 1.0, 1.0])])
            .unwrap();
        match white_xyz[0] {
            ColorValue::Xyz([x, y, z]) => {
                assert!((x - 0.95047).abs() < 1e-4, "x={x}");
                assert!((y - 1.00000).abs() < 1e-4, "y={y}");
                assert!((z - 1.08883).abs() < 1e-4, "z={z}");
            }
            other => panic!("expected XYZ, got {other:?}"),
        }

        // Round-trip arbitrary sRGB -> XYZ -> sRGB
        let sample = ColorValue::Srgb([0.75, 0.42, 0.18]);
        let xyz = cm.cm_translate_colors(xform_srgb_to_xyz, &[sample]).unwrap();
        let back = cm.translate_colors(xform_xyz_to_srgb, &xyz).unwrap();
        match back[0] {
            ColorValue::Srgb([r, g, b]) => {
                assert!((r - 0.75).abs() < 1e-4, "r={r}");
                assert!((g - 0.42).abs() < 1e-4, "g={g}");
                assert!((b - 0.18).abs() < 1e-4, "b={b}");
            }
            other => panic!("expected sRGB, got {other:?}"),
        }

        // Mid-gray sRGB 0.5 -> linear ~0.21404
        let lin = cm
            .translate_colors(xform_srgb_to_lin, &[ColorValue::Srgb([0.5, 0.5, 0.5])])
            .unwrap();
        match lin[0] {
            ColorValue::LinearRgb([r, g, b]) => {
                assert!((r - 0.21404).abs() < 1e-4, "r={r}");
                assert!((g - 0.21404).abs() < 1e-4, "g={g}");
                assert!((b - 0.21404).abs() < 1e-4, "b={b}");
            }
            other => panic!("expected LinearRgb, got {other:?}"),
        }

        // Bitmap RGB8 helper
        let lin_bits = cm
            .translate_bitmap_bits_rgb8(xform_srgb_to_lin, &[128, 128, 128])
            .unwrap();
        assert_eq!(lin_bits.len(), 3);
        assert!(lin_bits[0] >= 53 && lin_bits[0] <= 57, "got {lin_bits:?}");

        cm.cm_delete_transform(xform_srgb_to_xyz).unwrap();
        cm.delete_color_transform(xform_xyz_to_srgb).unwrap();
        cm.delete_color_transform(xform_srgb_to_lin).unwrap();
        cm.close_color_profile(p_srgb).unwrap();
        cm.close_color_profile(p_xyz).unwrap();
    }
}
