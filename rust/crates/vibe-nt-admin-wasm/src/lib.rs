//! Standalone zero-import WASM crate bundling Windows NT 3.5 (782) & Windows 2000 (2195)
//! administration and system tool cores:
//! - `eventvwr`: `.EVT` binary log header, EOF marker, and record parser (`elfdef.h`)
//! - `perfmon`: PDH counter calculator and formatter (`WINPERF.H`, `COUNTERS.C`)
//! - `diskmgmt`: `windisk` / `diskmgmt` MBR signature, partition entry & CHS/LBA helpers (`FDCONST.H`)
//! - `usrmgr`: `musrmgr` / `lusrmgr` account flags, logon hours bitmap, password policy & RIDs
//! - `winmsd`: `winmsd` / `msinfo32` OS version banner, memory load & service states
//! - `regedt32`: `regf` hive header/checksum parser, HKEY path splitter & value formatters
//! - `mmc`: `.MSC` CFB/XML detector, attribute extractor & Win2k snap-in CLSID classifier
//! - `ntbackup`: MTF v1.0 DBLK header/checksum, compressed 5-byte date & stream header parser (`MTF.H`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod diskmgmt;
pub mod eventvwr;
pub mod mmc;
pub mod ntbackup;
pub mod perfmon;
pub mod regedt32;
pub mod usrmgr;
pub mod winmsd;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const NT_ADMIN_VERSION: u32 = 1;

const IN_CAP: usize = 8192;
const OUT_CAP: usize = 4096;
const AUX_CAP: usize = 512;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];

#[unsafe(no_mangle)]
pub extern "C" fn nt_admin_version() -> u32 {
    NT_ADMIN_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn nt_admin_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn nt_admin_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn nt_admin_aux_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(AUX_BUF) as *mut u8
}

fn copy_to_out(src: &[u8]) -> u32 {
    unsafe {
        let dst = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = src.len().min(OUT_CAP);
        dst[..n].copy_from_slice(&src[..n]);
        n as u32
    }
}

// --- Event Viewer (.EVT) ---
#[unsafe(no_mangle)]
pub extern "C" fn evt_parse_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match eventvwr::parse_header(buf) {
            Some(hdr) => {
                eventvwr::write_header_to_out(&hdr, out);
                1
            }
            None => 0,
        }
    }
}

/// Scans an `.EVT` buffer in `IN_BUF[..len]`.
/// Writes 7 x u32 LE summary to `OUT_BUF`:
/// `[total, errors, warnings, infos, audit_success, audit_failure, eof_found]`.
/// Returns 1 if header valid, 0 otherwise.
#[unsafe(no_mangle)]
pub extern "C" fn evt_scan(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let s = eventvwr::scan_evt(buf);
        if !s.valid {
            return 0;
        }
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let vals = [
            s.total_records,
            s.error_count,
            s.warning_count,
            s.info_count,
            s.audit_success_count,
            s.audit_failure_count,
            if s.eof_found { 1 } else { 0 },
        ];
        for (i, v) in vals.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
        }
        1
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn evt_type_name(event_type: u32) -> u32 {
    copy_to_out(eventvwr::event_type_name(event_type as u16))
}

