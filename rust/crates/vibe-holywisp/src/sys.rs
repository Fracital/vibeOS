//! Raw C FFI declarations matching `holywisp/hw.h`, `holywisp/wisp.h`, and `holywisp/client.h`.

#![allow(non_camel_case_types)]
#![allow(dead_code)]

use std::ffi::{c_char, c_int};
#[cfg(has_holywisp)]
use std::ffi::{c_longlong, c_void};

// Error codes from holywisp/hw.h
pub const HW_OK: c_int = 0;
pub const HW_ERR_INVALID: c_int = -1;
pub const HW_ERR_AGAIN: c_int = -2;
pub const HW_ERR_NOMEM: c_int = -3;
pub const HW_ERR_TOOBIG: c_int = -4;
pub const HW_ERR_CLOSED: c_int = -5;
pub const HW_ERR_TIMEOUT: c_int = -6;
pub const HW_ERR_PROTOCOL: c_int = -7;
pub const HW_ERR_IO: c_int = -8;

// Protocol constants from holywisp/wisp.h
pub const HW_WISP_HEADER_LEN: usize = 5;
pub const HW_WISP_MAJOR: u8 = 2;
pub const HW_WISP_MINOR: u8 = 1;
pub const HW_WISP_V2_PROTOCOL: &str = "wisp-v2";

pub const HW_WISP_HOST_MAX: usize = 255;
pub const HW_TWISP_CMD_MAX: usize = 4096;

// Wisp packet types
pub const HW_WISP_CONNECT: u8 = 0x01;
pub const HW_WISP_DATA: u8 = 0x02;
pub const HW_WISP_CONTINUE: u8 = 0x03;
pub const HW_WISP_CLOSE: u8 = 0x04;
pub const HW_WISP_INFO: u8 = 0x05;
pub const HW_WISP_LANE: u8 = 0xE1;
pub const HW_WISP_CREDIT: u8 = 0xE2;
pub const HW_WISP_UPLOAD_CREDIT: u8 = 0xE4;
pub const HW_WISP_VLAN: u8 = 0xE6;
pub const HW_WISP_TWISP_RESIZE: u8 = 0xF0;

pub const HW_WISP_CREDIT_MIN: u32 = 16384;
pub const HW_VLAN_VERSION: u8 = 1;
pub const HW_VLAN_FLAG_UDP: u8 = 0x01;
pub const HW_VLAN_SERVER_ID: u32 = 0x8000_0000;
pub const HW_VLAN_ROOM_WHITELIST: u8 = 0x01;

// Stream types
pub const HW_STREAM_TCP: u8 = 0x01;
pub const HW_STREAM_UDP: u8 = 0x02;
pub const HW_STREAM_TERM: u8 = 0x03;
pub const HW_STREAM_HTTP: u8 = 0x04;

// VLAN operations (enum hw_vlan_op)
pub const HW_VLAN_JOIN: u8 = 0x01;
pub const HW_VLAN_LEAVE: u8 = 0x02;
pub const HW_VLAN_LISTEN: u8 = 0x03;
pub const HW_VLAN_UNLISTEN: u8 = 0x04;
pub const HW_VLAN_ANNOUNCE: u8 = 0x05;
pub const HW_VLAN_WITHDRAW: u8 = 0x06;
pub const HW_VLAN_RENAME: u8 = 0x07;
pub const HW_VLAN_ROOM_SET: u8 = 0x08;
pub const HW_VLAN_ALLOW: u8 = 0x09;
pub const HW_VLAN_DISALLOW: u8 = 0x0A;
pub const HW_VLAN_BAN: u8 = 0x0B;
pub const HW_VLAN_UNBAN: u8 = 0x0C;
pub const HW_VLAN_KICK: u8 = 0x0D;
pub const HW_VLAN_CLOSE_ROOM: u8 = 0x0E;
pub const HW_VLAN_ASSIGN: u8 = 0x81;
pub const HW_VLAN_REFUSED: u8 = 0x82;
pub const HW_VLAN_PEER: u8 = 0x83;
pub const HW_VLAN_SERVICE: u8 = 0x84;
pub const HW_VLAN_ACCEPT: u8 = 0x85;
pub const HW_VLAN_SYNCED: u8 = 0x86;
pub const HW_VLAN_ROOM: u8 = 0x87;
pub const HW_VLAN_LEFT: u8 = 0x88;

