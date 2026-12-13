#![forbid(unsafe_code)]

//! Wave 149: Zero-dependency safe Rust rewrite of 14 Imaging, Fonts,
//! DirectComposition, Color, and Media Foundation Windows DLLs:
//! `windowscodecs.dll`, `windowscodecsext.dll`, `t2embed.dll`, `fontsub.dll`,
//! `dcomp.dll`, `dxva2.dll`, `evr.dll`, `mf.dll`, `mfreadwrite.dll`,
//! `mfcore.dll`, `wmploc.dll`, `wmvcore.dll`, `icm32.dll`, and
//! `coloradapterclient.dll`.

pub mod dcomp_dxva;
pub mod fonts;
pub mod media_foundation;
pub mod wic;
pub mod wmp_color;

pub use dcomp_dxva::{
    DCOMP_E_DEVICE_LOST, DCOMP_E_INVALIDARG, DCOMP_E_NOTFOUND, DCOMP_S_OK,
    DXVA2_E_INVALIDARG, DXVA2_E_NEW_VIDEO_DEVICE, DXVA2_E_NOT_INITIALIZED,
    DXVA2_E_VIDEO_DEVICE_LOCKED, DXVA2_MODE_H264_E, DXVA2_MODE_HEVC_VLD_MAIN,
    DXVA2_MODE_HEVC_VLD_MAIN10, DXVA2_MODE_VP9_VLD_10BIT_PROFILE2, DXVA2_MODE_VP9_VLD_PROFILE0,
    DXVA2_S_OK, DCompComputedVisualState, DCompDevice, DCompDeviceVersion, DCompFrameStatistics,
    DCompInterpolationMode, DCompMatrix3x2, DCompRectF, DCompState, DCompSurface, DCompTarget,
    DCompVisual, Dxva2ConfigPictureDecode, Dxva2DeviceManager9, Dxva2State, Dxva2SurfaceFormat,
    Dxva2VideoDecoder, Dxva2VideoDesc, Dxva2VideoService, PhysicalMonitor, VCP_BLUE_GAIN,
    VCP_BRIGHTNESS, VCP_CONTRAST, VCP_GREEN_GAIN, VCP_INPUT_SOURCE, VCP_POWER_MODE, VCP_RED_GAIN,
};
pub use fonts::{
    EMBED_EDITABLE, EMBED_INSTALLABLE, EMBED_NOEMBEDDING, EMBED_PREVIEWPRINT, EOT_MAGIC,
    EOT_VERSION_20001, EOT_XOR_KEY, ERR_BAD_SFNT, ERR_FORMAT_NOT_SUPPORTED, ERR_INVALID_ARG,
    ERR_MEM, E_API_NOTIMPL, E_CHARCODECOUNTINVALID, E_CHARCODESETINVALID, E_CHARSETINVALID,
    E_DEVICETRUETYPEFONT, E_ERRORACCESSINGFACENAME, E_ERRORACCESSINGFONTDATA,
    E_ERRORCONVERTINGCHARS, E_ERRORUNICODECONVERSION, E_EXCEPTION, E_FONTNAMEALREADYEXISTS,
    E_FONTREFERENCEINVALID, E_HDCINVALID, E_NOFREEMEMORY, E_NONE, E_NOTATRUETYPEFONT,
    E_PERMISSIONSINVALID, E_RESERVEDPARAMNOTZERO, EotHeader, FontSubState, LoadedEmbeddedFont,
    NO_ERROR_FONTSUB, SfntFont, SfntTable, T2EmbedState, TTEMBED_FAILIFVARIATIONSIMULATED,
    TTEMBED_SUBSET, TTEMBED_TTCOMPRESSED, TTEMBED_WEBOBJECT, TTEMBED_XORENCRYPTDATA,
    TTFCFP_DELTA, TTFCFP_DONT_CARE, TTFCFP_MS_PLATFORMID, TTFCFP_SUBSET, TTFCFP_SUBSET1,
    TTFCFP_SUBSET_EXCLUDE_LIST, TTFCFP_SUBSET_KEEP_LIST, TTFCFP_UNICODE_PLATFORMID,
    TTLOAD_FONT_IN_SYSSTARTUP, TTLOAD_FONT_SUBSETTED, TTLOAD_PRIVATE, build_eot_package,
    build_minimal_sfnt, parse_eot_package, parse_sfnt, serialize_sfnt,
};
pub use media_foundation::{
    EvrNormalizedRect, EvrPresenterMessage, EvrState, EvrStreamConfig, EvrVideoMixer,
    EvrVideoPresenter, EvrVideoRenderer, ME_END_OF_PRESENTATION, ME_ERROR, ME_SESSION_CLOSED,
    ME_SESSION_ENDED, ME_SESSION_PAUSED, ME_SESSION_STARTED, ME_SESSION_STOPPED,
    ME_SESSION_TOPOLOGY_STATUS, ME_UNKNOWN, MF_E_END_OF_STREAM, MF_E_INVALIDARG,
    MF_E_INVALIDREQUEST, MF_E_NOTIMPL, MF_E_NO_EVENTS_AVAILABLE, MF_E_NO_MORE_TYPES,
    MF_E_PMP_NOT_AVAILABLE, MF_E_SHUTDOWN, MF_E_TOPO_CODEC_NOT_FOUND,
    MF_E_UNSUPPORTED_BYTESTREAM_TYPE, MF_S_OK, MfActivate, MfActivateKind, MfClockState,
    MfCoreState, MfMajorType, MfMediaEvent, MfMediaEventGenerator, MfMediaSession, MfMediaType,
    MfPmpSession, MfPresentationClock, MfReadWriteState, MfResolvedSource, MfSample, MfSinkWriter,
    MfSourceReader, MfSourceResolver, MfState, MfSubtype, MfTopology, MfTopologyNode,
    MfTopologyNodeType,
};
pub use wic::{
    GUID_CONTAINER_FORMAT_BMP, GUID_CONTAINER_FORMAT_GIF, GUID_CONTAINER_FORMAT_ICO,
    GUID_CONTAINER_FORMAT_JPEG, GUID_CONTAINER_FORMAT_PNG, GUID_CONTAINER_FORMAT_TIFF,
    GUID_WIC_PIXEL_FORMAT_24BPP_BGR, GUID_WIC_PIXEL_FORMAT_24BPP_RGB,
    GUID_WIC_PIXEL_FORMAT_32BPP_BGRA, GUID_WIC_PIXEL_FORMAT_32BPP_CMYK,
    GUID_WIC_PIXEL_FORMAT_32BPP_PBGRA, GUID_WIC_PIXEL_FORMAT_32BPP_RGBA,
    GUID_WIC_PIXEL_FORMAT_8BPP_GRAY, WINCODEC_ERR_BADHEADER, WINCODEC_ERR_BADIMAGE,
    WINCODEC_ERR_COMPONENTNOTFOUND, WINCODEC_ERR_FRAMEMISSING, WINCODEC_ERR_GENERIC_ERROR,
    WINCODEC_ERR_INVALIDPARAMETER, WINCODEC_ERR_PROPERTYNOTFOUND,
    WINCODEC_ERR_UNSUPPORTEDOPERATION, WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT, WINCODEC_S_OK,
    WicBitmap, WicBitmapClipper, WicBitmapDecoder, WicBitmapEncoder, WicBitmapInterpolationMode,
    WicBitmapScaler, WicCodecInfo, WicColorContext, WicColorSpace, WicColorTransform,
    WicContainerFormat, WicExtState, WicFormatConverter, WicImagingFactory, WicMetadataNamespace,
    WicMetadataQueryReader, WicMetadataQueryWriter, WicMetadataValue, WicPixelFormat, WicRect,
};
pub use wmp_color::{
    ASF_HEADER_OBJECT_GUID, CMM_DESCRIPTION, CMM_DLL_VERSION, CMM_DRIVER_VERSION, CMM_IDENT,
    CMM_LOGOICON, CMM_VERSION, CMM_WIN_VERSION, COLOR_E_INVALIDARG, COLOR_E_NOTFOUND, COLOR_S_OK,
    ColorAdapterClientState, ColorProfileScope, ColorProfileSubtype, ColorProfileType,
    DisplayAdapterKey, DisplayProfileAssociation, INTENT_ABSOLUTE_COLORIMETRIC, INTENT_PERCEPTUAL,
    INTENT_RELATIVE_COLORIMETRIC, INTENT_SATURATION, IccProfileKind, Icm32State, IcmBitmapFormat,
    IcmTransform, NS_E_INVALID_REQUEST, NS_E_NO_MORE_SAMPLES, NS_E_PROFILE_NOT_FOUND,
    WMP_RES_APP_TITLE, WMP_RES_BURN, WMP_RES_ERR_CODEC_MISSING, WMP_RES_LIBRARY, WMP_RES_MUTE,
    WMP_RES_NEXT, WMP_RES_NOW_PLAYING, WMP_RES_PAUSE, WMP_RES_PLAY, WMP_RES_PLAYLISTS,
    WMP_RES_PREVIOUS, WMP_RES_REPEAT, WMP_RES_SHUFFLE, WMP_RES_STOP, WMP_RES_SYNC, WM_E_INVALIDARG,
    WM_S_OK, WmProfile, WmProfileManager, WmReader, WmSample, WmStreamConfig, WmStreamKind,
    WmSyncReader, WmWriter, WmpIconResource, WmpLocState, WmpSkinDescriptor, WmvCoreState,
};

