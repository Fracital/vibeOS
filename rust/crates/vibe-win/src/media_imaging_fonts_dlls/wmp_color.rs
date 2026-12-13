//! `wmploc.dll` (Windows Media Player localized resource and skin string/icon
//! table), `wmvcore.dll` (`WMCreateReader`, `WMCreateSyncReader`,
//! `WMCreateWriter`, `WMCreateProfileManager`, ASF/WMV/WMA stream profiles),
//! `icm32.dll` (`CMCheckColors`, `CMTranslateRGBs`, `CMCreateTransformExt`,
//! `CMGetInfo`, ICC sRGB/AdobeRGB color profile transforms), and
//! `coloradapterclient.dll` (`ColorProfileGetDisplayDefault`,
//! `ColorProfileAddDisplayAssociation`, per-monitor ICC profile mapping).

use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// wmploc.dll: Localized resource strings, icons, and skin metadata
// ---------------------------------------------------------------------------

pub const WMP_RES_APP_TITLE: u32 = 100;
pub const WMP_RES_PLAY: u32 = 101;
pub const WMP_RES_PAUSE: u32 = 102;
pub const WMP_RES_STOP: u32 = 103;
pub const WMP_RES_NEXT: u32 = 104;
pub const WMP_RES_PREVIOUS: u32 = 105;
pub const WMP_RES_MUTE: u32 = 106;
pub const WMP_RES_SHUFFLE: u32 = 107;
pub const WMP_RES_REPEAT: u32 = 108;
pub const WMP_RES_NOW_PLAYING: u32 = 200;
pub const WMP_RES_LIBRARY: u32 = 201;
pub const WMP_RES_PLAYLISTS: u32 = 202;
pub const WMP_RES_BURN: u32 = 203;
pub const WMP_RES_SYNC: u32 = 204;
pub const WMP_RES_ERR_CODEC_MISSING: u32 = 500;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmpIconResource {
    pub id: u32,
    pub name: String,
    pub width: u16,
    pub height: u16,
    pub category: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmpSkinDescriptor {
    pub id: String,
    pub display_name: String,
    pub author: String,
    pub default_width: u32,
    pub default_height: u32,
    pub supports_visualizer: bool,
}

#[derive(Debug, Clone)]
pub struct WmpLocState {
    pub default_locale: String,
    strings: BTreeMap<(String, u32), String>,
    icons: BTreeMap<u32, WmpIconResource>,
    skins: BTreeMap<String, WmpSkinDescriptor>,
}

impl Default for WmpLocState {
    fn default() -> Self {
        Self::new()
    }
}

impl WmpLocState {
    pub fn new() -> Self {
        let mut strings = BTreeMap::new();
        let en = "en-US";
        let defaults = [
            (WMP_RES_APP_TITLE, "Windows Media Player"),
            (WMP_RES_PLAY, "Play"),
            (WMP_RES_PAUSE, "Pause"),
            (WMP_RES_STOP, "Stop"),
            (WMP_RES_NEXT, "Next"),
            (WMP_RES_PREVIOUS, "Previous"),
            (WMP_RES_MUTE, "Mute"),
            (WMP_RES_SHUFFLE, "Turn shuffle on"),
            (WMP_RES_REPEAT, "Turn repeat on"),
            (WMP_RES_NOW_PLAYING, "Now Playing"),
            (WMP_RES_LIBRARY, "Library"),
            (WMP_RES_PLAYLISTS, "Playlists"),
            (WMP_RES_BURN, "Burn"),
            (WMP_RES_SYNC, "Sync"),
            (
                WMP_RES_ERR_CODEC_MISSING,
                "Windows Media Player cannot play the file. The required codec is not installed.",
            ),
        ];
        for (id, text) in defaults {
            strings.insert((en.to_string(), id), text.to_string());
        }

        let mut icons = BTreeMap::new();
        for (id, name, w, h, cat) in [
            (10, "IDI_WMP_MAIN", 48, 48, "app"),
            (11, "IDI_WMP_AUDIO", 32, 32, "media"),
            (12, "IDI_WMP_VIDEO", 32, 32, "media"),
            (13, "IDI_WMP_PLAYLIST", 32, 32, "library"),
            (20, "IDB_TRANSPORT_PLAY", 24, 24, "transport"),
            (21, "IDB_TRANSPORT_PAUSE", 24, 24, "transport"),
            (22, "IDB_TRANSPORT_STOP", 24, 24, "transport"),
        ] {
            icons.insert(
                id,
                WmpIconResource {
                    id,
                    name: name.to_string(),
                    width: w,
                    height: h,
                    category: cat.to_string(),
                },
            );
        }

        let mut skins = BTreeMap::new();
        for skin in [
            WmpSkinDescriptor {
                id: "corporate".to_string(),
                display_name: "Corporate".to_string(),
                author: "Microsoft".to_string(),
                default_width: 480,
                default_height: 320,
                supports_visualizer: true,
            },
            WmpSkinDescriptor {
                id: "revert".to_string(),
                display_name: "Revert".to_string(),
                author: "Microsoft".to_string(),
                default_width: 360,
                default_height: 240,
                supports_visualizer: true,
            },
        ] {
            skins.insert(skin.id.clone(), skin);
        }

        Self {
            default_locale: en.to_string(),
            strings,
            icons,
            skins,
        }
    }

    pub fn load_string(&self, res_id: u32) -> Option<&str> {
        self.load_string_for_locale(&self.default_locale, res_id)
    }

    pub fn load_string_for_locale(&self, locale: &str, res_id: u32) -> Option<&str> {
        self.strings
            .get(&(locale.to_string(), res_id))
            .or_else(|| self.strings.get(&(self.default_locale.clone(), res_id)))
            .map(String::as_str)
    }

    pub fn register_locale_string(&mut self, locale: &str, res_id: u32, text: impl Into<String>) {
        self.strings
            .insert((locale.to_string(), res_id), text.into());
    }

    pub fn find_icon(&self, icon_id: u32) -> Option<&WmpIconResource> {
        self.icons.get(&icon_id)
    }

    pub fn get_skin(&self, skin_id: &str) -> Option<&WmpSkinDescriptor> {
        self.skins.get(skin_id)
    }

    pub fn list_skins(&self) -> Vec<&WmpSkinDescriptor> {
        self.skins.values().collect()
    }
}

// ---------------------------------------------------------------------------
// wmvcore.dll: WMCreateReader, WMCreateSyncReader, WMCreateWriter, ProfileMgr
// ---------------------------------------------------------------------------

pub const WM_S_OK: i32 = 0;
pub const WM_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const NS_E_NO_MORE_SAMPLES: i32 = -1072886833; // 0xC00D0BCF
pub const NS_E_INVALID_REQUEST: i32 = -1072889813; // 0xC00D002B
pub const NS_E_PROFILE_NOT_FOUND: i32 = -1072886820; // 0xC00D0BDC

// ASF Header Object GUID (16 bytes): 75B22630-668E-11CF-A6D9-00AA0062CE6C
pub const ASF_HEADER_OBJECT_GUID: [u8; 16] = [
    0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WmStreamKind {
    AudioWma,
    AudioPcm,
    VideoWmv,
    VideoVc1,
    Script,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmStreamConfig {
    pub stream_number: u16,
    pub stream_name: String,
    pub kind: WmStreamKind,
    pub bitrate_bps: u32,
    pub buffer_window_ms: u32,
    pub width: u32,
    pub height: u32,
    pub sample_rate: u32,
    pub channels: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub streams: Vec<WmStreamConfig>,
}

impl WmProfile {
    pub fn total_bitrate_bps(&self) -> u32 {
        self.streams.iter().map(|s| s.bitrate_bps).sum()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmSample {
    pub stream_number: u16,
    pub sample_time_100ns: u64,
    pub duration_100ns: u64,
    pub flags: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct WmProfileManager {
    pub system_profiles: Vec<WmProfile>,
    pub saved_profiles: BTreeMap<String, WmProfile>,
}

impl Default for WmProfileManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WmProfileManager {
    pub fn new() -> Self {
        let system_profiles = vec![
            WmProfile {
                id: "WMP_V8_128K_AUDIO".to_string(),
                name: "Windows Media Audio 9 (128 kbps, 44 kHz, stereo)".to_string(),
                description: "CD-quality WMA stereo stream".to_string(),
                streams: vec![WmStreamConfig {
                    stream_number: 1,
                    stream_name: "Audio".to_string(),
                    kind: WmStreamKind::AudioWma,
                    bitrate_bps: 128_000,
                    buffer_window_ms: 3000,
                    width: 0,
                    height: 0,
                    sample_rate: 44_100,
                    channels: 2,
                }],
            },
            WmProfile {
                id: "WMP_V9_720P_AV".to_string(),
                name: "Windows Media Video 9 HD 720p + WMA".to_string(),
                description: "1280x720 WMV9 + 192 kbps WMA".to_string(),
                streams: vec![
                    WmStreamConfig {
                        stream_number: 1,
                        stream_name: "Audio".to_string(),
                        kind: WmStreamKind::AudioWma,
                        bitrate_bps: 192_000,
                        buffer_window_ms: 3000,
                        width: 0,
                        height: 0,
                        sample_rate: 48_000,
                        channels: 2,
                    },
                    WmStreamConfig {
                        stream_number: 2,
                        stream_name: "Video".to_string(),
                        kind: WmStreamKind::VideoWmv,
                        bitrate_bps: 2_500_000,
                        buffer_window_ms: 5000,
                        width: 1280,
                        height: 720,
                        sample_rate: 0,
                        channels: 0,
                    },
                ],
            },
        ];
        Self {
            system_profiles,
            saved_profiles: BTreeMap::new(),
        }
    }

    pub fn create_empty_profile(&self, id: &str, name: &str) -> WmProfile {
        WmProfile {
            id: id.to_string(),
            name: name.to_string(),
            description: String::new(),
            streams: Vec::new(),
        }
    }

    pub fn get_system_profile_count(&self) -> usize {
        self.system_profiles.len()
    }

    pub fn load_system_profile(&self, index: usize) -> Result<WmProfile, i32> {
        self.system_profiles
            .get(index)
            .cloned()
            .ok_or(NS_E_PROFILE_NOT_FOUND)
    }

    pub fn load_profile_by_id(&self, id: &str) -> Result<WmProfile, i32> {
        if let Some(p) = self.saved_profiles.get(id) {
            return Ok(p.clone());
        }
        self.system_profiles
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or(NS_E_PROFILE_NOT_FOUND)
    }

    pub fn save_profile(&mut self, profile: WmProfile) {
        self.saved_profiles.insert(profile.id.clone(), profile);
    }
}

#[derive(Debug, Clone)]
pub struct WmReader {
    pub id: u64,
    pub url: String,
    pub started: bool,
    pub paused: bool,
    pub position_100ns: u64,
    pub profile: Option<WmProfile>,
    pub delivered_samples: Vec<WmSample>,
}

impl WmReader {
    pub fn open(&mut self, url: &str, profile: WmProfile) -> i32 {
        self.url = url.to_string();
        self.profile = Some(profile);
        WM_S_OK
    }

    pub fn start(&mut self, start_time_100ns: u64) -> i32 {
        self.started = true;
        self.paused = false;
        self.position_100ns = start_time_100ns;
        WM_S_OK
    }

    pub fn pause(&mut self) -> i32 {
        if !self.started {
            return NS_E_INVALID_REQUEST;
        }
        self.paused = true;
        WM_S_OK
    }

    pub fn stop(&mut self) -> i32 {
        self.started = false;
        self.paused = false;
        self.position_100ns = 0;
        WM_S_OK
    }
}

#[derive(Debug, Clone)]
pub struct WmSyncReader {
    pub id: u64,
    pub filename: String,
    pub profile: Option<WmProfile>,
    pub range_start_100ns: u64,
    pub range_duration_100ns: u64,
    samples: VecDeque<WmSample>,
}

impl WmSyncReader {
    pub fn open(&mut self, filename: &str, profile: WmProfile, samples: Vec<WmSample>) -> i32 {
        self.filename = filename.to_string();
        self.profile = Some(profile);
        self.samples = samples.into();
        WM_S_OK
    }

    pub fn set_range(&mut self, start_100ns: u64, duration_100ns: u64) -> i32 {
        self.range_start_100ns = start_100ns;
        self.range_duration_100ns = duration_100ns;
        WM_S_OK
    }

    pub fn get_next_sample(&mut self, stream_number: u16) -> Result<WmSample, i32> {
        if stream_number == 0 {
            return self.samples.pop_front().ok_or(NS_E_NO_MORE_SAMPLES);
        }
        let pos = self
            .samples
            .iter()
            .position(|s| s.stream_number == stream_number)
            .ok_or(NS_E_NO_MORE_SAMPLES)?;
        Ok(self.samples.remove(pos).unwrap())
    }
}

#[derive(Debug, Clone)]
pub struct WmWriter {
    pub id: u64,
    pub output_filename: String,
    pub profile: Option<WmProfile>,
    pub writing: bool,
    pub ended: bool,
    pub samples_written: Vec<WmSample>,
    pub asf_bytes: Vec<u8>,
}

impl WmWriter {
    pub fn set_profile(&mut self, profile: WmProfile) -> i32 {
        self.profile = Some(profile);
        WM_S_OK
    }

    pub fn set_output_filename(&mut self, filename: &str) -> i32 {
        if filename.is_empty() {
            return WM_E_INVALIDARG;
        }
        self.output_filename = filename.to_string();
        WM_S_OK
    }

    pub fn begin_writing(&mut self) -> i32 {
        if self.profile.is_none() || self.ended {
            return NS_E_INVALID_REQUEST;
        }
        self.writing = true;
        self.asf_bytes.clear();
        // ASF Header Object GUID + 8-byte header size placeholder + 4-byte object count + reserved
        self.asf_bytes.extend_from_slice(&ASF_HEADER_OBJECT_GUID);
        self.asf_bytes.extend_from_slice(&30u64.to_le_bytes());
        self.asf_bytes.extend_from_slice(&1u32.to_le_bytes());
        self.asf_bytes.extend_from_slice(&[0x01, 0x02]);
        WM_S_OK
    }

    pub fn write_sample(&mut self, sample: WmSample) -> i32 {
        if !self.writing {
            return NS_E_INVALID_REQUEST;
        }
        self.asf_bytes
            .extend_from_slice(&sample.stream_number.to_le_bytes());
        self.asf_bytes
            .extend_from_slice(&sample.sample_time_100ns.to_le_bytes());
        self.asf_bytes
            .extend_from_slice(&(sample.data.len() as u32).to_le_bytes());
        self.asf_bytes.extend_from_slice(&sample.data);
        self.samples_written.push(sample);
        WM_S_OK
    }

    pub fn end_writing(&mut self) -> i32 {
        if !self.writing {
            return NS_E_INVALID_REQUEST;
        }
        self.writing = false;
        self.ended = true;
        WM_S_OK
    }
}

#[derive(Debug, Clone)]
pub struct WmvCoreState {
    pub profile_manager: WmProfileManager,
    pub readers: BTreeMap<u64, WmReader>,
    pub sync_readers: BTreeMap<u64, WmSyncReader>,
    pub writers: BTreeMap<u64, WmWriter>,
    next_id: u64,
}

impl Default for WmvCoreState {
    fn default() -> Self {
        Self::new()
    }
}

impl WmvCoreState {
    pub fn new() -> Self {
        Self {
            profile_manager: WmProfileManager::new(),
            readers: BTreeMap::new(),
            sync_readers: BTreeMap::new(),
            writers: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn wm_create_profile_manager(&self) -> WmProfileManager {
        self.profile_manager.clone()
    }

    pub fn wm_create_reader(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.readers.insert(
            id,
            WmReader {
                id,
                url: String::new(),
                started: false,
                paused: false,
                position_100ns: 0,
                profile: None,
                delivered_samples: Vec::new(),
            },
        );
        id
    }

    pub fn wm_create_sync_reader(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.sync_readers.insert(
            id,
            WmSyncReader {
                id,
                filename: String::new(),
                profile: None,
                range_start_100ns: 0,
                range_duration_100ns: 0,
                samples: VecDeque::new(),
            },
        );
        id
    }

    pub fn wm_create_writer(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.writers.insert(
            id,
            WmWriter {
                id,
                output_filename: String::new(),
                profile: None,
                writing: false,
                ended: false,
                samples_written: Vec::new(),
                asf_bytes: Vec::new(),
            },
        );
        id
    }
}

// ---------------------------------------------------------------------------
// icm32.dll: CMGetInfo, CMCreateTransformExt, CMTranslateRGBs, CMCheckColors
// ---------------------------------------------------------------------------

pub const CMM_WIN_VERSION: u32 = 0;
pub const CMM_IDENT: u32 = 1;
pub const CMM_DRIVER_VERSION: u32 = 2;
pub const CMM_DLL_VERSION: u32 = 3;
pub const CMM_VERSION: u32 = 4;
pub const CMM_DESCRIPTION: u32 = 5;
pub const CMM_LOGOICON: u32 = 6;

pub const INTENT_PERCEPTUAL: u32 = 0;
pub const INTENT_RELATIVE_COLORIMETRIC: u32 = 1;
pub const INTENT_SATURATION: u32 = 2;
pub const INTENT_ABSOLUTE_COLORIMETRIC: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IccProfileKind {
    Srgb,
    AdobeRgb1998,
    DisplayP3,
    GrayGamma22,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IcmBitmapFormat {
    Rgb24,
    Bgr24,
    Rgba32,
    Bgra32,
}

impl IcmBitmapFormat {
    pub fn stride_bpp(self) -> usize {
        match self {
            Self::Rgb24 | Self::Bgr24 => 3,
            Self::Rgba32 | Self::Bgra32 => 4,
        }
    }
}

#[derive(Debug, Clone)]
pub struct IcmTransform {
    pub handle: u64,
    pub src_profile: IccProfileKind,
    pub dst_profile: IccProfileKind,
    pub intent: u32,
    pub flags: u32,
}

#[derive(Debug, Clone)]
pub struct Icm32State {
    transforms: BTreeMap<u64, IcmTransform>,
    next_handle: u64,
}

impl Default for Icm32State {
    fn default() -> Self {
        Self::new()
    }
}

impl Icm32State {
    pub fn new() -> Self {
        Self {
            transforms: BTreeMap::new(),
            next_handle: 1,
        }
    }

    pub fn cm_get_info(&self, info_id: u32) -> u32 {
        match info_id {
            CMM_WIN_VERSION => 0x0004_0000,
            CMM_IDENT => u32::from_be_bytes(*b"Win "),
            CMM_DRIVER_VERSION | CMM_DLL_VERSION => 0x0001_0000,
            CMM_VERSION => 0x0005_0000,
            CMM_DESCRIPTION | CMM_LOGOICON => 1,
            _ => 0,
        }
    }

    pub fn cm_create_transform_ext(
        &mut self,
        src_profile: IccProfileKind,
        dst_profile: IccProfileKind,
        intent: u32,
        flags: u32,
    ) -> u64 {
        let handle = self.next_handle;
        self.next_handle += 1;
        self.transforms.insert(
            handle,
            IcmTransform {
                handle,
                src_profile,
                dst_profile,
                intent,
                flags,
            },
        );
        handle
    }

    pub fn cm_delete_transform(&mut self, handle: u64) -> bool {
        self.transforms.remove(&handle).is_some()
    }

    /// `CMTranslateRGBs`: converts RGB/BGR/RGBA/BGRA pixel buffers between ICC profiles.
    pub fn cm_translate_rgbs(
        &self,
        handle: u64,
        src_pixels: &[u8],
        src_fmt: IcmBitmapFormat,
        dst_fmt: IcmBitmapFormat,
    ) -> Option<Vec<u8>> {
        let tf = self.transforms.get(&handle)?;
        let sbpp = src_fmt.stride_bpp();
        if src_pixels.len() % sbpp != 0 {
            return None;
        }
        let count = src_pixels.len() / sbpp;
        let dbpp = dst_fmt.stride_bpp();
        let mut out = vec![0u8; count * dbpp];
        for i in 0..count {
            let s = i * sbpp;
            let (r, g, b, a) = match src_fmt {
                IcmBitmapFormat::Rgb24 => (src_pixels[s], src_pixels[s + 1], src_pixels[s + 2], 255),
                IcmBitmapFormat::Bgr24 => (src_pixels[s + 2], src_pixels[s + 1], src_pixels[s], 255),
                IcmBitmapFormat::Rgba32 => {
                    (src_pixels[s], src_pixels[s + 1], src_pixels[s + 2], src_pixels[s + 3])
                }
                IcmBitmapFormat::Bgra32 => {
                    (src_pixels[s + 2], src_pixels[s + 1], src_pixels[s], src_pixels[s + 3])
                }
            };
            let (nr, ng, nb) = icc_convert_rgb(r, g, b, tf.src_profile, tf.dst_profile);
            let d = i * dbpp;
            match dst_fmt {
                IcmBitmapFormat::Rgb24 => {
                    out[d] = nr;
                    out[d + 1] = ng;
                    out[d + 2] = nb;
                }
                IcmBitmapFormat::Bgr24 => {
                    out[d] = nb;
                    out[d + 1] = ng;
                    out[d + 2] = nr;
                }
                IcmBitmapFormat::Rgba32 => {
                    out[d] = nr;
                    out[d + 1] = ng;
                    out[d + 2] = nb;
                    out[d + 3] = a;
                }
                IcmBitmapFormat::Bgra32 => {
                    out[d] = nb;
                    out[d + 1] = ng;
                    out[d + 2] = nr;
                    out[d + 3] = a;
                }
            }
        }
        Some(out)
    }

    /// `CMCheckColors`: returns per-color gamut check result (0 = in gamut, 1..=255 = out-of-gamut distance).
    pub fn cm_check_colors(&self, handle: u64, colors: &[[u8; 3]]) -> Option<Vec<u8>> {
        let tf = self.transforms.get(&handle)?;
        let mut results = Vec::with_capacity(colors.len());
        for &[r, g, b] in colors {
            let xyz = icc_to_xyz(r, g, b, tf.src_profile);
            let lin = xyz_to_linear_rgb(xyz, tf.dst_profile);
            let mut max_over = 0.0f64;
            for c in lin {
                if c < 0.0 {
                    max_over = max_over.max(-c);
                } else if c > 1.0 {
                    max_over = max_over.max(c - 1.0);
                }
            }
            if max_over <= 1e-4 {
                results.push(0);
            } else {
                let scaled = (max_over * 255.0).ceil().clamp(1.0, 255.0) as u8;
                results.push(scaled);
            }
        }
        Some(results)
    }
}

fn srgb_decode(v: f64) -> f64 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn srgb_encode(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn icc_to_xyz(r: u8, g: u8, b: u8, profile: IccProfileKind) -> [f64; 3] {
    let (rf, gf, bf) = (r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0);
    let (rl, gl, bl) = match profile {
        IccProfileKind::Srgb | IccProfileKind::DisplayP3 => {
            (srgb_decode(rf), srgb_decode(gf), srgb_decode(bf))
        }
        IccProfileKind::AdobeRgb1998 => (rf.powf(2.19921875), gf.powf(2.19921875), bf.powf(2.19921875)),
        IccProfileKind::GrayGamma22 => {
            let y = (0.2126 * rf + 0.7152 * gf + 0.0722 * bf).powf(2.2);
            (y, y, y)
        }
    };
    let m = match profile {
        IccProfileKind::Srgb | IccProfileKind::GrayGamma22 => [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ],
        IccProfileKind::AdobeRgb1998 => [
            [0.5767309, 0.1855540, 0.1881852],
            [0.2973769, 0.6273491, 0.0752741],
            [0.0270343, 0.0706872, 0.9911085],
        ],
        IccProfileKind::DisplayP3 => [
            [0.4865709, 0.2656677, 0.1982173],
            [0.2289746, 0.6917385, 0.0792869],
            [0.0000000, 0.0451134, 1.0439444],
        ],
    };
    [
        m[0][0] * rl + m[0][1] * gl + m[0][2] * bl,
        m[1][0] * rl + m[1][1] * gl + m[1][2] * bl,
        m[2][0] * rl + m[2][1] * gl + m[2][2] * bl,
    ]
}

fn xyz_to_linear_rgb(xyz: [f64; 3], profile: IccProfileKind) -> [f64; 3] {
    if profile == IccProfileKind::GrayGamma22 {
        return [xyz[1], xyz[1], xyz[1]];
    }
    let inv = match profile {
        IccProfileKind::Srgb | IccProfileKind::GrayGamma22 => [
            [3.2404542, -1.5371385, -0.4985314],
            [-0.9692660, 1.8760108, 0.0415560],
            [0.0556434, -0.2040259, 1.0572252],
        ],
        IccProfileKind::AdobeRgb1998 => [
            [2.0413690, -0.5649464, -0.3446944],
            [-0.9692660, 1.8760108, 0.0415560],
            [0.0134474, -0.1183897, 1.0154096],
        ],
        IccProfileKind::DisplayP3 => [
            [2.4934969, -0.9313836, -0.4027108],
            [-0.8294890, 1.7626641, 0.0236247],
            [0.0358458, -0.0761724, 0.9568845],
        ],
    };
    [
        inv[0][0] * xyz[0] + inv[0][1] * xyz[1] + inv[0][2] * xyz[2],
        inv[1][0] * xyz[0] + inv[1][1] * xyz[1] + inv[1][2] * xyz[2],
        inv[2][0] * xyz[0] + inv[2][1] * xyz[1] + inv[2][2] * xyz[2],
    ]
}

fn icc_convert_rgb(
    r: u8,
    g: u8,
    b: u8,
    src: IccProfileKind,
    dst: IccProfileKind,
) -> (u8, u8, u8) {
    if src == dst {
        return (r, g, b);
    }
    let xyz = icc_to_xyz(r, g, b, src);
    let lin = xyz_to_linear_rgb(xyz, dst);
    let enc = |v: f64| -> u8 {
        let c = match dst {
            IccProfileKind::Srgb | IccProfileKind::DisplayP3 => srgb_encode(v),
            IccProfileKind::AdobeRgb1998 => v.clamp(0.0, 1.0).powf(1.0 / 2.19921875),
            IccProfileKind::GrayGamma22 => v.clamp(0.0, 1.0).powf(1.0 / 2.2),
        };
        (c * 255.0).round().clamp(0.0, 255.0) as u8
    };
    (enc(lin[0]), enc(lin[1]), enc(lin[2]))
}

// ---------------------------------------------------------------------------
// coloradapterclient.dll: Per-monitor ICC profile mapping
// ---------------------------------------------------------------------------

pub const COLOR_S_OK: i32 = 0;
pub const COLOR_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const COLOR_E_NOTFOUND: i32 = -2147023728; // 0x80070490

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct DisplayAdapterKey {
    pub adapter_luid_low: u32,
    pub adapter_luid_high: i32,
    pub target_id: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ColorProfileScope {
    System,
    User,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ColorProfileType {
    Icc,
    Dmp,
    Camp,
    Gmmp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ColorProfileSubtype {
    None,
    StandardRgb,
    WideColorGamut,
    Hdr,
}

#[derive(Debug, Clone, Default)]
pub struct DisplayProfileAssociation {
    pub profiles: Vec<String>,
    pub default_profile: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ColorAdapterClientState {
    pub default_fallback_profile: String,
    user_scope_enabled: BTreeMap<DisplayAdapterKey, bool>,
    associations: BTreeMap<(DisplayAdapterKey, ColorProfileScope, ColorProfileType, ColorProfileSubtype), DisplayProfileAssociation>,
}

impl Default for ColorAdapterClientState {
    fn default() -> Self {
        Self::new()
    }
}

impl ColorAdapterClientState {
    pub fn new() -> Self {
        Self {
            default_fallback_profile: "sRGB Color Space Profile.icm".to_string(),
            user_scope_enabled: BTreeMap::new(),
            associations: BTreeMap::new(),
        }
    }

    pub fn color_profile_add_display_association(
        &mut self,
        scope: ColorProfileScope,
        profile_name: &str,
        display: DisplayAdapterKey,
        set_as_default: bool,
        profile_type: ColorProfileType,
        subtype: ColorProfileSubtype,
    ) -> i32 {
        if profile_name.is_empty() {
            return COLOR_E_INVALIDARG;
        }
        let entry = self
            .associations
            .entry((display, scope, profile_type, subtype))
            .or_default();
        if !entry.profiles.iter().any(|p| p.eq_ignore_ascii_case(profile_name)) {
            entry.profiles.push(profile_name.to_string());
        }
        if set_as_default || entry.default_profile.is_none() {
            entry.default_profile = Some(profile_name.to_string());
        }
        COLOR_S_OK
    }

    pub fn color_profile_remove_display_association(
        &mut self,
        scope: ColorProfileScope,
        profile_name: &str,
        display: DisplayAdapterKey,
        profile_type: ColorProfileType,
        subtype: ColorProfileSubtype,
    ) -> i32 {
        let Some(entry) = self
            .associations
            .get_mut(&(display, scope, profile_type, subtype))
        else {
            return COLOR_E_NOTFOUND;
        };
        let before = entry.profiles.len();
        entry
            .profiles
            .retain(|p| !p.eq_ignore_ascii_case(profile_name));
        if entry.profiles.len() == before {
            return COLOR_E_NOTFOUND;
        }
        if entry
            .default_profile
            .as_deref()
            .map_or(false, |d| d.eq_ignore_ascii_case(profile_name))
        {
            entry.default_profile = entry.profiles.first().cloned();
        }
        COLOR_S_OK
    }

    pub fn color_profile_get_display_default(
        &self,
        scope: ColorProfileScope,
        display: DisplayAdapterKey,
        profile_type: ColorProfileType,
        subtype: ColorProfileSubtype,
    ) -> String {
        if let Some(entry) = self
            .associations
            .get(&(display, scope, profile_type, subtype))
        {
            if let Some(def) = &entry.default_profile {
                return def.clone();
            }
        }
        if scope == ColorProfileScope::User {
            if let Some(entry) =
                self.associations
                    .get(&(display, ColorProfileScope::System, profile_type, subtype))
            {
                if let Some(def) = &entry.default_profile {
                    return def.clone();
                }
            }
        }
        self.default_fallback_profile.clone()
    }

    pub fn color_profile_get_display_list(
        &self,
        scope: ColorProfileScope,
        display: DisplayAdapterKey,
        profile_type: ColorProfileType,
        subtype: ColorProfileSubtype,
    ) -> Vec<String> {
        self.associations
            .get(&(display, scope, profile_type, subtype))
            .map(|e| e.profiles.clone())
            .unwrap_or_default()
    }

    pub fn color_profile_set_display_user_scope(
        &mut self,
        display: DisplayAdapterKey,
        use_per_user: bool,
    ) -> i32 {
        self.user_scope_enabled.insert(display, use_per_user);
        COLOR_S_OK
    }

    pub fn color_profile_get_display_user_scope(&self, display: DisplayAdapterKey) -> bool {
        *self.user_scope_enabled.get(&display).unwrap_or(&false)
    }
}