// Close reasons (enum hw_close_reason)
pub const HW_CLOSE_UNKNOWN: u8 = 0x01;
pub const HW_CLOSE_VOLUNTARY: u8 = 0x02;
pub const HW_CLOSE_NETWORK_ERROR: u8 = 0x03;
pub const HW_CLOSE_INCOMPATIBLE: u8 = 0x04;
pub const HW_CLOSE_INVALID_INFO: u8 = 0x41;
pub const HW_CLOSE_UNREACHABLE: u8 = 0x42;
pub const HW_CLOSE_NO_RESPONSE: u8 = 0x43;
pub const HW_CLOSE_REFUSED: u8 = 0x44;
pub const HW_CLOSE_TRANSFER_TIMEOUT: u8 = 0x47;
pub const HW_CLOSE_BLOCKED: u8 = 0x48;
pub const HW_CLOSE_THROTTLED: u8 = 0x49;
pub const HW_CLOSE_CLIENT_ERROR: u8 = 0x81;
pub const HW_CLOSE_AUTH_BAD_PASSWORD: u8 = 0xC0;
pub const HW_CLOSE_AUTH_BAD_SIGNATURE: u8 = 0xC1;
pub const HW_CLOSE_AUTH_REQUIRED: u8 = 0xC2;

// Wisp extensions (enum hw_wisp_extension)
pub const HW_EXT_UDP: u8 = 0x01;
pub const HW_EXT_PASSWORD: u8 = 0x02;
pub const HW_EXT_CERTIFICATE: u8 = 0x03;
pub const HW_EXT_MOTD: u8 = 0x04;
pub const HW_EXT_STREAM_CONFIRM: u8 = 0x05;
pub const HW_EXT_LANES: u8 = 0xE1;
pub const HW_EXT_CREDIT: u8 = 0xE2;
pub const HW_EXT_STREAM_LIMIT: u8 = 0xE3;
pub const HW_EXT_UPLOAD_CREDIT: u8 = 0xE4;
pub const HW_EXT_TRANSPARENT_HTTP: u8 = 0xE5;
pub const HW_EXT_VLAN: u8 = 0xE6;

pub const HW_THTTP_EXT_VERSION: u8 = 1;
pub const HW_THTTP_FLAG_H3: u8 = 0x01;
pub const HW_THTTP_FLAG_STREAMING: u8 = 0x02;