pub const COVERED_DLLS: [&str; 14] = [
    "windowscodecs.dll",
    "windowscodecsext.dll",
    "t2embed.dll",
    "fontsub.dll",
    "dcomp.dll",
    "dxva2.dll",
    "evr.dll",
    "mf.dll",
    "mfreadwrite.dll",
    "mfcore.dll",
    "wmploc.dll",
    "wmvcore.dll",
    "icm32.dll",
    "coloradapterclient.dll",
];

/// Unified facade owning all 14 Imaging, Fonts, DirectComposition, Color, and
/// Media Foundation DLL subsystems.
#[derive(Debug, Clone)]
pub struct MediaImagingFontsSuite {
    pub wic: WicImagingFactory,
    pub wic_ext: WicExtState,
    pub t2embed: T2EmbedState,
    pub fontsub: FontSubState,
    pub dcomp: DCompState,
    pub dxva2: Dxva2State,
    pub evr: EvrState,
    pub mf: MfState,
    pub mfreadwrite: MfReadWriteState,
    pub mfcore: MfCoreState,
    pub wmploc: WmpLocState,
    pub wmvcore: WmvCoreState,
    pub icm32: Icm32State,
    pub coloradapterclient: ColorAdapterClientState,
}

impl Default for MediaImagingFontsSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaImagingFontsSuite {
    pub fn new() -> Self {
        Self {
            wic: WicImagingFactory::new(),
            wic_ext: WicExtState::new(),
            t2embed: T2EmbedState::new(),
            fontsub: FontSubState::new(),
            dcomp: DCompState::new(),
            dxva2: Dxva2State::new(),
            evr: EvrState::new(),
            mf: MfState::new(),
            mfreadwrite: MfReadWriteState::new(),
            mfcore: MfCoreState::new(),
            wmploc: WmpLocState::new(),
            wmvcore: WmvCoreState::new(),
            icm32: Icm32State::new(),
            coloradapterclient: ColorAdapterClientState::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        &COVERED_DLLS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suite_covers_all_14_dlls() {
        assert_eq!(MediaImagingFontsSuite::covered_dlls().len(), 14);
        let suite = MediaImagingFontsSuite::new();
        assert_eq!(suite.wic.enumerate_codecs().len(), 12);
    }

    #[test]
    fn windowscodecs_bmp_roundtrip_convert_scale_clip() {
        let factory = WicImagingFactory::new();
        let mut bmp = WicBitmap::new(4, 4, WicPixelFormat::Rgba32).unwrap();
        bmp.set_pixel_rgba(0, 0, [255, 0, 0, 255]);
        bmp.set_pixel_rgba(3, 3, [0, 128, 255, 255]);

        // Encode and decode BMP
        let mut enc = factory.create_encoder(WicContainerFormat::Bmp).unwrap();
        enc.write_frame(bmp.clone()).unwrap();
        let bytes = enc.commit().unwrap();
        let dec = factory.create_decoder_from_bytes(&bytes).unwrap();
        assert_eq!(dec.container_format, WicContainerFormat::Bmp);
        assert_eq!(dec.get_frame_count(), 1);
        let decoded = dec.get_frame(0).unwrap();
        assert_eq!(decoded.get_pixel_rgba(0, 0), [255, 0, 0, 255]);
        assert_eq!(decoded.get_pixel_rgba(3, 3), [0, 128, 255, 255]);

        // Format convert to Gray8 and back
        let gray = factory
            .create_format_converter(WicPixelFormat::Gray8)
            .convert(decoded)
            .unwrap();
        assert_eq!(gray.format, WicPixelFormat::Gray8);
        assert!(gray.get_pixel_rgba(0, 0)[0] > 60);

        // Scale 4x4 -> 8x8
        let scaled = factory
            .create_bitmap_scaler(8, 8, WicBitmapInterpolationMode::Linear)
            .unwrap()
            .scale(decoded)
            .unwrap();
        assert_eq!((scaled.width, scaled.height), (8, 8));

        // Clip 2x2 from (2, 2)
        let clipped = factory
            .create_bitmap_clipper(WicRect {
                x: 2,
                y: 2,
                width: 2,
                height: 2,
            })
            .unwrap()
            .clip(decoded)
            .unwrap();
        assert_eq!(clipped.get_pixel_rgba(1, 1), [0, 128, 255, 255]);

        // Check other container formats encode & detect
        for fmt in [
            WicContainerFormat::Png,
            WicContainerFormat::Jpeg,
            WicContainerFormat::Gif,
            WicContainerFormat::Tiff,
            WicContainerFormat::Ico,
        ] {
            let mut e = factory.create_encoder(fmt).unwrap();
            e.write_frame(bmp.clone()).unwrap();
            let raw = e.commit().unwrap();
            let d = factory.create_decoder_from_bytes(&raw).unwrap();
            assert_eq!(d.container_format, fmt);
            assert_eq!(d.get_frame(0).unwrap().width, 4);
        }
    }

    #[test]
    fn windowscodecsext_color_transform_and_metadata() {
        let factory = WicImagingFactory::new();
        let mut ext = WicExtState::new();

        let mut bmp = WicBitmap::new(2, 2, WicPixelFormat::Rgba32).unwrap();
        bmp.set_pixel_rgba(0, 0, [200, 100, 50, 255]);

        let srgb = factory.create_color_context(WicColorSpace::Srgb);
        let adobe = factory.create_color_context(WicColorSpace::AdobeRgb);
        let tf = ext.create_color_transform(srgb, adobe, WicPixelFormat::Bgra32);
        let out = tf.transform(&bmp).unwrap();
        assert_eq!(out.format, WicPixelFormat::Bgra32);
        let px = out.get_pixel_rgba(0, 0);
        // Converting sRGB red-ish tone into wider AdobeRGB lowers R channel slightly.
        assert!(px[0] < 200 && px[0] > 150);

        let mut meta = ext.create_metadata_query_writer(WicContainerFormat::Jpeg);
        meta.set_metadata_by_name(
            "/app1/ifd/exif/{ushort=36867}",
            WicMetadataValue::String("2026:12:13 00:00:00".to_string()),
        )
        .unwrap();
        meta.set_metadata_by_name(
            "/xmp/dc:creator",
            WicMetadataValue::String("vibeOS".to_string()),
        )
        .unwrap();
        meta.set_metadata_by_name(
            "/app13/irb/8bimiptc/iptc/{str=Caption}",
            WicMetadataValue::String("Test frame".to_string()),
        )
        .unwrap();

        let reader = meta.as_reader();
        assert_eq!(reader.list_by_namespace(WicMetadataNamespace::Exif).len(), 1);
        assert_eq!(reader.list_by_namespace(WicMetadataNamespace::Xmp).len(), 1);
        assert_eq!(reader.list_by_namespace(WicMetadataNamespace::Iptc).len(), 1);
    }

    #[test]
    fn t2embed_and_fontsub_subset_merge_embed_load() {
        let mut fontsub = FontSubState::new();
        let full_sfnt = build_minimal_sfnt(&[0x0041, 0x0042, 0x0043, 0x0044]); // A, B, C, D

        let subset_a = fontsub
            .create_font_package(&full_sfnt, TTFCFP_SUBSET, TTFCFP_SUBSET_KEEP_LIST, &[0x0041, 0x0042])
            .unwrap();
        let subset_b = fontsub
            .create_font_package(&full_sfnt, TTFCFP_DELTA, TTFCFP_SUBSET_KEEP_LIST, &[0x0043, 0x0044])
            .unwrap();
        assert_eq!(fontsub.list_codepoints(&subset_a).unwrap(), vec![0x0041, 0x0042]);

        let merged = fontsub.merge_font_package(&subset_a, &subset_b).unwrap();
        assert_eq!(
            fontsub.list_codepoints(&merged).unwrap(),
            vec![0x0041, 0x0042, 0x0043, 0x0044]
        );

        let mut t2 = T2EmbedState::new();
        assert!(t2.tt_is_embedding_enabled().unwrap());
        let (eot, priv_status) = t2
            .tt_embed_font(
                "Segoe UI",
                "Regular",
                &full_sfnt,
                TTEMBED_SUBSET | TTEMBED_XORENCRYPTDATA,
                Some(&[0x0041, 0x0043]),
            )
            .unwrap();
        assert_eq!(priv_status, EMBED_EDITABLE);

        let (handle, _, status) = t2
            .tt_load_embedded_font(&eot, TTLOAD_PRIVATE, Some("Segoe UI Embedded"))
            .unwrap();
        assert_eq!(status, TTLOAD_FONT_SUBSETTED);
        let loaded = t2.get_loaded_font(handle).unwrap();
        assert_eq!(loaded.family_name, "Segoe UI Embedded");
        assert_eq!(fontsub.list_codepoints(&loaded.font_data).unwrap(), vec![0x0041, 0x0043]);

        assert_eq!(t2.tt_delete_embedded_font(handle), E_NONE);
        assert_eq!(t2.loaded_font_count(), 0);
    }

    #[test]
    fn dcomp_visual_tree_commit_and_vsync() {
        let mut dcomp = DCompState::new();
        let dev_id = dcomp.dcomposition_create_device3(0x100);
        let dev = dcomp.device_mut(dev_id).unwrap();
        assert_eq!(dev.version, DCompDeviceVersion::V3);

        let target = dev.create_target_for_hwnd(0xDEAD_BEEF, true);
        let root = dev.create_visual();
        let child = dev.create_visual();
        let surf = dev.create_surface(64, 64, 87, true).unwrap();

        dev.set_target_root(target, root).unwrap();
        dev.add_visual_child(root, child).unwrap();
        dev.set_visual_offset(root, 10.0, 20.0).unwrap();
        dev.set_visual_opacity(root, 0.5).unwrap();
        dev.set_visual_clip(root, Some(DCompRectF::new(0.0, 0.0, 100.0, 100.0)))
            .unwrap();

        dev.set_visual_offset(child, 5.0, 5.0).unwrap();
        dev.set_visual_opacity(child, 0.5).unwrap();
        dev.set_visual_clip(child, Some(DCompRectF::new(20.0, 20.0, 150.0, 80.0)))
            .unwrap();
        dev.set_visual_content(child, Some(surf)).unwrap();

        dev.surface_begin_draw(surf, None).unwrap();
        dev.surface_end_draw(surf, None).unwrap();

        assert_eq!(dev.commit(), DCOMP_S_OK);
        dev.advance_vsync(2);
        let stats = dev.get_frame_statistics();
        assert_eq!(stats.commit_count, 1);
        assert_eq!(stats.vsync_count, 2);
        assert!(stats.next_estimated_frame_time > stats.last_frame_time);

        let computed = dev.compute_visual_state(child).unwrap();
        assert!((computed.effective_opacity - 0.25).abs() < 1e-6);
        assert_eq!(computed.world_transform.transform_point(0.0, 0.0), (15.0, 25.0));
        assert_eq!(
            computed.effective_clip,
            Some(DCompRectF::new(20.0, 20.0, 100.0, 80.0))
        );
    }

    #[test]
    fn dxva2_decode_negotiation_and_ddcci() {
        let mut dxva = Dxva2State::new();
        let (mgr_id, token) = dxva.dxva2_create_direct3d_device_manager9();
        let mgr = dxva.device_managers.get_mut(&mgr_id).unwrap();
        assert_eq!(mgr.reset_device(0xD3D9, token), DXVA2_S_OK);
        let h = mgr.open_device_handle().unwrap();
        assert_eq!(mgr.lock_device(h).unwrap(), 0xD3D9);
        assert_eq!(mgr.unlock_device(h), DXVA2_S_OK);

        let svc_id = dxva.dxva2_create_video_service(0xD3D9);
        let svc = dxva.video_services.get_mut(&svc_id).unwrap();
        assert!(svc.get_decoder_device_guids().len() >= 5);
        let targets = svc.get_decoder_render_targets(DXVA2_MODE_HEVC_VLD_MAIN10).unwrap();
        assert!(targets.contains(&Dxva2SurfaceFormat::P010));

        let dec_id = svc
            .create_video_decoder(
                DXVA2_MODE_H264_E,
                Dxva2VideoDesc {
                    sample_width: 1920,
                    sample_height: 1080,
                    format: Dxva2SurfaceFormat::Nv12,
                    frame_rate_num: 60,
                    frame_rate_den: 1,
                },
            )
            .unwrap();
        let dec = svc.decoder_mut(dec_id).unwrap();
        assert_eq!(dec.begin_frame(), DXVA2_S_OK);
        assert_eq!(dec.execute(4096), DXVA2_S_OK);
        assert_eq!(dec.end_frame(), DXVA2_S_OK);
        assert_eq!(dec.frames_decoded, 1);

        let mons = dxva.get_physical_monitors_from_hmonitor(0x0001_0001);
        assert_eq!(mons.len(), 1);
        assert_eq!(dxva.set_monitor_brightness(mons[0], 85), DXVA2_S_OK);
        assert_eq!(dxva.get_monitor_brightness(mons[0]).unwrap(), (0, 85, 100));
        assert_eq!(dxva.get_vcp_feature(mons[0], VCP_BRIGHTNESS).unwrap(), (85, 100));
        assert_eq!(dxva.save_current_monitor_settings(mons[0]), DXVA2_S_OK);
    }

    #[test]
    fn media_foundation_core_session_readwrite_evr() {
        let mut mfcore = MfCoreState::new();
        assert_eq!(mfcore.create_pmp_media_session(0), Err(MF_E_PMP_NOT_AVAILABLE));

        let mut mf = MfState::new();
        let mut evr = EvrState::new();
        let mut rw = MfReadWriteState::new();

        let resolved = mf
            .mf_create_source_resolver()
            .create_object_from_url("demo.mp4")
            .unwrap();
        assert_eq!(resolved.streams.len(), 2);

        let mut topo = mf.mf_create_topology();
        let src_v = topo.add_node(
            MfTopologyNodeType::Source,
            "MP4 Video",
            Some(resolved.streams[0].clone()),
        );
        let out_v = topo.add_node(MfTopologyNodeType::Output, "EVR Sink", None);
        assert_eq!(topo.connect_output(src_v, 0, out_v, 0), MF_S_OK);

        let sess_id = mf.mf_create_media_session();
        let sess = mf.session_mut(sess_id).unwrap();
        assert_eq!(sess.set_topology(topo), MF_S_OK);
        assert_eq!(sess.active_topology.as_ref().unwrap().nodes.len(), 3); // MFT decoder inserted
        assert_eq!(sess.start(0), MF_S_OK);
        sess.clock.advance(1_000_000);
        assert_eq!(sess.clock.get_time(), 1_000_000);
        assert_eq!(sess.events.get_event().unwrap().event_type, ME_SESSION_TOPOLOGY_STATUS);
        assert_eq!(sess.events.get_event().unwrap().event_type, ME_SESSION_STARTED);

        let act_id = evr.mf_create_video_renderer_activate(0x1234);
        let renderer_id = evr.activate_renderer(act_id).unwrap();
        let reader_id = rw.mf_create_source_reader_from_url("demo.mp4").unwrap();
        let sample = rw.source_reader_mut(reader_id).unwrap().read_sample(Some(0)).unwrap();

        let renderer = evr.renderer_mut(renderer_id).unwrap();
        renderer.mixer.mix_frame();
        assert_eq!(renderer.presenter.present_sample(&sample), MF_S_OK);
        assert_eq!(renderer.presenter.presented_frames, 1);

        let writer_id = rw.mf_create_sink_writer_from_url("out.mp4").unwrap();
        let writer = rw.sink_writer_mut(writer_id).unwrap();
        let sid = writer.add_stream(MfMediaType::video(MfSubtype::H264, 1280, 720, 30));
        assert_eq!(writer.begin_writing(), MF_S_OK);
        assert_eq!(writer.write_sample(sid, sample), MF_S_OK);
        assert_eq!(writer.finalize(), MF_S_OK);
        assert!(writer.output_bytes.len() > 20);
    }

    #[test]
    fn wmploc_wmvcore_icm32_coloradapterclient() {
        // wmploc.dll
        let mut wmp = WmpLocState::new();
        assert_eq!(wmp.load_string(WMP_RES_APP_TITLE), Some("Windows Media Player"));
        wmp.register_locale_string("ja-JP", WMP_RES_PLAY, "Play (JA)");
        assert_eq!(wmp.load_string_for_locale("ja-JP", WMP_RES_PLAY), Some("Play (JA)"));
        assert_eq!(wmp.load_string_for_locale("ja-JP", WMP_RES_STOP), Some("Stop"));
        assert!(wmp.find_icon(10).is_some());
        assert!(wmp.get_skin("corporate").is_some());

        // wmvcore.dll
        let mut wmv = WmvCoreState::new();
        let prof = wmv.profile_manager.load_profile_by_id("WMP_V9_720P_AV").unwrap();
        assert_eq!(prof.streams.len(), 2);

        let wid = wmv.wm_create_writer();
        let writer = wmv.writers.get_mut(&wid).unwrap();
        assert_eq!(writer.set_profile(prof.clone()), WM_S_OK);
        assert_eq!(writer.set_output_filename("clip.wmv"), WM_S_OK);
        assert_eq!(writer.begin_writing(), WM_S_OK);
        assert_eq!(
            writer.write_sample(WmSample {
                stream_number: 2,
                sample_time_100ns: 0,
                duration_100ns: 333_333,
                flags: 1,
                data: vec![1, 2, 3, 4],
            }),
            WM_S_OK
        );
        assert_eq!(writer.end_writing(), WM_S_OK);
        assert!(writer.asf_bytes.starts_with(&ASF_HEADER_OBJECT_GUID));

        let srid = wmv.wm_create_sync_reader();
        let sr = wmv.sync_readers.get_mut(&srid).unwrap();
        sr.open(
            "clip.wmv",
            prof,
            vec![WmSample {
                stream_number: 1,
                sample_time_100ns: 0,
                duration_100ns: 200_000,
                flags: 1,
                data: vec![9, 8, 7],
            }],
        );
        assert_eq!(sr.get_next_sample(1).unwrap().data, vec![9, 8, 7]);
        assert_eq!(sr.get_next_sample(1), Err(NS_E_NO_MORE_SAMPLES));

        // icm32.dll
        let mut icm = Icm32State::new();
        assert_eq!(icm.cm_get_info(CMM_WIN_VERSION), 0x0004_0000);
        let h_tf = icm.cm_create_transform_ext(
            IccProfileKind::AdobeRgb1998,
            IccProfileKind::Srgb,
            INTENT_PERCEPTUAL,
            0,
        );
        // Pure green in AdobeRGB is outside sRGB gamut.
        let check = icm.cm_check_colors(h_tf, &[[128, 128, 128], [0, 255, 0]]).unwrap();
        assert_eq!(check[0], 0);
        assert!(check[1] > 0);

        let translated = icm
            .cm_translate_rgbs(
                h_tf,
                &[200, 100, 50],
                IcmBitmapFormat::Rgb24,
                IcmBitmapFormat::Bgra32,
            )
            .unwrap();
        assert_eq!(translated.len(), 4);
        assert_eq!(translated[3], 255);
        assert!(icm.cm_delete_transform(h_tf));

        // coloradapterclient.dll
        let mut cac = ColorAdapterClientState::new();
        let mon = DisplayAdapterKey {
            adapter_luid_low: 1,
            adapter_luid_high: 0,
            target_id: 100,
        };
        assert_eq!(
            cac.color_profile_get_display_default(
                ColorProfileScope::User,
                mon,
                ColorProfileType::Icc,
                ColorProfileSubtype::StandardRgb,
            ),
            "sRGB Color Space Profile.icm"
        );
        assert_eq!(
            cac.color_profile_add_display_association(
                ColorProfileScope::User,
                "AdobeRGB1998.icc",
                mon,
                true,
                ColorProfileType::Icc,
                ColorProfileSubtype::WideColorGamut,
            ),
            COLOR_S_OK
        );
        assert_eq!(
            cac.color_profile_get_display_default(
                ColorProfileScope::User,
                mon,
                ColorProfileType::Icc,
                ColorProfileSubtype::WideColorGamut,
            ),
            "AdobeRGB1998.icc"
        );
    }
}