// --- Perfmon / PDH ---
#[unsafe(no_mangle)]
pub extern "C" fn perf_is_supported(counter_type: u32) -> u32 {
    if perfmon::is_counter_supported(counter_type) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn perf_compute_counter(
    counter_type: u32,
    new_val: f64,
    old_val: f64,
    new_base: f64,
    old_base: f64,
    new_time: f64,
    old_time: f64,
    time_freq: f64,
) -> f64 {
    perfmon::compute_counter(
        counter_type,
        new_val as u64,
        old_val as u64,
        new_base as u64,
        old_base as u64,
        new_time as u64,
        old_time as u64,
        time_freq as u64,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn perf_format_value(value: f64, counter_type: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        perfmon::format_counter_value(value, counter_type, out) as u32
    }
}

// --- Disk Management (windisk / diskmgmt) ---
#[unsafe(no_mangle)]
pub extern "C" fn disk_validate_mbr(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        if diskmgmt::validate_mbr_signature(buf) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn disk_summarize_mbr(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        diskmgmt::summarize_mbr(buf)
    }
}

/// Parses partition entry `index` (0..3) into `OUT_BUF` (16 bytes):
/// `[active, sys_id, region_type, is_ft, lba_start:u32, sector_count:u32, size_mb:u32]`.
#[unsafe(no_mangle)]
pub extern "C" fn disk_parse_partition(len: u32, index: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match diskmgmt::parse_partition_entry(buf, index as usize) {
            Some(p) => {
                out[0] = if p.active { 1 } else { 0 };
                out[1] = p.sys_id;
                out[2] = p.region_type();
                out[3] = if p.is_ft() { 1 } else { 0 };
                out[4..8].copy_from_slice(&p.lba_start.to_le_bytes());
                out[8..12].copy_from_slice(&p.sector_count.to_le_bytes());
                out[12..16].copy_from_slice(&p.size_mb().to_le_bytes());
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn disk_chs_to_lba(cyl: u32, head: u32, sector: u32, hpc: u32, spt: u32) -> u32 {
    diskmgmt::chs_to_lba(cyl, head, sector, hpc, spt)
}

#[unsafe(no_mangle)]
pub extern "C" fn disk_sysid_name(sys_id: u32) -> u32 {
    copy_to_out(diskmgmt::sysid_name(sys_id as u8))
}

// --- User Manager (musrmgr / lusrmgr) ---
#[unsafe(no_mangle)]
pub extern "C" fn usr_is_hour_allowed(len: u32, day: u32, hour: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        if usrmgr::is_logon_hour_allowed(buf, day as u8, hour as u8) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn usr_count_allowed_hours(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        usrmgr::count_allowed_hours(buf)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn usr_validate_password(len: u32, min_len: u32, require_complex: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        usrmgr::validate_password(buf, min_len as usize, require_complex != 0)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn usr_format_flags(uf: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        usrmgr::format_account_flags(uf, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn usr_rid_name(rid: u32) -> u32 {
    copy_to_out(usrmgr::rid_name(rid))
}

// --- WinMSD / MSInfo32 ---
#[unsafe(no_mangle)]
pub extern "C" fn msd_format_os_banner(major: u32, minor: u32, build: u32, sp_major: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        winmsd::format_os_banner(major, minor, build, sp_major, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn msd_service_state_name(state: u32) -> u32 {
    copy_to_out(winmsd::service_state_name(state))
}

#[unsafe(no_mangle)]
pub extern "C" fn msd_memory_load_pct(total_kb: f64, avail_kb: f64) -> u32 {
    winmsd::compute_memory_load_pct(total_kb as u64, avail_kb as u64)
}

// --- Regedt32 ---
/// Parses a `regf` hive header in `IN_BUF[..len]`.
/// Writes 24 bytes to `OUT_BUF`:
/// `[seq1:u32, seq2:u32, major:u32, minor:u32, root_cell_off:u32, checksum_ok|dirty<<1]`.
#[unsafe(no_mangle)]
pub extern "C" fn reg_parse_regf_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match regedt32::parse_regf_header(buf) {
            Some(h) => {
                out[0..4].copy_from_slice(&h.seq1.to_le_bytes());
                out[4..8].copy_from_slice(&h.seq2.to_le_bytes());
                out[8..12].copy_from_slice(&h.major_ver.to_le_bytes());
                out[12..16].copy_from_slice(&h.minor_ver.to_le_bytes());
                out[16..20].copy_from_slice(&h.root_cell_offset.to_le_bytes());
                let flags = (if h.checksum_ok { 1u32 } else { 0 }) | (if h.dirty { 2u32 } else { 0 });
                out[20..24].copy_from_slice(&flags.to_le_bytes());
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_value_type_name(reg_type: u32) -> u32 {
    copy_to_out(regedt32::value_type_name(reg_type))
}

/// Returns HKEY ID (e.g. `0x80000002`) and writes subkey string into `OUT_BUF`.
#[unsafe(no_mangle)]
pub extern "C" fn reg_split_hive_path(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let (hkey, sub_off) = regedt32::split_hive_path(buf);
        if hkey == 0 {
            return 0;
        }
        let sub = &buf[sub_off..];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let m = sub.len().min(OUT_CAP);
        out[..m].copy_from_slice(&sub[..m]);
        hkey
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn reg_format_dword(v: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        regedt32::format_dword_value(v, out) as u32
    }
}

// --- MMC (.MSC) ---
#[unsafe(no_mangle)]
pub extern "C" fn mmc_detect_format(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        mmc::detect_format(buf)
    }
}

/// Extracts XML attribute named `AUX_BUF[..attr_len]` from `IN_BUF[..xml_len]`, writes value to `OUT_BUF`.
#[unsafe(no_mangle)]
pub extern "C" fn mmc_extract_attr(xml_len: u32, attr_len: u32) -> u32 {
    let xn = (xml_len as usize).min(IN_CAP);
    let an = (attr_len as usize).min(AUX_CAP);
    unsafe {
        let xml = &(&*core::ptr::addr_of!(IN_BUF))[..xn];
        let attr = &(&*core::ptr::addr_of!(AUX_BUF))[..an];
        match mmc::extract_attr(xml, attr) {
            Some(val) => copy_to_out(val),
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mmc_count_tag(xml_len: u32, tag_len: u32) -> u32 {
    let xn = (xml_len as usize).min(IN_CAP);
    let tn = (tag_len as usize).min(AUX_CAP);
    unsafe {
        let xml = &(&*core::ptr::addr_of!(IN_BUF))[..xn];
        let tag = &(&*core::ptr::addr_of!(AUX_BUF))[..tn];
        mmc::count_tag(xml, tag)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mmc_classify_snapin(clsid_len: u32) -> u32 {
    let n = (clsid_len as usize).min(AUX_CAP);
    unsafe {
        let clsid = &(&*core::ptr::addr_of!(AUX_BUF))[..n];
        copy_to_out(mmc::classify_snapin_clsid(clsid))
    }
}

// --- NTBackup (MTF v1.0) ---
/// Parses `MTF_DB_HDR` in `IN_BUF[..len]`.
/// Writes 16 bytes to `OUT_BUF`:
/// `[block_type_id:u32, offset_to_data:u16, os_id:u8, os_ver:u8, checksum_ok:u8, str_type:u8, hdr_chksm:u16, flags:u32]`.
#[unsafe(no_mangle)]
pub extern "C" fn mtf_parse_db_hdr(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match ntbackup::parse_db_hdr(buf) {
            Some(h) => {
                out[0..4].copy_from_slice(&h.block_type_id.to_le_bytes());
                out[4..6].copy_from_slice(&h.offset_to_data.to_le_bytes());
                out[6] = h.machine_os_id;
                out[7] = h.machine_os_version;
                out[8] = if h.checksum_ok { 1 } else { 0 };
                out[9] = h.string_type;
                out[10..12].copy_from_slice(&h.hdr_chksm.to_le_bytes());
                out[12..16].copy_from_slice(&h.block_attribs.to_le_bytes());
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mtf_header_checksum(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        ntbackup::compute_header_checksum(buf) as u32
    }
}

/// Unpacks 5-byte `MTF_DATE_TIME` from `IN_BUF[..len]`.
/// Writes `[year:u16, month:u8, day:u8, hour:u8, minute:u8, second:u8, 0]` to `OUT_BUF`.
#[unsafe(no_mangle)]
pub extern "C" fn mtf_unpack_date(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match ntbackup::unpack_date_time(buf) {
            Some(dt) => {
                out[0..2].copy_from_slice(&dt.year.to_le_bytes());
                out[2] = dt.month;
                out[3] = dt.day;
                out[4] = dt.hour;
                out[5] = dt.minute;
                out[6] = dt.second;
                out[7] = 0;
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mtf_parse_stream_hdr(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        match ntbackup::parse_stream_hdr(buf) {
            Some(s) => {
                out[0..4].copy_from_slice(&s.id.to_le_bytes());
                out[4..6].copy_from_slice(&s.fs_attribs.to_le_bytes());
                out[6..8].copy_from_slice(&s.tf_attribs.to_le_bytes());
                out[8..16].copy_from_slice(&s.data_length.to_le_bytes());
                out[16..18].copy_from_slice(&s.encr_algor.to_le_bytes());
                out[18..20].copy_from_slice(&s.comp_algor.to_le_bytes());
                out[20..22].copy_from_slice(&s.chksum.to_le_bytes());
                1
            }
            None => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eventvwr_header_and_scan() {
        let mut buf = [0u8; 48 + 60 + 40];
        // Header
        buf[0..4].copy_from_slice(&48u32.to_le_bytes());
        buf[4..8].copy_from_slice(&eventvwr::ELF_LOG_FILE_SIGNATURE.to_le_bytes());
        buf[8..12].copy_from_slice(&1u32.to_le_bytes());
        buf[12..16].copy_from_slice(&1u32.to_le_bytes());
        buf[16..20].copy_from_slice(&48u32.to_le_bytes());
        buf[20..24].copy_from_slice(&108u32.to_le_bytes());
        buf[44..48].copy_from_slice(&48u32.to_le_bytes());
        // 1 Error record (60 bytes)
        let r = 48;
        buf[r..r + 4].copy_from_slice(&60u32.to_le_bytes());
        buf[r + 4..r + 8].copy_from_slice(&eventvwr::ELF_RECORD_SIGNATURE.to_le_bytes());
        buf[r + 8..r + 12].copy_from_slice(&1u32.to_le_bytes());
        buf[r + 20..r + 24].copy_from_slice(&1001u32.to_le_bytes());
        buf[r + 24..r + 26].copy_from_slice(&eventvwr::EVENTLOG_ERROR_TYPE.to_le_bytes());
        buf[r + 56..r + 60].copy_from_slice(&60u32.to_le_bytes());
        // EOF record (40 bytes)
        let e = 108;
        buf[e..e + 4].copy_from_slice(&40u32.to_le_bytes());
        buf[e + 4..e + 8].copy_from_slice(&eventvwr::ELF_EOF_ONE.to_le_bytes());
        buf[e + 8..e + 12].copy_from_slice(&eventvwr::ELF_EOF_TWO.to_le_bytes());
        buf[e + 12..e + 16].copy_from_slice(&eventvwr::ELF_EOF_THREE.to_le_bytes());
        buf[e + 16..e + 20].copy_from_slice(&eventvwr::ELF_EOF_FOUR.to_le_bytes());
        buf[e + 36..e + 40].copy_from_slice(&40u32.to_le_bytes());

        let s = eventvwr::scan_evt(&buf);
        assert!(s.valid);
        assert_eq!(s.total_records, 1);
        assert_eq!(s.error_count, 1);
        assert!(s.eof_found);
    }

    #[test]
    fn perfmon_rate_and_format() {
        let v = perfmon::compute_counter(
            perfmon::PERF_COUNTER_COUNTER,
            250,
            100,
            0,
            0,
            2000,
            1000,
            1000,
        );
        assert!((v - 150.0).abs() < 1e-6);
        let mut out = [0u8; 32];
        let n = perfmon::format_counter_value(v, perfmon::PERF_COUNTER_COUNTER, &mut out);
        assert_eq!(&out[..n], b"150.00/sec");
    }

    #[test]
    fn diskmgmt_mbr_and_chs() {
        let mut mbr = [0u8; 512];
        mbr[510] = 0x55;
        mbr[511] = 0xaa;
        let off = 0x1be;
        mbr[off] = 0x80; // active
        mbr[off + 4] = diskmgmt::SYSID_IFS; // NTFS/HPFS
        mbr[off + 8..off + 12].copy_from_slice(&63u32.to_le_bytes());
        mbr[off + 12..off + 16].copy_from_slice(&(2048u32 * 512).to_le_bytes());
        let p = diskmgmt::parse_partition_entry(&mbr, 0).unwrap();
        assert!(p.active);
        assert_eq!(p.sys_id, diskmgmt::SYSID_IFS);
        assert_eq!(p.size_mb(), 512);
        assert_eq!(diskmgmt::chs_to_lba(0, 1, 1, 16, 63), 63);
    }

    #[test]
    fn usrmgr_hours_and_password() {
        let mut bm = [0u8; 21];
        assert!(usrmgr::set_logon_hour(&mut bm, 1, 9, true));
        assert!(usrmgr::is_logon_hour_allowed(&bm, 1, 9));
        assert_eq!(usrmgr::count_allowed_hours(&bm), 1);
        let flags = usrmgr::validate_password(b"Nt2k!Pass", 8, true);
        assert_ne!(flags & (1 << 8), 0);
        let weak = usrmgr::validate_password(b"abc", 8, true);
        assert_eq!(weak & (1 << 8), 0);
    }

    #[test]
    fn winmsd_banner_and_mem() {
        let mut out = [0u8; 64];
        let n = winmsd::format_os_banner(5, 0, 2195, 4, &mut out);
        assert_eq!(&out[..n], b"Windows 2000 5.0 (Build 2195: Service Pack 4)");
        assert_eq!(winmsd::compute_memory_load_pct(1024, 256), 75);
    }

    #[test]
    fn regedt32_regf_and_path() {
        let mut hive = [0u8; 512];
        hive[0..4].copy_from_slice(&regedt32::REGF_MAGIC.to_le_bytes());
        hive[4..8].copy_from_slice(&7u32.to_le_bytes());
        hive[8..12].copy_from_slice(&7u32.to_le_bytes());
        hive[20..24].copy_from_slice(&1u32.to_le_bytes());
        hive[24..28].copy_from_slice(&3u32.to_le_bytes());
        hive[36..40].copy_from_slice(&0x20u32.to_le_bytes());
        let chk = regedt32::compute_regf_checksum(&hive);
        hive[508..512].copy_from_slice(&chk.to_le_bytes());
        let h = regedt32::parse_regf_header(&hive).unwrap();
        assert!(h.checksum_ok);
        assert!(!h.dirty);
        let (hk, off) = regedt32::split_hive_path(b"HKLM\\SOFTWARE\\Microsoft");
        assert_eq!(hk, regedt32::HKEY_LOCAL_MACHINE);
        assert_eq!(off, 5);
    }

    #[test]
    fn mmc_xml_and_snapin() {
        let xml = br#"<MMC_ConsoleFile ConsoleVersion="2.0" ProgramMode="Author"><Snapin>{975797FC-4E2A-11D0-B702-00C04FD8DBF7}</Snapin></MMC_ConsoleFile>"#;
        assert_eq!(mmc::detect_format(xml), mmc::MSC_FORMAT_XML);
        assert_eq!(mmc::extract_attr(xml, b"ConsoleVersion"), Some(b"2.0".as_slice()));
        assert_eq!(mmc::count_tag(xml, b"<Snapin>"), 1);
        assert_eq!(mmc::classify_snapin_clsid(b"{975797FC-4E2A-11D0-B702-00C04FD8DBF7}"), b"Event Viewer");
    }

    #[test]
    fn ntbackup_mtf_hdr_and_date() {
        let mut hdr = [0u8; 52];
        hdr[0..4].copy_from_slice(b"TAPE");
        hdr[8..10].copy_from_slice(&128u16.to_le_bytes());
        hdr[10] = 14;
        hdr[11] = 1;
        let chk = ntbackup::compute_header_checksum(&hdr);
        hdr[50..52].copy_from_slice(&chk.to_le_bytes());
        let parsed = ntbackup::parse_db_hdr(&hdr).unwrap();
        assert!(parsed.checksum_ok);
        assert_eq!(parsed.block_type_id, ntbackup::MTF_BLOCK_TAPE);

        // Encode 2000-02-17 12:34:56
        let packed: u64 = (2000u64 << 26) | (2u64 << 22) | (17u64 << 17) | (12u64 << 12) | (34u64 << 6) | 56u64;
        let b = [
            ((packed >> 32) & 0xff) as u8,
            ((packed >> 24) & 0xff) as u8,
            ((packed >> 16) & 0xff) as u8,
            ((packed >> 8) & 0xff) as u8,
            (packed & 0xff) as u8,
        ];
        let dt = ntbackup::unpack_date_time(&b).unwrap();
        assert_eq!((dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second), (2000, 2, 17, 12, 34, 56));
    }
}
