//! Native Linux loader and `vibe-win` integration for the reconstructed C11
//! Roblox client subsystems (`libclient_decomp.so`, built from
//! `/home/dev/src/holyWisp/src/client_decomp/`).
//!
//! Exposes all 59 C11 subsystem exports (VoiceChatService, AudioGraph,
//! RakNet/WebTransport, DataModel, and TaskScheduler) to `vibe-win` guests by:
//! 1. Loading `libclient_decomp.so` via POSIX `dlopen`/`dlsym` on Linux.
//! 2. Registering `"rbx_client_decomp.dll"` (and alias `"client_decomp.dll"`)
//!    in [`crate::pe_native_loader::NativeModuleLinker`] with live native symbol
//!    addresses so PE32+ guests (`RobloxPlayerBeta.exe`) resolve them via
//!    `LdrLoadDll` / `LdrGetProcedureAddress`.
//! 3. Registering x64 HLE thunks in [`crate::runtime::hle::HleDispatcher`].

#[cfg(any(target_os = "linux", test))]
use std::ffi::{CStr, CString};
use std::ffi::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::pe_native_loader::NativeModuleLinker;
use crate::runtime::hle::{CallingConvention, HleArch, HleDispatcher};

pub const DEFAULT_CLIENT_DECOMP_SO_PATHS: &[&str] = &[
    "/home/dev/.cache/vibeos-client-decomp/libclient_decomp.so",
    "/usr/local/lib/libclient_decomp.so",
    "./libclient_decomp.so",
];

pub const RBX_VC_MAX_PARTICIPANTS: usize = 64;
pub const RBX_VC_MAX_TRACK_NAME: usize = 64;
pub const RBX_VC_MAX_SESSION_ID: usize = 64;
pub const RBX_AUDIO_MAX_NODES: usize = 64;
pub const RBX_AUDIO_MAX_WIRES: usize = 128;
pub const RBX_DM_MAX_FLAGS: usize = 64;
pub const RBX_DM_MAX_SERVICES: usize = 32;
pub const RBX_DM_NAME_MAX: usize = 64;
pub const RBX_DM_STR_MAX: usize = 64;
pub const RBX_SCHED_MAX_JOBS: usize = 32;
pub const RBX_SCHED_NAME_MAX: usize = 48;

pub const RBX_OK: c_int = 0;
pub const RBX_ERR_INVALID: c_int = -1;
pub const RBX_ERR_FULL: c_int = -2;
pub const RBX_ERR_NOT_FOUND: c_int = -3;
pub const RBX_ERR_STATE: c_int = -4;
pub const RBX_ERR_BUFFER: c_int = -5;
pub const RBX_ERR_UNSUPPORTED: c_int = -6;

pub const RBX_VC_STATE_IDLE: c_int = 0;
pub const RBX_VC_STATE_CONNECTING: c_int = 1;
pub const RBX_VC_STATE_JOINED: c_int = 2;
pub const RBX_VC_STATE_RECONNECTING: c_int = 3;
pub const RBX_VC_STATE_LEAVING: c_int = 4;
pub const RBX_VC_STATE_ERROR: c_int = 5;

pub const RBX_VC_ROLLOFF_INVERSE: c_int = 0;
pub const RBX_VC_ROLLOFF_LINEAR: c_int = 1;
pub const RBX_VC_ROLLOFF_EXPONENTIAL: c_int = 2;

pub const RBX_AUDIO_NODE_NONE: c_int = 0;
pub const RBX_AUDIO_NODE_DEVICE_INPUT: c_int = 1;
pub const RBX_AUDIO_NODE_EMITTER: c_int = 2;
pub const RBX_AUDIO_NODE_LISTENER: c_int = 3;
pub const RBX_AUDIO_NODE_DEVICE_OUTPUT: c_int = 4;

pub const RBX_TRANSPORT_RAKNET: c_int = 0;
pub const RBX_TRANSPORT_WEBTRANSPORT: c_int = 1;

pub const RBX_NET_DISCONNECTED: c_int = 0;
pub const RBX_NET_HANDSHAKING: c_int = 1;
pub const RBX_NET_CONNECTED: c_int = 2;
pub const RBX_NET_CLOSING: c_int = 3;

pub const RBX_NET_UNRELIABLE: c_int = 0;
pub const RBX_NET_UNRELIABLE_SEQUENCED: c_int = 1;
pub const RBX_NET_RELIABLE: c_int = 2;
pub const RBX_NET_RELIABLE_ORDERED: c_int = 3;

pub const RBX_FLAG_FFLAG: c_int = 0;
pub const RBX_FLAG_DFFLAG: c_int = 1;
pub const RBX_FLAG_FINT: c_int = 2;
pub const RBX_FLAG_DFINT: c_int = 3;
pub const RBX_FLAG_FSTRING: c_int = 4;