// Client event types (enum hw_client_event_type)
pub const HW_CEV_DATA: c_int = 1;
pub const HW_CEV_CLOSE: c_int = 2;
pub const HW_CEV_CONTINUE: c_int = 3;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct hw_wisp_packet {
    pub type_: u8,
    pub stream_id: u32,
    pub payload: *const u8,
    pub payload_len: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct hw_wisp_connect {
    pub stream_type: u8,
    pub port: u16,
    pub host: *const c_char,
    pub host_len: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct hw_wisp_info {
    pub major: u8,
    pub minor: u8,
    pub has_udp: c_int,
    pub has_stream_confirm: c_int,
    pub has_password: c_int,
    pub password_required: c_int,
    pub user: *const c_char,
    pub user_len: usize,
    pub pass: *const c_char,
    pub pass_len: usize,
    pub motd: *const c_char,
    pub motd_len: usize,
    pub lanes: c_int,
    pub has_credit: c_int,
    pub has_credit_window: c_int,
    pub credit_window: u32,
    pub has_stream_limit: c_int,
    pub has_max_streams: c_int,
    pub max_streams: u32,
    pub has_upload_credit: c_int,
    pub has_upload_window: c_int,
    pub upload_window: u32,
    pub has_transparent_http: c_int,
    pub transparent_http_ver: u8,
    pub transparent_http_flags: u8,
    pub has_vlan: c_int,
    pub vlan_version: u8,
    pub vlan_flags: u8,
    pub has_vlan_prefix: c_int,
    pub vlan_prefix: u32,
    pub vlan_prefix_len: u8,
}

#[repr(C)]
pub struct hw_client {
    _private: [u8; 0],
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct hw_client_opts {
    pub host: *const c_char,
    pub port: u16,
    pub path: *const c_char,
    pub v2: c_int,
    pub user: *const c_char,
    pub pass: *const c_char,
    pub stream_confirm: c_int,
    pub timeout_ms: c_int,
    pub max_message: usize,
    pub max_queue_bytes: usize,
    pub max_queue_events: usize,
    pub webtransport: c_int,
    pub pin_sha256: *const u8,
    pub key_pins_sha256: *const u8,
    pub key_pin_count: usize,
    pub origin: *const c_char,
    pub server_name: *const c_char,
    pub wt_server_stream: c_int,
    pub wt_lanes: c_int,
    pub credit_window: u32,
    pub credit_manual: c_int,
    pub upload_credit: c_int,
    pub wt_udp_buffer: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct hw_client_event {
    pub type_: c_int,
    pub stream_id: u32,
    pub reason: u8,
    pub buffer_remaining: u32,
    pub data: *const u8,
    pub len: usize,
}

#[cfg(has_holywisp)]
unsafe extern "C" {
    // Wisp v1/v2.1 codec (libholywisp)
    pub fn hw_wisp_parse(data: *const u8, len: usize, p: *mut hw_wisp_packet) -> c_int;
    pub fn hw_wisp_parse_connect(p: *const hw_wisp_packet, out: *mut hw_wisp_connect) -> c_int;
    pub fn hw_wisp_parse_info(p: *const hw_wisp_packet, out: *mut hw_wisp_info) -> c_int;

    pub fn hw_wisp_write_header(out: *mut u8, type_: u8, stream_id: u32);
    pub fn hw_wisp_build_connect(
        out: *mut u8,
        cap: usize,
        stream_id: u32,
        stream_type: u8,
        port: u16,
        host: *const c_char,
        host_len: usize,
    ) -> usize;
    pub fn hw_wisp_build_continue(out: *mut u8, stream_id: u32, buffer_remaining: u32) -> usize;
    pub fn hw_wisp_build_close(out: *mut u8, stream_id: u32, reason: u8) -> usize;
    pub fn hw_wisp_build_info(out: *mut u8, major: u8, minor: u8) -> usize;
    pub fn hw_wisp_build_extension(
        out: *mut u8,
        cap: usize,
        id: u8,
        meta: *const c_void,
        meta_len: u32,
    ) -> usize;
    pub fn hw_wisp_build_lane(out: *mut u8, index: u8) -> usize;
    pub fn hw_wisp_parse_lane(p: *const hw_wisp_packet, index: *mut u8) -> c_int;
    pub fn hw_wisp_build_credit(out: *mut u8, stream_id: u32, limit: u64) -> usize;
    pub fn hw_wisp_parse_credit(p: *const hw_wisp_packet, limit: *mut u64) -> c_int;
    pub fn hw_wisp_build_upload_credit(out: *mut u8, stream_id: u32, limit: u64) -> usize;
    pub fn hw_wisp_parse_upload_credit(p: *const hw_wisp_packet, limit: *mut u64) -> c_int;
    pub fn hw_wisp_build_vlan(
        out: *mut u8,
        cap: usize,
        stream_id: u32,
        op: u8,
        body: *const c_void,
        body_len: usize,
    ) -> usize;

    pub fn hw_wisp_type_str(type_: u8) -> *const c_char;
    pub fn hw_close_reason_str(reason: u8) -> *const c_char;

    // Client lifecycle and stream operations (libholywisp-client)
    pub fn hw_client_opts_defaults(o: *mut hw_client_opts);
    pub fn hw_client_connect(
        o: *const hw_client_opts,
        err: *mut c_char,
        err_cap: usize,
    ) -> *mut hw_client;
    pub fn hw_client_free(c: *mut hw_client);

    pub fn hw_client_is_v2(c: *const hw_client) -> c_int;
    pub fn hw_client_authenticated(c: *const hw_client) -> c_int;
    pub fn hw_client_motd(c: *const hw_client) -> *const c_char;
    pub fn hw_client_server_has_udp(c: *const hw_client) -> c_int;
    pub fn hw_client_server_has_stream_confirm(c: *const hw_client) -> c_int;
    pub fn hw_client_max_streams(c: *const hw_client) -> u32;
    pub fn hw_client_upload_window(c: *const hw_client) -> u32;
    pub fn hw_client_lanes(c: *const hw_client) -> c_int;
    pub fn hw_client_stream_lane(c: *const hw_client, stream_id: u32) -> c_int;
    pub fn hw_client_server_stream(c: *const hw_client) -> c_int;
    pub fn hw_client_buffer_size(c: *const hw_client) -> u32;
    pub fn hw_client_credit_window(c: *const hw_client) -> u32;
    pub fn hw_client_fd(c: *const hw_client) -> c_int;
    pub fn hw_client_wait_ms(c: *const hw_client) -> c_int;
    pub fn hw_client_wait_us(c: *const hw_client) -> i64;

    pub fn hw_client_printable(
        out: *mut c_char,
        cap: usize,
        data: *const c_void,
        len: usize,
    ) -> usize;

    pub fn hw_client_open(
        c: *mut hw_client,
        stream_type: u8,
        host: *const c_char,
        port: u16,
        stream_id: *mut u32,
    ) -> c_int;
    pub fn hw_client_send(
        c: *mut hw_client,
        stream_id: u32,
        data: *const c_void,
        len: usize,
    ) -> c_int;
    pub fn hw_client_try_send(
        c: *mut hw_client,
        stream_id: u32,
        data: *const c_void,
        len: usize,
    ) -> c_int;
    pub fn hw_client_window(c: *const hw_client, stream_id: u32, packets: *mut u32) -> c_int;
    pub fn hw_client_unsent(c: *const hw_client) -> usize;
    pub fn hw_client_flush(c: *mut hw_client) -> c_int;
    pub fn hw_client_close_stream(c: *mut hw_client, stream_id: u32, reason: u8) -> c_int;
    pub fn hw_client_credit(c: *mut hw_client, stream_id: u32, limit: u64) -> c_int;
    pub fn hw_client_poll(
        c: *mut hw_client,
        timeout_ms: c_int,
        ev: *mut hw_client_event,
    ) -> c_int;
    pub fn hw_client_read_exact(
        c: *mut hw_client,
        stream_id: u32,
        out: *mut u8,
        want: usize,
        timeout_ms: c_int,
    ) -> c_longlong;
}