/// All 59 C11 function symbols exported by `libclient_decomp.so`.
pub const CLIENT_DECOMP_EXPORTS: [&str; 59] = [
    "rbx_client_is_wasm_target",
    "rbx_client_is_desktop_target",
    "rbx_vc_init",
    "rbx_vc_begin_join",
    "rbx_vc_complete_join",
    "rbx_vc_trigger_reconnect",
    "rbx_vc_leave",
    "rbx_vc_get_state",
    "rbx_vc_set_local_muted",
    "rbx_vc_set_local_deafened",
    "rbx_vc_update_spatial_gains",
    "rbx_vc_compute_attenuation",
    "rbx_vc_set_listener_position",
    "rbx_vc_set_rolloff",
    "rbx_vc_add_participant",
    "rbx_vc_remove_participant",
    "rbx_vc_unmap_sfu_track",
    "rbx_vc_find_participant",
    "rbx_vc_set_participant_position",
    "rbx_vc_set_participant_muted",
    "rbx_vc_set_participant_local_muted",
    "rbx_vc_set_participant_volume",
    "rbx_vc_map_sfu_track",
    "rbx_vc_find_user_by_sfu_track",
    "rbx_opus_pack_toc",
    "rbx_opus_parse_toc",
    "rbx_vc_ingest_opus_packet",
    "rbx_audio_graph_init",
    "rbx_audio_graph_add_node",
    "rbx_audio_graph_remove_node",
    "rbx_audio_graph_get_node",
    "rbx_audio_graph_connect",
    "rbx_audio_graph_disconnect",
    "rbx_audio_compute_stereo_pan",
    "rbx_audio_graph_step",
    "rbx_net_default_transport",
    "rbx_net_init",
    "rbx_net_select_transport",
    "rbx_net_connect",
    "rbx_net_complete_handshake",
    "rbx_net_disconnect",
    "rbx_net_encode_packet",
    "rbx_net_decode_packet",
    "rbx_net_wt_grant_credit",
    "rbx_net_wt_consume_credit",
    "rbx_dm_init",
    "rbx_dm_register_flag",
    "rbx_dm_set_flag_bool",
    "rbx_dm_get_flag_bool",
    "rbx_dm_set_flag_int",
    "rbx_dm_get_flag_int",
    "rbx_dm_get_flag_string",
    "rbx_dm_register_service",
    "rbx_dm_get_service",
    "rbx_scheduler_init",
    "rbx_scheduler_add_job",
    "rbx_scheduler_set_job_enabled",
    "rbx_scheduler_remove_job",
    "rbx_scheduler_step",
];

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxVec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxOpusPacketHeader {
    pub toc: u8,
    pub config: u8,
    pub stereo: u8,
    pub frame_code: u8,
    pub seq: u16,
    pub timestamp: u32,
    pub ssrc: u32,
    pub payload_len: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct RbxVcSfuTrack {
    pub active: u8,
    pub track_id: u32,
    pub track_name: [c_char; RBX_VC_MAX_TRACK_NAME],
    pub user_id: u64,
    pub ssrc: u32,
}

impl Default for RbxVcSfuTrack {
    fn default() -> Self {
        Self {
            active: 0,
            track_id: 0,
            track_name: [0; RBX_VC_MAX_TRACK_NAME],
            user_id: 0,
            ssrc: 0,
        }
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxVcParticipant {
    pub active: u8,
    pub user_id: u64,
    pub position: RbxVec3,
    pub volume: f32,
    pub attenuation: f32,
    pub effective_gain: f32,
    pub muted: u8,
    pub local_muted: u8,
    pub speaking: u8,
    pub has_sfu_track: u8,
    pub sfu_track_id: u32,
    pub last_ssrc: u32,
    pub last_seq: u16,
    pub has_seq: u8,
    pub packets_received: u32,
    pub packets_lost: u32,
    pub bytes_received: u32,
}

#[repr(C)]
#[derive(Clone)]
pub struct RbxVoiceChatService {
    pub state: c_int,
    pub backend: c_int,
    pub rolloff_mode: c_int,
    pub local_user_id: u64,
    pub session_id: [c_char; RBX_VC_MAX_SESSION_ID],
    pub local_muted: u8,
    pub local_deafened: u8,
    pub voice_enabled: u8,
    pub listener_position: RbxVec3,
    pub min_distance: f32,
    pub max_distance: f32,
    pub rolloff_factor: f32,
    pub reconnect_attempts: u32,
    pub max_reconnect_attempts: u32,
    pub reconnect_backoff_ms: u32,
    pub calling_queue_size: u32,
    pub participant_count: u32,
    pub participants: [RbxVcParticipant; RBX_VC_MAX_PARTICIPANTS],
    pub sfu_tracks: [RbxVcSfuTrack; RBX_VC_MAX_PARTICIPANTS],
}

impl Default for RbxVoiceChatService {
    fn default() -> Self {
        Self {
            state: 0,
            backend: 0,
            rolloff_mode: 0,
            local_user_id: 0,
            session_id: [0; RBX_VC_MAX_SESSION_ID],
            local_muted: 0,
            local_deafened: 0,
            voice_enabled: 0,
            listener_position: RbxVec3::default(),
            min_distance: 0.0,
            max_distance: 0.0,
            rolloff_factor: 0.0,
            reconnect_attempts: 0,
            max_reconnect_attempts: 0,
            reconnect_backoff_ms: 0,
            calling_queue_size: 0,
            participant_count: 0,
            participants: [RbxVcParticipant::default(); RBX_VC_MAX_PARTICIPANTS],
            sfu_tracks: [RbxVcSfuTrack::default(); RBX_VC_MAX_PARTICIPANTS],
        }
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxAudioNode {
    pub active: u8,
    pub id: u32,
    pub node_type: c_int,
    pub muted: u8,
    pub gain: f32,
    pub level_in: f32,
    pub out_left: f32,
    pub out_right: f32,
    pub position: RbxVec3,
    pub forward: RbxVec3,
    pub up: RbxVec3,
    pub min_distance: f32,
    pub max_distance: f32,
    pub rolloff_factor: f32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxAudioWire {
    pub active: u8,
    pub src_id: u32,
    pub dst_id: u32,
    pub gain: f32,
}

#[repr(C)]
#[derive(Clone)]
pub struct RbxAudioGraph {
    pub next_node_id: u32,
    pub nodes: [RbxAudioNode; RBX_AUDIO_MAX_NODES],
    pub wires: [RbxAudioWire; RBX_AUDIO_MAX_WIRES],
}

impl Default for RbxAudioGraph {
    fn default() -> Self {
        Self {
            next_node_id: 0,
            nodes: [RbxAudioNode::default(); RBX_AUDIO_MAX_NODES],
            wires: [RbxAudioWire::default(); RBX_AUDIO_MAX_WIRES],
        }
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxNetPacketHeader {
    pub packet_id: u8,
    pub reliability: u8,
    pub flags: u16,
    pub seq: u32,
    pub ack_seq: u32,
    pub payload_len: u16,
    pub checksum: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct RbxRaknetClient {
    pub transport: c_int,
    pub state: c_int,
    pub remote_ip_v4: u32,
    pub remote_port: u16,
    pub next_tx_seq: u32,
    pub last_rx_seq: u32,
    pub rtt_ms: u32,
    pub packets_sent: u32,
    pub packets_received: u32,
    pub bytes_sent: u32,
    pub bytes_received: u32,
    pub wt_receive_credit: u32,
    pub wt_datagrams_dropped: u32,
    pub quic_close_reason: u32,
    pub raknet_routing_enabled: u8,
    pub wt_receive_credit_fix: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RbxFlagEntry {
    pub active: u8,
    pub kind: c_int,
    pub name: [c_char; RBX_DM_NAME_MAX],
    pub int_val: i32,
    pub str_val: [c_char; RBX_DM_STR_MAX],
}

impl Default for RbxFlagEntry {
    fn default() -> Self {
        Self {
            active: 0,
            kind: 0,
            name: [0; RBX_DM_NAME_MAX],
            int_val: 0,
            str_val: [0; RBX_DM_STR_MAX],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RbxServiceEntry {
    pub active: u8,
    pub name: [c_char; RBX_DM_NAME_MAX],
    pub instance_ptr: *mut c_void,
}

impl Default for RbxServiceEntry {
    fn default() -> Self {
        Self {
            active: 0,
            name: [0; RBX_DM_NAME_MAX],
            instance_ptr: std::ptr::null_mut(),
        }
    }
}

#[repr(C)]
#[derive(Clone)]
pub struct RbxDataModel {
    pub place_id: u64,
    pub game_id: u64,
    pub tick_count: u64,
    pub workspace_time: f64,
    pub loaded: u8,
    pub flags: [RbxFlagEntry; RBX_DM_MAX_FLAGS],
    pub services: [RbxServiceEntry; RBX_DM_MAX_SERVICES],
}

impl Default for RbxDataModel {
    fn default() -> Self {
        Self {
            place_id: 0,
            game_id: 0,
            tick_count: 0,
            workspace_time: 0.0,
            loaded: 0,
            flags: [RbxFlagEntry::default(); RBX_DM_MAX_FLAGS],
            services: [RbxServiceEntry::default(); RBX_DM_MAX_SERVICES],
        }
    }
}

pub type RbxJobFn = Option<unsafe extern "C" fn(*mut c_void, f64)>;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RbxSchedJob {
    pub active: u8,
    pub enabled: u8,
    pub priority: i32,
    pub interval: f64,
    pub accum_dt: f64,
    pub last_dt: f64,
    pub run_count: u64,
    pub name: [c_char; RBX_SCHED_NAME_MAX],
    pub fn_ptr: RbxJobFn,
    pub ctx: *mut c_void,
}

impl Default for RbxSchedJob {
    fn default() -> Self {
        Self {
            active: 0,
            enabled: 0,
            priority: 0,
            interval: 0.0,
            accum_dt: 0.0,
            last_dt: 0.0,
            run_count: 0,
            name: [0; RBX_SCHED_NAME_MAX],
            fn_ptr: None,
            ctx: std::ptr::null_mut(),
        }
    }
}

#[repr(C)]
#[derive(Clone)]
pub struct RbxTaskScheduler {
    pub frame_index: u64,
    pub total_time: f64,
    pub target_dt: f64,
    pub job_count: u32,
    pub jobs: [RbxSchedJob; RBX_SCHED_MAX_JOBS],
}

impl Default for RbxTaskScheduler {
    fn default() -> Self {
        Self {
            frame_index: 0,
            total_time: 0.0,
            target_dt: 0.0,
            job_count: 0,
            jobs: [RbxSchedJob::default(); RBX_SCHED_MAX_JOBS],
        }
    }
}

#[cfg(target_os = "linux")]
const RTLD_NOW: c_int = 2;

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn dlclose(handle: *mut c_void) -> c_int;
    fn dlerror() -> *const c_char;
}

/// Typed function table for all 59 C11 exports in `libclient_decomp.so`.
#[derive(Clone, Copy)]
pub struct ClientDecompApi {
    pub rbx_client_is_wasm_target: unsafe extern "C" fn() -> c_int,
    pub rbx_client_is_desktop_target: unsafe extern "C" fn() -> c_int,
    pub rbx_vc_init: unsafe extern "C" fn(*mut RbxVoiceChatService, u64),
    pub rbx_vc_begin_join: unsafe extern "C" fn(*mut RbxVoiceChatService, *const c_char) -> c_int,
    pub rbx_vc_complete_join: unsafe extern "C" fn(*mut RbxVoiceChatService) -> c_int,
    pub rbx_vc_trigger_reconnect: unsafe extern "C" fn(*mut RbxVoiceChatService) -> c_int,
    pub rbx_vc_leave: unsafe extern "C" fn(*mut RbxVoiceChatService) -> c_int,
    pub rbx_vc_get_state: unsafe extern "C" fn(*const RbxVoiceChatService) -> c_int,
    pub rbx_vc_set_local_muted: unsafe extern "C" fn(*mut RbxVoiceChatService, u8),
    pub rbx_vc_set_local_deafened: unsafe extern "C" fn(*mut RbxVoiceChatService, u8),
    pub rbx_vc_update_spatial_gains: unsafe extern "C" fn(*mut RbxVoiceChatService),
    pub rbx_vc_compute_attenuation: unsafe extern "C" fn(c_int, f32, f32, f32, f32) -> f32,
    pub rbx_vc_set_listener_position: unsafe extern "C" fn(*mut RbxVoiceChatService, f32, f32, f32),
    pub rbx_vc_set_rolloff: unsafe extern "C" fn(*mut RbxVoiceChatService, c_int, f32, f32, f32),
    pub rbx_vc_add_participant: unsafe extern "C" fn(*mut RbxVoiceChatService, u64) -> c_int,
    pub rbx_vc_remove_participant: unsafe extern "C" fn(*mut RbxVoiceChatService, u64) -> c_int,
    pub rbx_vc_unmap_sfu_track: unsafe extern "C" fn(*mut RbxVoiceChatService, u32) -> c_int,
    pub rbx_vc_find_participant:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64) -> *mut RbxVcParticipant,
    pub rbx_vc_set_participant_position:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, f32, f32, f32) -> c_int,
    pub rbx_vc_set_participant_muted:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, u8) -> c_int,
    pub rbx_vc_set_participant_local_muted:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, u8) -> c_int,
    pub rbx_vc_set_participant_volume:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, f32) -> c_int,
    pub rbx_vc_map_sfu_track:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, u32, *const c_char, u32) -> c_int,
    pub rbx_vc_find_user_by_sfu_track: unsafe extern "C" fn(*const RbxVoiceChatService, u32) -> u64,
    pub rbx_opus_pack_toc: unsafe extern "C" fn(u8, u8, u8) -> u8,
    pub rbx_opus_parse_toc: unsafe extern "C" fn(u8, *mut u8, *mut u8, *mut u8),
    pub rbx_vc_ingest_opus_packet:
        unsafe extern "C" fn(*mut RbxVoiceChatService, u64, *const RbxOpusPacketHeader) -> c_int,
    pub rbx_audio_graph_init: unsafe extern "C" fn(*mut RbxAudioGraph),
    pub rbx_audio_graph_add_node: unsafe extern "C" fn(*mut RbxAudioGraph, c_int) -> u32,
    pub rbx_audio_graph_remove_node: unsafe extern "C" fn(*mut RbxAudioGraph, u32) -> c_int,
    pub rbx_audio_graph_get_node:
        unsafe extern "C" fn(*mut RbxAudioGraph, u32) -> *mut RbxAudioNode,
    pub rbx_audio_graph_connect: unsafe extern "C" fn(*mut RbxAudioGraph, u32, u32, f32) -> c_int,
    pub rbx_audio_graph_disconnect: unsafe extern "C" fn(*mut RbxAudioGraph, u32, u32) -> c_int,
    pub rbx_audio_compute_stereo_pan: unsafe extern "C" fn(
        RbxVec3,
        RbxVec3,
        RbxVec3,
        RbxVec3,
        f32,
        f32,
        f32,
        *mut f32,
        *mut f32,
    ),
    pub rbx_audio_graph_step: unsafe extern "C" fn(*mut RbxAudioGraph),
    pub rbx_net_default_transport: unsafe extern "C" fn() -> c_int,
    pub rbx_net_init: unsafe extern "C" fn(*mut RbxRaknetClient),
    pub rbx_net_select_transport: unsafe extern "C" fn(*mut RbxRaknetClient, c_int) -> c_int,
    pub rbx_net_connect: unsafe extern "C" fn(*mut RbxRaknetClient, u32, u16) -> c_int,
    pub rbx_net_complete_handshake: unsafe extern "C" fn(*mut RbxRaknetClient, u32) -> c_int,
    pub rbx_net_disconnect: unsafe extern "C" fn(*mut RbxRaknetClient, u32) -> c_int,
    pub rbx_net_encode_packet: unsafe extern "C" fn(
        *mut RbxRaknetClient,
        u8,
        c_int,
        *const u8,
        u16,
        *mut u8,
        usize,
        *mut usize,
    ) -> c_int,
    pub rbx_net_decode_packet: unsafe extern "C" fn(
        *mut RbxRaknetClient,
        *const u8,
        usize,
        *mut RbxNetPacketHeader,
        *mut *const u8,
    ) -> c_int,
    pub rbx_net_wt_grant_credit: unsafe extern "C" fn(*mut RbxRaknetClient, u32),
    pub rbx_net_wt_consume_credit: unsafe extern "C" fn(*mut RbxRaknetClient, u32) -> c_int,
    pub rbx_dm_init: unsafe extern "C" fn(*mut RbxDataModel, u64, u64),
    pub rbx_dm_register_flag:
        unsafe extern "C" fn(*mut RbxDataModel, c_int, *const c_char, i32, *const c_char) -> c_int,
    pub rbx_dm_set_flag_bool: unsafe extern "C" fn(*mut RbxDataModel, *const c_char, c_int) -> c_int,
    pub rbx_dm_get_flag_bool:
        unsafe extern "C" fn(*const RbxDataModel, *const c_char, c_int) -> c_int,
    pub rbx_dm_set_flag_int: unsafe extern "C" fn(*mut RbxDataModel, *const c_char, i32) -> c_int,
    pub rbx_dm_get_flag_int: unsafe extern "C" fn(*const RbxDataModel, *const c_char, i32) -> i32,
    pub rbx_dm_get_flag_string:
        unsafe extern "C" fn(*const RbxDataModel, *const c_char, *const c_char) -> *const c_char,
    pub rbx_dm_register_service:
        unsafe extern "C" fn(*mut RbxDataModel, *const c_char, *mut c_void) -> c_int,
    pub rbx_dm_get_service: unsafe extern "C" fn(*const RbxDataModel, *const c_char) -> *mut c_void,
    pub rbx_scheduler_init: unsafe extern "C" fn(*mut RbxTaskScheduler, f64),
    pub rbx_scheduler_add_job: unsafe extern "C" fn(
        *mut RbxTaskScheduler,
        *const c_char,
        i32,
        f64,
        RbxJobFn,
        *mut c_void,
    ) -> c_int,
    pub rbx_scheduler_set_job_enabled:
        unsafe extern "C" fn(*mut RbxTaskScheduler, *const c_char, u8) -> c_int,
    pub rbx_scheduler_remove_job: unsafe extern "C" fn(*mut RbxTaskScheduler, *const c_char) -> c_int,
    pub rbx_scheduler_step: unsafe extern "C" fn(*mut RbxTaskScheduler, f64) -> u32,
}

/// Owns a `dlopen` handle to `libclient_decomp.so` and all resolved native entry points.
pub struct ClientDecompNativeLib {
    // dlopen handle kept alive until Drop closes it on Linux.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    handle: *mut c_void,
    path: PathBuf,
    api: ClientDecompApi,
    symbols: Vec<(&'static str, u64)>,
}

// Function pointers resolved from an immutable loaded ELF shared object are safe to share.
unsafe impl Send for ClientDecompNativeLib {}
unsafe impl Sync for ClientDecompNativeLib {}

impl Drop for ClientDecompNativeLib {
    fn drop(&mut self) {
        #[cfg(target_os = "linux")]
        if !self.handle.is_null() {
            unsafe {
                dlclose(self.handle);
            }
            self.handle = std::ptr::null_mut();
        }
    }
}

impl ClientDecompNativeLib {
    /// Resolves the default path for `libclient_decomp.so`.
    pub fn discover_path(explicit: Option<&Path>) -> Result<PathBuf, String> {
        if let Some(p) = explicit {
            if p.exists() {
                return Ok(p.to_path_buf());
            }
            return Err(format!("explicit client_decomp .so not found: {}", p.display()));
        }
        if let Ok(env_path) = std::env::var("VIBEOS_CLIENT_DECOMP_SO") {
            let p = PathBuf::from(&env_path);
            if p.exists() {
                return Ok(p);
            }
        }
        for candidate in DEFAULT_CLIENT_DECOMP_SO_PATHS {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return Ok(p);
            }
        }
        Err("libclient_decomp.so not found (set VIBEOS_CLIENT_DECOMP_SO or build into /home/dev/.cache/vibeos-client-decomp/libclient_decomp.so)".to_string())
    }

    /// Loads `libclient_decomp.so` via `dlopen(RTLD_NOW)` and resolves all 59 C11 exports.
    #[cfg(target_os = "linux")]
    pub fn load(explicit: Option<&Path>) -> Result<Self, String> {
        let path = Self::discover_path(explicit)?;
        let c_path = CString::new(path.to_string_lossy().as_bytes())
            .map_err(|_| "invalid NUL byte in library path".to_string())?;
        let handle = unsafe { dlopen(c_path.as_ptr(), RTLD_NOW) };
        if handle.is_null() {
            let err = unsafe {
                let ptr = dlerror();
                if ptr.is_null() {
                    "unknown dlopen error".to_string()
                } else {
                    CStr::from_ptr(ptr).to_string_lossy().into_owned()
                }
            };
            return Err(format!("dlopen({}) failed: {err}", path.display()));
        }

        let mut symbols = Vec::with_capacity(CLIENT_DECOMP_EXPORTS.len());
        let mut resolve = |name: &'static str| -> Result<*mut c_void, String> {
            let c_name = CString::new(name).map_err(|_| format!("invalid symbol {name}"))?;
            let ptr = unsafe { dlsym(handle, c_name.as_ptr()) };
            if ptr.is_null() {
                unsafe {
                    dlclose(handle);
                }
                return Err(format!(
                    "dlsym({name}) failed in {}",
                    path.display()
                ));
            }
            symbols.push((name, ptr as usize as u64));
            Ok(ptr)
        };

        macro_rules! sym {
            ($name:ident) => {{
                let p = resolve(stringify!($name))?;
                unsafe { std::mem::transmute(p) }
            }};
        }

        let api = ClientDecompApi {
            rbx_client_is_wasm_target: sym!(rbx_client_is_wasm_target),
            rbx_client_is_desktop_target: sym!(rbx_client_is_desktop_target),
            rbx_vc_init: sym!(rbx_vc_init),
            rbx_vc_begin_join: sym!(rbx_vc_begin_join),
            rbx_vc_complete_join: sym!(rbx_vc_complete_join),
            rbx_vc_trigger_reconnect: sym!(rbx_vc_trigger_reconnect),
            rbx_vc_leave: sym!(rbx_vc_leave),
            rbx_vc_get_state: sym!(rbx_vc_get_state),
            rbx_vc_set_local_muted: sym!(rbx_vc_set_local_muted),
            rbx_vc_set_local_deafened: sym!(rbx_vc_set_local_deafened),
            rbx_vc_update_spatial_gains: sym!(rbx_vc_update_spatial_gains),
            rbx_vc_compute_attenuation: sym!(rbx_vc_compute_attenuation),
            rbx_vc_set_listener_position: sym!(rbx_vc_set_listener_position),
            rbx_vc_set_rolloff: sym!(rbx_vc_set_rolloff),
            rbx_vc_add_participant: sym!(rbx_vc_add_participant),
            rbx_vc_remove_participant: sym!(rbx_vc_remove_participant),
            rbx_vc_unmap_sfu_track: sym!(rbx_vc_unmap_sfu_track),
            rbx_vc_find_participant: sym!(rbx_vc_find_participant),
            rbx_vc_set_participant_position: sym!(rbx_vc_set_participant_position),
            rbx_vc_set_participant_muted: sym!(rbx_vc_set_participant_muted),
            rbx_vc_set_participant_local_muted: sym!(rbx_vc_set_participant_local_muted),
            rbx_vc_set_participant_volume: sym!(rbx_vc_set_participant_volume),
            rbx_vc_map_sfu_track: sym!(rbx_vc_map_sfu_track),
            rbx_vc_find_user_by_sfu_track: sym!(rbx_vc_find_user_by_sfu_track),
            rbx_opus_pack_toc: sym!(rbx_opus_pack_toc),
            rbx_opus_parse_toc: sym!(rbx_opus_parse_toc),
            rbx_vc_ingest_opus_packet: sym!(rbx_vc_ingest_opus_packet),
            rbx_audio_graph_init: sym!(rbx_audio_graph_init),
            rbx_audio_graph_add_node: sym!(rbx_audio_graph_add_node),
            rbx_audio_graph_remove_node: sym!(rbx_audio_graph_remove_node),
            rbx_audio_graph_get_node: sym!(rbx_audio_graph_get_node),
            rbx_audio_graph_connect: sym!(rbx_audio_graph_connect),
            rbx_audio_graph_disconnect: sym!(rbx_audio_graph_disconnect),
            rbx_audio_compute_stereo_pan: sym!(rbx_audio_compute_stereo_pan),
            rbx_audio_graph_step: sym!(rbx_audio_graph_step),
            rbx_net_default_transport: sym!(rbx_net_default_transport),
            rbx_net_init: sym!(rbx_net_init),
            rbx_net_select_transport: sym!(rbx_net_select_transport),
            rbx_net_connect: sym!(rbx_net_connect),
            rbx_net_complete_handshake: sym!(rbx_net_complete_handshake),
            rbx_net_disconnect: sym!(rbx_net_disconnect),
            rbx_net_encode_packet: sym!(rbx_net_encode_packet),
            rbx_net_decode_packet: sym!(rbx_net_decode_packet),
            rbx_net_wt_grant_credit: sym!(rbx_net_wt_grant_credit),
            rbx_net_wt_consume_credit: sym!(rbx_net_wt_consume_credit),
            rbx_dm_init: sym!(rbx_dm_init),
            rbx_dm_register_flag: sym!(rbx_dm_register_flag),
            rbx_dm_set_flag_bool: sym!(rbx_dm_set_flag_bool),
            rbx_dm_get_flag_bool: sym!(rbx_dm_get_flag_bool),
            rbx_dm_set_flag_int: sym!(rbx_dm_set_flag_int),
            rbx_dm_get_flag_int: sym!(rbx_dm_get_flag_int),
            rbx_dm_get_flag_string: sym!(rbx_dm_get_flag_string),
            rbx_dm_register_service: sym!(rbx_dm_register_service),
            rbx_dm_get_service: sym!(rbx_dm_get_service),
            rbx_scheduler_init: sym!(rbx_scheduler_init),
            rbx_scheduler_add_job: sym!(rbx_scheduler_add_job),
            rbx_scheduler_set_job_enabled: sym!(rbx_scheduler_set_job_enabled),
            rbx_scheduler_remove_job: sym!(rbx_scheduler_remove_job),
            rbx_scheduler_step: sym!(rbx_scheduler_step),
        };

        Ok(Self {
            handle,
            path,
            api,
            symbols,
        })
    }

    #[cfg(not(target_os = "linux"))]
    pub fn load(_explicit: Option<&Path>) -> Result<Self, String> {
        Err("ClientDecompNativeLib requires native Linux dlopen".to_string())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn api(&self) -> &ClientDecompApi {
        &self.api
    }

    pub fn symbols(&self) -> &[(&'static str, u64)] {
        &self.symbols
    }

    pub fn is_desktop_target(&self) -> bool {
        unsafe { (self.api.rbx_client_is_desktop_target)() != 0 }
    }

    pub fn is_wasm_target(&self) -> bool {
        unsafe { (self.api.rbx_client_is_wasm_target)() != 0 }
    }

    /// Registers `rbx_client_decomp.dll` and alias `client_decomp.dll` into
    /// `vibe-win`'s `NativeModuleLinker` so PE32+ guests (`RobloxPlayerBeta.exe`)
    /// resolve all 59 native symbols via `LdrLoadDll` / `LdrGetProcedureAddress`.
    pub fn register_with_linker(&self, linker: &mut NativeModuleLinker) -> u64 {
        let base = linker.register_host_dll("rbx_client_decomp.dll");
        linker.register_host_dll("client_decomp.dll");
        for (idx, &(name, addr)) in self.symbols.iter().enumerate() {
            let ord = Some((idx + 1) as u16);
            linker.register_host_export("rbx_client_decomp.dll", name, ord, addr);
            linker.register_host_export("client_decomp.dll", name, ord, addr);
        }
        base
    }

    /// Registers all 59 native symbols as x64 HLE thunks in `HleDispatcher`.
    pub fn register_with_hle_dispatcher(&self, dispatcher: &mut HleDispatcher) -> Vec<u64> {
        let mut addrs = Vec::with_capacity(self.symbols.len());
        for &(name, _native_addr) in self.symbols.iter() {
            if let Ok(thunk_va) = dispatcher.register_export(
                HleArch::X64,
                "rbx_client_decomp.dll",
                name,
                CallingConvention::Win64,
                4,
            ) {
                addrs.push(thunk_va);
            }
        }
        addrs
    }
}

/// Live native client session holding all five reconstructed Roblox client subsystems.
pub struct RobloxClientNativeSession {
    lib: Arc<ClientDecompNativeLib>,
    pub voice: Box<RbxVoiceChatService>,
    pub audio: Box<RbxAudioGraph>,
    pub net: Box<RbxRaknetClient>,
    pub data_model: Box<RbxDataModel>,
    pub scheduler: Box<RbxTaskScheduler>,
}

impl RobloxClientNativeSession {
    pub fn new(
        lib: Arc<ClientDecompNativeLib>,
        local_user_id: u64,
        place_id: u64,
        game_id: u64,
        target_fps: f64,
    ) -> Self {
        let mut voice = Box::new(RbxVoiceChatService::default());
        let mut audio = Box::new(RbxAudioGraph::default());
        let mut net = Box::new(RbxRaknetClient::default());
        let mut data_model = Box::new(RbxDataModel::default());
        let mut scheduler = Box::new(RbxTaskScheduler::default());

        let api = lib.api();
        unsafe {
            (api.rbx_vc_init)(voice.as_mut(), local_user_id);
            (api.rbx_audio_graph_init)(audio.as_mut());
            (api.rbx_net_init)(net.as_mut());
            (api.rbx_dm_init)(data_model.as_mut(), place_id, game_id);
            (api.rbx_scheduler_init)(scheduler.as_mut(), target_fps);
        }

        Self {
            lib,
            voice,
            audio,
            net,
            data_model,
            scheduler,
        }
    }

    pub fn lib(&self) -> &ClientDecompNativeLib {
        &self.lib
    }

    pub fn step_frame(&mut self, dt: f64) -> u32 {
        let api = self.lib.api();
        unsafe {
            (api.rbx_vc_update_spatial_gains)(self.voice.as_mut());
            (api.rbx_audio_graph_step)(self.audio.as_mut());
            (api.rbx_scheduler_step)(self.scheduler.as_mut(), dt)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, size_of};
    use std::sync::atomic::{AtomicU64, Ordering};

    use crate::pe_native_loader::{ProcLookup, parse_dos_header, parse_pe_image};

    #[test]
    fn abi_struct_layouts_match_c11() {
        assert_eq!((size_of::<RbxVec3>(), align_of::<RbxVec3>()), (12, 4));
        assert_eq!(
            (
                size_of::<RbxOpusPacketHeader>(),
                align_of::<RbxOpusPacketHeader>()
            ),
            (20, 4)
        );
        assert_eq!(
            (size_of::<RbxVcSfuTrack>(), align_of::<RbxVcSfuTrack>()),
            (88, 8)
        );
        assert_eq!(
            (
                size_of::<RbxVcParticipant>(),
                align_of::<RbxVcParticipant>()
            ),
            (72, 8)
        );
        assert_eq!(
            (
                size_of::<RbxVoiceChatService>(),
                align_of::<RbxVoiceChatService>()
            ),
            (10376, 8)
        );
        assert_eq!(
            (size_of::<RbxAudioNode>(), align_of::<RbxAudioNode>()),
            (80, 4)
        );
        assert_eq!(
            (size_of::<RbxAudioWire>(), align_of::<RbxAudioWire>()),
            (16, 4)
        );
        assert_eq!(
            (size_of::<RbxAudioGraph>(), align_of::<RbxAudioGraph>()),
            (7172, 4)
        );
        assert_eq!(
            (
                size_of::<RbxNetPacketHeader>(),
                align_of::<RbxNetPacketHeader>()
            ),
            (16, 4)
        );
        assert_eq!(
            (size_of::<RbxRaknetClient>(), align_of::<RbxRaknetClient>()),
            (60, 4)
        );
        assert_eq!(
            (size_of::<RbxFlagEntry>(), align_of::<RbxFlagEntry>()),
            (140, 4)
        );
        assert_eq!(
            (size_of::<RbxServiceEntry>(), align_of::<RbxServiceEntry>()),
            (80, 8)
        );
        assert_eq!(
            (size_of::<RbxDataModel>(), align_of::<RbxDataModel>()),
            (11560, 8)
        );
        assert_eq!(
            (size_of::<RbxSchedJob>(), align_of::<RbxSchedJob>()),
            (104, 8)
        );
        assert_eq!(
            (
                size_of::<RbxTaskScheduler>(),
                align_of::<RbxTaskScheduler>()
            ),
            (3360, 8)
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn loads_native_so_and_wires_into_linker_and_hle() {
        let lib = ClientDecompNativeLib::load(None)
            .expect("libclient_decomp.so must be built and loadable on Linux");
        assert_eq!(lib.symbols().len(), 59);
        assert!(lib.is_desktop_target());
        assert!(!lib.is_wasm_target());

        let mut linker = NativeModuleLinker::with_vibe_win_defaults();
        let mod_handle = lib.register_with_linker(&mut linker);
        assert_ne!(mod_handle, 0);

        for &(name, expected_addr) in lib.symbols() {
            let resolved = linker
                .ldr_get_procedure_address(mod_handle, ProcLookup::ByName(name))
                .unwrap_or_else(|e| panic!("failed to resolve {name}: {e}"));
            assert_eq!(resolved, expected_addr);
        }

        let mut hle = HleDispatcher::new();
        let thunks = lib.register_with_hle_dispatcher(&mut hle);
        assert_eq!(thunks.len(), 59);
    }

    #[cfg(target_os = "linux")]
    unsafe extern "C" fn test_job_cb(ctx: *mut c_void, _dt: f64) {
        if !ctx.is_null() {
            let counter = unsafe { &*(ctx as *const AtomicU64) };
            counter.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn executes_all_five_client_subsystems_natively() {
        let lib = Arc::new(ClientDecompNativeLib::load(None).expect("load libclient_decomp.so"));
        let mut sess = RobloxClientNativeSession::new(lib.clone(), 1001, 1818, 42, 60.0);
        let api = lib.api();

        // 1. VoiceChatService
        let sess_id = CString::new("sess-native-01").unwrap();
        let track_name = CString::new("voice/2002/mic").unwrap();
        unsafe {
            assert_eq!((api.rbx_vc_begin_join)(sess.voice.as_mut(), sess_id.as_ptr()), RBX_OK);
            assert_eq!((api.rbx_vc_complete_join)(sess.voice.as_mut()), RBX_OK);
            assert_eq!((api.rbx_vc_get_state)(sess.voice.as_ref()), RBX_VC_STATE_JOINED);
            assert_eq!((api.rbx_vc_add_participant)(sess.voice.as_mut(), 2002), RBX_OK);
            assert_eq!(
                (api.rbx_vc_map_sfu_track)(
                    sess.voice.as_mut(),
                    2002,
                    7,
                    track_name.as_ptr(),
                    0xCAFE_BABE
                ),
                RBX_OK
            );
            assert_eq!(
                (api.rbx_vc_find_user_by_sfu_track)(sess.voice.as_ref(), 7),
                2002
            );
            (api.rbx_vc_set_listener_position)(sess.voice.as_mut(), 0.0, 0.0, 0.0);
            (api.rbx_vc_set_rolloff)(sess.voice.as_mut(), RBX_VC_ROLLOFF_INVERSE, 10.0, 100.0, 1.0);
            assert_eq!(
                (api.rbx_vc_set_participant_position)(sess.voice.as_mut(), 2002, 20.0, 0.0, 0.0),
                RBX_OK
            );
            let p = (api.rbx_vc_find_participant)(sess.voice.as_mut(), 2002);
            assert!(!p.is_null());
            assert!(((*p).effective_gain - 0.5).abs() < 0.01);

            let toc = (api.rbx_opus_pack_toc)(18, 1, 0);
            let hdr = RbxOpusPacketHeader {
                toc,
                seq: 10,
                ssrc: 0xCAFE_BABE,
                payload_len: 80,
                ..Default::default()
            };
            assert_eq!((api.rbx_vc_ingest_opus_packet)(sess.voice.as_mut(), 2002, &hdr), RBX_OK);
            assert_eq!((*p).packets_received, 1);
        }

        // 2. AudioGraph
        unsafe {
            let in_id = (api.rbx_audio_graph_add_node)(sess.audio.as_mut(), RBX_AUDIO_NODE_DEVICE_INPUT);
            let em_id = (api.rbx_audio_graph_add_node)(sess.audio.as_mut(), RBX_AUDIO_NODE_EMITTER);
            let ls_id = (api.rbx_audio_graph_add_node)(sess.audio.as_mut(), RBX_AUDIO_NODE_LISTENER);
            let out_id = (api.rbx_audio_graph_add_node)(sess.audio.as_mut(), RBX_AUDIO_NODE_DEVICE_OUTPUT);
            assert_eq!((api.rbx_audio_graph_connect)(sess.audio.as_mut(), in_id, em_id, 1.0), RBX_OK);
            assert_eq!((api.rbx_audio_graph_connect)(sess.audio.as_mut(), em_id, ls_id, 1.0), RBX_OK);
            assert_eq!((api.rbx_audio_graph_connect)(sess.audio.as_mut(), ls_id, out_id, 1.0), RBX_OK);
            (*(api.rbx_audio_graph_get_node)(sess.audio.as_mut(), in_id)).level_in = 1.0;
            (*(api.rbx_audio_graph_get_node)(sess.audio.as_mut(), em_id)).position = RbxVec3 {
                x: 10.0,
                y: 0.0,
                z: 0.0,
            };
            (api.rbx_audio_graph_step)(sess.audio.as_mut());
            let out = (api.rbx_audio_graph_get_node)(sess.audio.as_mut(), out_id);
            assert!((*out).out_right > (*out).out_left);
        }

        // 3. RakNet / WebTransport
        unsafe {
            assert_eq!((api.rbx_net_default_transport)(), RBX_TRANSPORT_RAKNET);
            assert_eq!((api.rbx_net_connect)(sess.net.as_mut(), 0x7F00_0001, 53640), RBX_OK);
            assert_eq!((api.rbx_net_complete_handshake)(sess.net.as_mut(), 12), RBX_OK);
            let payload = b"hello-roblox-native";
            let mut pkt = [0u8; 64];
            let mut pkt_len = 0usize;
            assert_eq!(
                (api.rbx_net_encode_packet)(
                    sess.net.as_mut(),
                    0x84,
                    RBX_NET_RELIABLE_ORDERED,
                    payload.as_ptr(),
                    payload.len() as u16,
                    pkt.as_mut_ptr(),
                    pkt.len(),
                    &mut pkt_len,
                ),
                RBX_OK
            );
            let mut dec_hdr = RbxNetPacketHeader::default();
            let mut dec_ptr: *const u8 = std::ptr::null();
            assert_eq!(
                (api.rbx_net_decode_packet)(
                    sess.net.as_mut(),
                    pkt.as_ptr(),
                    pkt_len,
                    &mut dec_hdr,
                    &mut dec_ptr,
                ),
                RBX_OK
            );
            assert_eq!(dec_hdr.packet_id, 0x84);
            assert_eq!(dec_hdr.payload_len as usize, payload.len());
            (api.rbx_net_wt_grant_credit)(sess.net.as_mut(), 1024);
            assert_eq!((api.rbx_net_wt_consume_credit)(sess.net.as_mut(), 512), RBX_OK);
        }

        // 4. DataModel FFlags / DFFlags
        let flag_name = CString::new("VoiceChatEnableApiSecurityCheck").unwrap();
        let svc_name = CString::new("VoiceChatService").unwrap();
        unsafe {
            let v = (api.rbx_dm_get_flag_bool)(sess.data_model.as_ref(), flag_name.as_ptr(), -1);
            assert!(v == 0 || v == 1);
            assert_eq!(
                (api.rbx_dm_register_service)(
                    sess.data_model.as_mut(),
                    svc_name.as_ptr(),
                    sess.voice.as_mut() as *mut RbxVoiceChatService as *mut c_void,
                ),
                RBX_OK
            );
            let got = (api.rbx_dm_get_service)(sess.data_model.as_ref(), svc_name.as_ptr());
            assert_eq!(got as usize, sess.voice.as_mut() as *mut RbxVoiceChatService as usize);
        }

        // 5. TaskScheduler
        let job_name = CString::new("RenderStep").unwrap();
        let runs = AtomicU64::new(0);
        unsafe {
            assert_eq!(
                (api.rbx_scheduler_add_job)(
                    sess.scheduler.as_mut(),
                    job_name.as_ptr(),
                    100,
                    0.0,
                    Some(test_job_cb),
                    &runs as *const AtomicU64 as *mut c_void,
                ),
                RBX_OK
            );
        }
        let ran = sess.step_frame(1.0 / 60.0);
        assert_eq!(ran, 1);
        assert_eq!(runs.load(Ordering::Relaxed), 1);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn links_staged_roblox_player_pe_with_client_decomp() {
        let exe_path = Path::new("/home/dev/.cache/vibeos-roblox-player/stage/RobloxPlayerBeta.exe");
        if !exe_path.exists() {
            return;
        }
        let bytes = std::fs::read(exe_path).expect("read RobloxPlayerBeta.exe");
        let dos = parse_dos_header(&bytes).expect("parse RobloxPlayerBeta.exe DOS header");
        let pe = parse_pe_image(&bytes, dos).expect("parse RobloxPlayerBeta.exe PE32+");
        assert_eq!(pe.optional.image_base, 0x14000_0000);

        let lib = ClientDecompNativeLib::load(None).expect("load libclient_decomp.so");
        let mut linker = NativeModuleLinker::with_vibe_win_defaults();
        let handle = lib.register_with_linker(&mut linker);
        let resolved = linker
            .ldr_get_procedure_address(handle, ProcLookup::ByName("rbx_vc_update_spatial_gains"))
            .expect("resolve rbx_vc_update_spatial_gains");
        assert_ne!(resolved, 0);
    }
}
