//! Media Foundation pipeline (`MFStartup`, `IMFSourceReader`, `IMFSinkWriter`),
//! DirectShow filter graph (`IGraphBuilder`, `IMediaControl`), and pure-Rust
//! BMP, PNG, WAV, and AVI container demuxers and muxers.
//!
//! Pure `core` + `alloc` (zero `std::` imports) for native and `wasm32-unknown-unknown`.

use super::alloc::string::{String, ToString};
use super::alloc::vec;
use super::alloc::vec::Vec;

use super::audio_mixer::{encode_wav_pcm16, parse_wav, WaveFormatEx};

/// Media pipeline error type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaError {
    NotInitialized,
    InvalidFormat,
    UnsupportedFormat,
    InvalidStreamIndex,
    InvalidState,
    CorruptData,
    FilterNotFound,
    PinNotFound,
    EndOfStream,
}

// ---------------------------------------------------------------------------
// RGBA Image Buffer + BMP Codec (24-bit BGR / 32-bit BGRA)
// ---------------------------------------------------------------------------

/// Decoded RGBA8888 image.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaImage {
    pub width: u32,
    pub height: u32,
    /// Top-down tightly packed RGBA8888 pixels (`width * height * 4` bytes).
    pub rgba: Vec<u8>,
}

/// Decodes a Windows BMP (24-bit BGR or 32-bit BGRA, bottom-up or top-down) into RGBA8888.
pub fn decode_bmp(bytes: &[u8]) -> Result<RgbaImage, MediaError> {
    if bytes.len() < 54 || &bytes[0..2] != b"BM" {
        return Err(MediaError::InvalidFormat);
    }
    let pixel_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]) as usize;
    let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if dib_size < 40 || pixel_offset > bytes.len() {
        return Err(MediaError::InvalidFormat);
    }
    let width = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let raw_height = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
    let bpp = u16::from_le_bytes([bytes[28], bytes[29]]);
    let compression = u32::from_le_bytes([bytes[30], bytes[31], bytes[32], bytes[33]]);
    if width <= 0 || raw_height == 0 || (compression != 0 && compression != 3) {
        return Err(MediaError::UnsupportedFormat);
    }
    if bpp != 24 && bpp != 32 {
        return Err(MediaError::UnsupportedFormat);
    }
    let w = width as usize;
    let top_down = raw_height < 0;
    let h = raw_height.unsigned_abs() as usize;
    let bytes_per_pixel = (bpp / 8) as usize;
    let row_stride = (w * bytes_per_pixel + 3) & !3;
    if pixel_offset + row_stride * h > bytes.len() {
        return Err(MediaError::CorruptData);
    }

    let mut rgba = vec![0u8; w * h * 4];
    for y in 0..h {
        let src_row = if top_down { y } else { h - 1 - y };
        let row_start = pixel_offset + src_row * row_stride;
        for x in 0..w {
            let s = row_start + x * bytes_per_pixel;
            let d = (y * w + x) * 4;
            rgba[d] = bytes[s + 2];
            rgba[d + 1] = bytes[s + 1];
            rgba[d + 2] = bytes[s];
            rgba[d + 3] = if bytes_per_pixel == 4 { bytes[s + 3] } else { 255 };
        }
    }
    Ok(RgbaImage {
        width: w as u32,
        height: h as u32,
        rgba,
    })
}

/// Encodes an RGBA8888 image into a standard 32-bit BGRA bottom-up Windows BMP.
pub fn encode_bmp(img: &RgbaImage) -> Result<Vec<u8>, MediaError> {
    let w = img.width as usize;
    let h = img.height as usize;
    if w == 0 || h == 0 || img.rgba.len() != w * h * 4 {
        return Err(MediaError::InvalidFormat);
    }
    let pixel_bytes = w * h * 4;
    let file_size = 54 + pixel_bytes;
    let mut out = Vec::with_capacity(file_size);
    // BITMAPFILEHEADER (14 bytes)
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());
    // BITMAPINFOHEADER (40 bytes)
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(img.width as i32).to_le_bytes());
    out.extend_from_slice(&(img.height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    // Bottom-up BGRA rows
    for y in (0..h).rev() {
        for x in 0..w {
            let s = (y * w + x) * 4;
            out.push(img.rgba[s + 2]);
            out.push(img.rgba[s + 1]);
            out.push(img.rgba[s]);
            out.push(img.rgba[s + 3]);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Pure-Rust PNG Codec (CRC-32, Adler-32, zlib stored blocks, PNG filters)
// ---------------------------------------------------------------------------

const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1u32;
    let mut s2 = 0u32;
    for &b in data {
        s1 = (s1 + b as u32) % 65_521;
        s2 = (s2 + s1) % 65_521;
    }
    (s2 << 16) | s1
}

fn zlib_compress_stored(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + 16);
    // Zlib header: CMF=0x78 (deflate, 32K window), FLG=0x01 (check bits valid)
    out.push(0x78);
    out.push(0x01);
    let mut offset = 0usize;
    if raw.is_empty() {
        out.push(0x01); // BFINAL=1, BTYPE=00 (stored)
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0xFFFFu16.to_le_bytes());
    } else {
        while offset < raw.len() {
            let chunk_len = (raw.len() - offset).min(65_535);
            let is_final = offset + chunk_len >= raw.len();
            out.push(if is_final { 0x01 } else { 0x00 });
            let len16 = chunk_len as u16;
            out.extend_from_slice(&len16.to_le_bytes());
            out.extend_from_slice(&(!len16).to_le_bytes());
            out.extend_from_slice(&raw[offset..offset + chunk_len]);
            offset += chunk_len;
        }
    }
    let checksum = adler32(raw);
    out.extend_from_slice(&checksum.to_be_bytes());
    out
}

fn zlib_decompress_stored(zdata: &[u8]) -> Result<Vec<u8>, MediaError> {
    if zdata.len() < 6 {
        return Err(MediaError::CorruptData);
    }
    let cmf = zdata[0];
    let flg = zdata[1];
    if (cmf & 0x0F) != 8 || ((((cmf as u16) << 8) | (flg as u16)) % 31) != 0 {
        return Err(MediaError::CorruptData);
    }
    let mut pos = 2usize;
    if (flg & 0x20) != 0 {
        pos += 4;
    }
    let mut out = Vec::new();
    loop {
        if pos >= zdata.len() {
            return Err(MediaError::CorruptData);
        }
        let header = zdata[pos];
        pos += 1;
        let bfinal = (header & 1) != 0;
        let btype = (header >> 1) & 0x03;
        if btype != 0 {
            return Err(MediaError::UnsupportedFormat);
        }
        if pos + 4 > zdata.len() {
            return Err(MediaError::CorruptData);
        }
        let len = u16::from_le_bytes([zdata[pos], zdata[pos + 1]]) as usize;
        let nlen = u16::from_le_bytes([zdata[pos + 2], zdata[pos + 3]]);
        if (len as u16) != !nlen {
            return Err(MediaError::CorruptData);
        }
        pos += 4;
        if pos + len > zdata.len() {
            return Err(MediaError::CorruptData);
        }
        out.extend_from_slice(&zdata[pos..pos + len]);
        pos += len;
        if bfinal {
            break;
        }
    }
    if pos + 4 > zdata.len() {
        return Err(MediaError::CorruptData);
    }
    let expected = u32::from_be_bytes([zdata[pos], zdata[pos + 1], zdata[pos + 2], zdata[pos + 3]]);
    if adler32(&out) != expected {
        return Err(MediaError::CorruptData);
    }
    Ok(out)
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a = a as i32;
    let b = b as i32;
    let c = c as i32;
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    let crc_start = out.len();
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(payload);
    let crc = crc32(&out[crc_start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// Encodes an RGBA8888 image into a valid PNG byte stream.
pub fn encode_png(img: &RgbaImage) -> Result<Vec<u8>, MediaError> {
    let w = img.width as usize;
    let h = img.height as usize;
    if w == 0 || h == 0 || img.rgba.len() != w * h * 4 {
        return Err(MediaError::InvalidFormat);
    }
    let mut out = Vec::new();
    out.extend_from_slice(&PNG_SIG);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&img.width.to_be_bytes());
    ihdr.extend_from_slice(&img.height.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(6); // color type RGBA
    ihdr.push(0); // compression
    ihdr.push(0); // filter
    ihdr.push(0); // interlace
    write_png_chunk(&mut out, b"IHDR", &ihdr);

    let stride = w * 4;
    let mut raw = Vec::with_capacity(h * (stride + 1));
    for y in 0..h {
        raw.push(0); // Filter type 0 (None)
        raw.extend_from_slice(&img.rgba[y * stride..(y + 1) * stride]);
    }
    let idat = zlib_compress_stored(&raw);
    write_png_chunk(&mut out, b"IDAT", &idat);
    write_png_chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

/// Decodes a PNG byte stream (8-bit RGB or RGBA, all 5 PNG scanline filters) into RGBA8888.
pub fn decode_png(bytes: &[u8]) -> Result<RgbaImage, MediaError> {
    if bytes.len() < 8 || bytes[0..8] != PNG_SIG {
        return Err(MediaError::InvalidFormat);
    }
    let mut pos = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut color_type = 0u8;
    let mut idat = Vec::new();

    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let ctype = &bytes[pos + 4..pos + 8];
        let payload_start = pos + 8;
        let payload_end = payload_start + len;
        if payload_end + 4 > bytes.len() {
            return Err(MediaError::CorruptData);
        }
        let expected_crc = u32::from_be_bytes([
            bytes[payload_end],
            bytes[payload_end + 1],
            bytes[payload_end + 2],
            bytes[payload_end + 3],
        ]);
        if crc32(&bytes[pos + 4..payload_end]) != expected_crc {
            return Err(MediaError::CorruptData);
        }
        let payload = &bytes[payload_start..payload_end];
        if ctype == b"IHDR" {
            if payload.len() < 13 {
                return Err(MediaError::CorruptData);
            }
            width = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
            height = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
            let bit_depth = payload[8];
            color_type = payload[9];
            if bit_depth != 8 || (color_type != 2 && color_type != 6) {
                return Err(MediaError::UnsupportedFormat);
            }
        } else if ctype == b"IDAT" {
            idat.extend_from_slice(payload);
        } else if ctype == b"IEND" {
            break;
        }
        pos = payload_end + 4;
    }

    if width == 0 || height == 0 || idat.is_empty() {
        return Err(MediaError::InvalidFormat);
    }
    let bpp = if color_type == 6 { 4usize } else { 3usize };
    let w = width as usize;
    let h = height as usize;
    let stride = w * bpp;
    let raw = zlib_decompress_stored(&idat)?;
    if raw.len() < h * (stride + 1) {
        return Err(MediaError::CorruptData);
    }

    let mut recon = vec![0u8; h * stride];
    for y in 0..h {
        let filter = raw[y * (stride + 1)];
        let src = &raw[y * (stride + 1) + 1..y * (stride + 1) + 1 + stride];
        for x in 0..stride {
            let a = if x >= bpp { recon[y * stride + x - bpp] } else { 0 };
            let b = if y > 0 { recon[(y - 1) * stride + x] } else { 0 };
            let c = if y > 0 && x >= bpp {
                recon[(y - 1) * stride + x - bpp]
            } else {
                0
            };
            let val = match filter {
                0 => src[x],
                1 => src[x].wrapping_add(a),
                2 => src[x].wrapping_add(b),
                3 => src[x].wrapping_add((((a as u16) + (b as u16)) / 2) as u8),
                4 => src[x].wrapping_add(paeth_predictor(a, b, c)),
                _ => return Err(MediaError::CorruptData),
            };
            recon[y * stride + x] = val;
        }
    }

    let rgba = if bpp == 4 {
        recon
    } else {
        let mut out = Vec::with_capacity(w * h * 4);
        for px in recon.chunks_exact(3) {
            out.push(px[0]);
            out.push(px[1]);
            out.push(px[2]);
            out.push(255);
        }
        out
    };
    Ok(RgbaImage {
        width,
        height,
        rgba,
    })
}

// ---------------------------------------------------------------------------
// RIFF/AVI Container Demuxer and Muxer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AviStreamType {
    Video,
    Audio,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviStreamHeader {
    pub stream_type: AviStreamType,
    pub fourcc: [u8; 4],
    pub scale: u32,
    pub rate: u32,
    pub length: u32,
    pub width: u32,
    pub height: u32,
    pub audio_format: Option<WaveFormatEx>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviChunk {
    pub stream_index: u32,
    pub fourcc: [u8; 4],
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviContainer {
    pub width: u32,
    pub height: u32,
    pub micro_sec_per_frame: u32,
    pub streams: Vec<AviStreamHeader>,
    pub chunks: Vec<AviChunk>,
}

fn push_riff_chunk(dst: &mut Vec<u8>, fourcc: &[u8; 4], payload: &[u8]) {
    dst.extend_from_slice(fourcc);
    dst.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    dst.extend_from_slice(payload);
    if (payload.len() & 1) != 0 {
        dst.push(0);
    }
}

fn push_riff_list(dst: &mut Vec<u8>, list_type: &[u8; 4], body: &[u8]) {
    dst.extend_from_slice(b"LIST");
    dst.extend_from_slice(&((body.len() + 4) as u32).to_le_bytes());
    dst.extend_from_slice(list_type);
    dst.extend_from_slice(body);
    if (body.len() & 1) != 0 {
        dst.push(0);
    }
}

/// Muxes an [`AviContainer`] into a valid RIFF/AVI file with `hdrl`, `movi`, and `idx1`.
pub fn mux_avi(avi: &AviContainer) -> Vec<u8> {
    let mut hdrl = Vec::new();
    let total_video_frames = avi
        .chunks
        .iter()
        .filter(|c| c.stream_index == 0)
        .count() as u32;

    // avih (56 bytes)
    let mut avih = vec![0u8; 56];
    avih[0..4].copy_from_slice(&avi.micro_sec_per_frame.to_le_bytes());
    avih[12..16].copy_from_slice(&0x10u32.to_le_bytes()); // AVIF_HASINDEX
    avih[16..20].copy_from_slice(&total_video_frames.to_le_bytes());
    avih[24..28].copy_from_slice(&(avi.streams.len() as u32).to_le_bytes());
    avih[32..36].copy_from_slice(&avi.width.to_le_bytes());
    avih[36..40].copy_from_slice(&avi.height.to_le_bytes());
    push_riff_chunk(&mut hdrl, b"avih", &avih);

    // strl per stream
    for s in &avi.streams {
        let mut strl = Vec::new();
        let mut strh = vec![0u8; 56];
        let fcc_type = match s.stream_type {
            AviStreamType::Video => b"vids",
            AviStreamType::Audio => b"auds",
        };
        strh[0..4].copy_from_slice(fcc_type);
        strh[4..8].copy_from_slice(&s.fourcc);
        strh[20..24].copy_from_slice(&s.scale.to_le_bytes());
        strh[24..28].copy_from_slice(&s.rate.to_le_bytes());
        strh[32..36].copy_from_slice(&s.length.to_le_bytes());
        push_riff_chunk(&mut strl, b"strh", &strh);

        match s.stream_type {
            AviStreamType::Video => {
                let mut bmi = vec![0u8; 40];
                bmi[0..4].copy_from_slice(&40u32.to_le_bytes());
                bmi[4..8].copy_from_slice(&(s.width as i32).to_le_bytes());
                bmi[8..12].copy_from_slice(&(s.height as i32).to_le_bytes());
                bmi[12..14].copy_from_slice(&1u16.to_le_bytes());
                bmi[14..16].copy_from_slice(&32u16.to_le_bytes());
                bmi[16..20].copy_from_slice(&s.fourcc);
                push_riff_chunk(&mut strl, b"strf", &bmi);
            }
            AviStreamType::Audio => {
                let wf = s
                    .audio_format
                    .unwrap_or_else(|| WaveFormatEx::pcm(48_000, 2, 16));
                let mut wfx = Vec::with_capacity(18);
                wfx.extend_from_slice(&wf.format_tag.to_le_bytes());
                wfx.extend_from_slice(&wf.channels.to_le_bytes());
                wfx.extend_from_slice(&wf.samples_per_sec.to_le_bytes());
                wfx.extend_from_slice(&wf.avg_bytes_per_sec.to_le_bytes());
                wfx.extend_from_slice(&wf.block_align.to_le_bytes());
                wfx.extend_from_slice(&wf.bits_per_sample.to_le_bytes());
                wfx.extend_from_slice(&wf.cb_size.to_le_bytes());
                push_riff_chunk(&mut strl, b"strf", &wfx);
            }
        }
        push_riff_list(&mut hdrl, b"strl", &strl);
    }

    let mut movi = Vec::new();
    let mut idx1 = Vec::new();
    for c in &avi.chunks {
        let offset = (movi.len() + 4) as u32;
        push_riff_chunk(&mut movi, &c.fourcc, &c.data);
        idx1.extend_from_slice(&c.fourcc);
        idx1.extend_from_slice(&0x10u32.to_le_bytes()); // AVIIF_KEYFRAME
        idx1.extend_from_slice(&offset.to_le_bytes());
        idx1.extend_from_slice(&(c.data.len() as u32).to_le_bytes());
    }

    let mut body = Vec::new();
    push_riff_list(&mut body, b"hdrl", &hdrl);
    push_riff_list(&mut body, b"movi", &movi);
    push_riff_chunk(&mut body, b"idx1", &idx1);

    let mut out = Vec::with_capacity(12 + body.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((body.len() + 4) as u32).to_le_bytes());
    out.extend_from_slice(b"AVI ");
    out.extend_from_slice(&body);
    out
}

/// Demuxes a RIFF/AVI container into its stream headers and media chunks.
pub fn demux_avi(bytes: &[u8]) -> Result<AviContainer, MediaError> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"AVI " {
        return Err(MediaError::InvalidFormat);
    }
    let mut width = 0u32;
    let mut height = 0u32;
    let mut micro_sec_per_frame = 33_333u32;
    let mut streams = Vec::new();
    let mut chunks = Vec::new();

    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        pos += 8;
        if pos + size > bytes.len() {
            return Err(MediaError::CorruptData);
        }
        let payload = &bytes[pos..pos + size];
        if id == b"LIST" && payload.len() >= 4 {
            let list_type = &payload[0..4];
            let inner = &payload[4..];
            if list_type == b"hdrl" {
                parse_avi_hdrl(
                    inner,
                    &mut width,
                    &mut height,
                    &mut micro_sec_per_frame,
                    &mut streams,
                )?;
            } else if list_type == b"movi" {
                parse_avi_movi(inner, &mut chunks)?;
            }
        }
        pos += size + (size & 1);
    }

    Ok(AviContainer {
        width,
        height,
        micro_sec_per_frame,
        streams,
        chunks,
    })
}

fn parse_avi_hdrl(
    data: &[u8],
    width: &mut u32,
    height: &mut u32,
    us_per_frame: &mut u32,
    streams: &mut Vec<AviStreamHeader>,
) -> Result<(), MediaError> {
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let size = u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
            as usize;
        pos += 8;
        if pos + size > data.len() {
            return Err(MediaError::CorruptData);
        }
        let payload = &data[pos..pos + size];
        if id == b"avih" && payload.len() >= 40 {
            *us_per_frame =
                u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
            *width = u32::from_le_bytes([payload[32], payload[33], payload[34], payload[35]]);
            *height = u32::from_le_bytes([payload[36], payload[37], payload[38], payload[39]]);
        } else if id == b"LIST" && payload.len() >= 4 && &payload[0..4] == b"strl" {
            if let Some(sh) = parse_avi_strl(&payload[4..], *width, *height)? {
                streams.push(sh);
            }
        }
        pos += size + (size & 1);
    }
    Ok(())
}

fn parse_avi_strl(
    data: &[u8],
    default_w: u32,
    default_h: u32,
) -> Result<Option<AviStreamHeader>, MediaError> {
    let mut pos = 0usize;
    let mut header: Option<AviStreamHeader> = None;
    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let size = u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
            as usize;
        pos += 8;
        if pos + size > data.len() {
            return Err(MediaError::CorruptData);
        }
        let payload = &data[pos..pos + size];
        if id == b"strh" && payload.len() >= 36 {
            let st = match &payload[0..4] {
                b"vids" => AviStreamType::Video,
                b"auds" => AviStreamType::Audio,
                _ => {
                    pos += size + (size & 1);
                    continue;
                }
            };
            let fourcc = [payload[4], payload[5], payload[6], payload[7]];
            let scale = u32::from_le_bytes([payload[20], payload[21], payload[22], payload[23]]);
            let rate = u32::from_le_bytes([payload[24], payload[25], payload[26], payload[27]]);
            let length = u32::from_le_bytes([payload[32], payload[33], payload[34], payload[35]]);
            header = Some(AviStreamHeader {
                stream_type: st,
                fourcc,
                scale,
                rate,
                length,
                width: default_w,
                height: default_h,
                audio_format: None,
            });
        } else if id == b"strf" {
            if let Some(ref mut h) = header {
                match h.stream_type {
                    AviStreamType::Video if payload.len() >= 12 => {
                        h.width =
                            u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                        h.height =
                            u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]);
                    }
                    AviStreamType::Audio if payload.len() >= 16 => {
                        let format_tag = u16::from_le_bytes([payload[0], payload[1]]);
                        let channels = u16::from_le_bytes([payload[2], payload[3]]);
                        let samples_per_sec =
                            u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                        let avg_bytes_per_sec =
                            u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]);
                        let block_align = u16::from_le_bytes([payload[12], payload[13]]);
                        let bits_per_sample = u16::from_le_bytes([payload[14], payload[15]]);
                        h.audio_format = Some(WaveFormatEx {
                            format_tag,
                            channels,
                            samples_per_sec,
                            avg_bytes_per_sec,
                            block_align,
                            bits_per_sample,
                            cb_size: 0,
                        });
                    }
                    _ => {}
                }
            }
        }
        pos += size + (size & 1);
    }
    Ok(header)
}

fn parse_avi_movi(data: &[u8], chunks: &mut Vec<AviChunk>) -> Result<(), MediaError> {
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let id = [data[pos], data[pos + 1], data[pos + 2], data[pos + 3]];
        let size = u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
            as usize;
        pos += 8;
        if pos + size > data.len() {
            return Err(MediaError::CorruptData);
        }
        let payload = &data[pos..pos + size];
        if &id == b"LIST" && payload.len() >= 4 && &payload[0..4] == b"rec " {
            parse_avi_movi(&payload[4..], chunks)?;
        } else if id[0].is_ascii_digit() && id[1].is_ascii_digit() {
            let stream_idx = ((id[0] - b'0') as u32) * 10 + ((id[1] - b'0') as u32);
            chunks.push(AviChunk {
                stream_index: stream_idx,
                fourcc: id,
                data: payload.to_vec(),
            });
        }
        pos += size + (size & 1);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Media Foundation: MFStartup, IMFSourceReader, IMFSinkWriter
// ---------------------------------------------------------------------------

pub const MF_VERSION: u32 = 0x0002_0070;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfMajorType {
    Video,
    Audio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfSubtype {
    Rgb32,
    Bgr24,
    Pcm,
    IeeeFloat,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfMediaType {
    pub major_type: MfMajorType,
    pub subtype: MfSubtype,
    pub width: u32,
    pub height: u32,
    pub fps_num: u32,
    pub fps_den: u32,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
}

impl MfMediaType {
    pub fn video_rgb32(width: u32, height: u32, fps_num: u32, fps_den: u32) -> Self {
        Self {
            major_type: MfMajorType::Video,
            subtype: MfSubtype::Rgb32,
            width,
            height,
            fps_num: fps_num.max(1),
            fps_den: fps_den.max(1),
            sample_rate: 0,
            channels: 0,
            bits_per_sample: 32,
        }
    }

    pub fn audio_pcm(sample_rate: u32, channels: u16, bits_per_sample: u16) -> Self {
        Self {
            major_type: MfMajorType::Audio,
            subtype: MfSubtype::Pcm,
            width: 0,
            height: 0,
            fps_num: 0,
            fps_den: 1,
            sample_rate,
            channels,
            bits_per_sample,
        }
    }
}

/// Media Foundation `IMFSample`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfSample {
    pub stream_index: u32,
    /// Presentation timestamp in 100-nanosecond units.
    pub timestamp_hns: i64,
    /// Sample duration in 100-nanosecond units.
    pub duration_hns: i64,
    pub data: Vec<u8>,
}

/// Media Foundation runtime lifetime tracker (`MFStartup` / `MFShutdown`).
#[derive(Debug, Clone, Default)]
pub struct MfRuntime {
    ref_count: u32,
    version: u32,
}

impl MfRuntime {
    pub fn new() -> Self {
        Self {
            ref_count: 0,
            version: 0,
        }
    }

    pub fn mf_startup(&mut self, version: u32) -> Result<(), MediaError> {
        self.ref_count = self.ref_count.saturating_add(1);
        self.version = version;
        Ok(())
    }

    pub fn mf_shutdown(&mut self) -> Result<(), MediaError> {
        if self.ref_count == 0 {
            return Err(MediaError::NotInitialized);
        }
        self.ref_count -= 1;
        Ok(())
    }

    pub fn is_initialized(&self) -> bool {
        self.ref_count > 0
    }

    pub fn version(&self) -> u32 {
        self.version
    }

    pub fn create_source_reader_from_bytes(
        &self,
        bytes: &[u8],
    ) -> Result<MfSourceReader, MediaError> {
        if !self.is_initialized() {
            return Err(MediaError::NotInitialized);
        }
        MfSourceReader::from_bytes(bytes)
    }

    pub fn create_sink_writer(&self) -> Result<MfSinkWriter, MediaError> {
        if !self.is_initialized() {
            return Err(MediaError::NotInitialized);
        }
        Ok(MfSinkWriter::new())
    }
}

/// Media Foundation `IMFSourceReader` supporting AVI, WAV, BMP, and PNG containers.
#[derive(Debug, Clone)]
pub struct MfSourceReader {
    streams: Vec<MfMediaType>,
    samples: Vec<Vec<MfSample>>,
    cursors: Vec<usize>,
}

impl MfSourceReader {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, MediaError> {
        if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"AVI " {
            let avi = demux_avi(bytes)?;
            let mut streams = Vec::new();
            let mut samples = Vec::new();
            for s in &avi.streams {
                let mt = match s.stream_type {
                    AviStreamType::Video => {
                        MfMediaType::video_rgb32(s.width, s.height, s.rate.max(1), s.scale.max(1))
                    }
                    AviStreamType::Audio => {
                        let wf = s
                            .audio_format
                            .unwrap_or_else(|| WaveFormatEx::pcm(48_000, 2, 16));
                        MfMediaType::audio_pcm(wf.samples_per_sec, wf.channels, wf.bits_per_sample)
                    }
                };
                streams.push(mt);
                samples.push(Vec::new());
            }
            let frame_dur_hns = (avi.micro_sec_per_frame as i64) * 10;
            let mut stream_ts = vec![0i64; streams.len()];
            for c in avi.chunks {
                let idx = c.stream_index as usize;
                if idx < samples.len() {
                    let dur = if streams[idx].major_type == MfMajorType::Video {
                        frame_dur_hns.max(1)
                    } else {
                        let bytes_per_sec = (streams[idx].sample_rate as i64)
                            * (streams[idx].channels as i64)
                            * ((streams[idx].bits_per_sample / 8).max(1) as i64);
                        if bytes_per_sec > 0 {
                            ((c.data.len() as i64) * 10_000_000) / bytes_per_sec
                        } else {
                            100_000
                        }
                    };
                    let ts = stream_ts[idx];
                    stream_ts[idx] += dur;
                    samples[idx].push(MfSample {
                        stream_index: c.stream_index,
                        timestamp_hns: ts,
                        duration_hns: dur,
                        data: c.data,
                    });
                }
            }
            let cursors = vec![0usize; streams.len()];
            return Ok(Self {
                streams,
                samples,
                cursors,
            });
        }

        if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
            let wav = parse_wav(bytes).map_err(|_| MediaError::InvalidFormat)?;
            let mt = MfMediaType::audio_pcm(
                wav.format.samples_per_sec,
                wav.format.channels,
                16,
            );
            let mut pcm16 = Vec::with_capacity(wav.samples.len() * 2);
            for s in wav.samples {
                let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                pcm16.extend_from_slice(&v.to_le_bytes());
            }
            let frames = pcm16.len() / ((wav.format.channels as usize) * 2).max(1);
            let dur = ((frames as i64) * 10_000_000) / (wav.format.samples_per_sec as i64).max(1);
            return Ok(Self {
                streams: vec![mt],
                samples: vec![vec![MfSample {
                    stream_index: 0,
                    timestamp_hns: 0,
                    duration_hns: dur,
                    data: pcm16,
                }]],
                cursors: vec![0],
            });
        }

        if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
            let img = decode_bmp(bytes)?;
            let mt = MfMediaType::video_rgb32(img.width, img.height, 1, 1);
            return Ok(Self {
                streams: vec![mt],
                samples: vec![vec![MfSample {
                    stream_index: 0,
                    timestamp_hns: 0,
                    duration_hns: 10_000_000,
                    data: img.rgba,
                }]],
                cursors: vec![0],
            });
        }

        if bytes.len() >= 8 && bytes[0..8] == PNG_SIG {
            let img = decode_png(bytes)?;
            let mt = MfMediaType::video_rgb32(img.width, img.height, 1, 1);
            return Ok(Self {
                streams: vec![mt],
                samples: vec![vec![MfSample {
                    stream_index: 0,
                    timestamp_hns: 0,
                    duration_hns: 10_000_000,
                    data: img.rgba,
                }]],
                cursors: vec![0],
            });
        }

        Err(MediaError::UnsupportedFormat)
    }

    pub fn get_stream_count(&self) -> usize {
        self.streams.len()
    }

    pub fn get_native_media_type(&self, stream_index: u32) -> Result<&MfMediaType, MediaError> {
        self.streams
            .get(stream_index as usize)
            .ok_or(MediaError::InvalidStreamIndex)
    }

    pub fn set_current_media_type(
        &mut self,
        stream_index: u32,
        media_type: MfMediaType,
    ) -> Result<(), MediaError> {
        let slot = self
            .streams
            .get_mut(stream_index as usize)
            .ok_or(MediaError::InvalidStreamIndex)?;
        *slot = media_type;
        Ok(())
    }

    pub fn set_current_position(&mut self, position_hns: i64) {
        for (idx, list) in self.samples.iter().enumerate() {
            let pos = list
                .iter()
                .position(|s| s.timestamp_hns >= position_hns)
                .unwrap_or(list.len());
            self.cursors[idx] = pos;
        }
    }

    pub fn read_sample(&mut self, stream_index: u32) -> Result<Option<MfSample>, MediaError> {
        let idx = stream_index as usize;
        if idx >= self.samples.len() {
            return Err(MediaError::InvalidStreamIndex);
        }
        let cursor = self.cursors[idx];
        if cursor >= self.samples[idx].len() {
            return Ok(None);
        }
        self.cursors[idx] += 1;
        Ok(Some(self.samples[idx][cursor].clone()))
    }
}

/// Media Foundation `IMFSinkWriter` that muxes written samples to AVI (if video present) or WAV.
#[derive(Debug, Clone)]
pub struct MfSinkWriter {
    streams: Vec<MfMediaType>,
    samples: Vec<MfSample>,
    writing: bool,
    finalized: bool,
}

impl Default for MfSinkWriter {
    fn default() -> Self {
        Self::new()
    }
}

impl MfSinkWriter {
    pub fn new() -> Self {
        Self {
            streams: Vec::new(),
            samples: Vec::new(),
            writing: false,
            finalized: false,
        }
    }

    pub fn add_stream(&mut self, media_type: MfMediaType) -> Result<u32, MediaError> {
        if self.writing || self.finalized {
            return Err(MediaError::InvalidState);
        }
        let idx = self.streams.len() as u32;
        self.streams.push(media_type);
        Ok(idx)
    }

    pub fn begin_writing(&mut self) -> Result<(), MediaError> {
        if self.streams.is_empty() || self.writing || self.finalized {
            return Err(MediaError::InvalidState);
        }
        self.writing = true;
        Ok(())
    }

    pub fn write_sample(&mut self, stream_index: u32, mut sample: MfSample) -> Result<(), MediaError> {
        if !self.writing || self.finalized {
            return Err(MediaError::InvalidState);
        }
        if (stream_index as usize) >= self.streams.len() {
            return Err(MediaError::InvalidStreamIndex);
        }
        sample.stream_index = stream_index;
        self.samples.push(sample);
        Ok(())
    }

    pub fn finalize(&mut self) -> Result<Vec<u8>, MediaError> {
        if !self.writing || self.finalized {
            return Err(MediaError::InvalidState);
        }
        self.writing = false;
        self.finalized = true;

        let has_video = self
            .streams
            .iter()
            .any(|s| s.major_type == MfMajorType::Video);
        if has_video {
            let mut avi_streams = Vec::new();
            let mut width = 0u32;
            let mut height = 0u32;
            let mut us_per_frame = 33_333u32;

            for (idx, s) in self.streams.iter().enumerate() {
                let count = self
                    .samples
                    .iter()
                    .filter(|sm| sm.stream_index == idx as u32)
                    .count() as u32;
                match s.major_type {
                    MfMajorType::Video => {
                        width = s.width;
                        height = s.height;
                        if s.fps_num > 0 {
                            us_per_frame = ((1_000_000u64 * (s.fps_den.max(1) as u64))
                                / (s.fps_num as u64)) as u32;
                        }
                        avi_streams.push(AviStreamHeader {
                            stream_type: AviStreamType::Video,
                            fourcc: *b"DIB ",
                            scale: s.fps_den.max(1),
                            rate: s.fps_num.max(1),
                            length: count,
                            width: s.width,
                            height: s.height,
                            audio_format: None,
                        });
                    }
                    MfMajorType::Audio => {
                        let wf = WaveFormatEx::pcm(s.sample_rate, s.channels, s.bits_per_sample);
                        avi_streams.push(AviStreamHeader {
                            stream_type: AviStreamType::Audio,
                            fourcc: [1, 0, 0, 0],
                            scale: 1,
                            rate: s.sample_rate.max(1),
                            length: count,
                            width: 0,
                            height: 0,
                            audio_format: Some(wf),
                        });
                    }
                }
            }

            let mut chunks = Vec::with_capacity(self.samples.len());
            for sm in &self.samples {
                let idx = sm.stream_index as usize;
                let d0 = b'0' + ((idx / 10) as u8);
                let d1 = b'0' + ((idx % 10) as u8);
                let kind = match self.streams[idx].major_type {
                    MfMajorType::Video => [d0, d1, b'd', b'b'],
                    MfMajorType::Audio => [d0, d1, b'w', b'b'],
                };
                chunks.push(AviChunk {
                    stream_index: sm.stream_index,
                    fourcc: kind,
                    data: sm.data.clone(),
                });
            }

            Ok(mux_avi(&AviContainer {
                width,
                height,
                micro_sec_per_frame: us_per_frame,
                streams: avi_streams,
                chunks,
            }))
        } else {
            // Audio-only: mux into PCM16 WAV
            let audio_mt = &self.streams[0];
            let mut f32_samples = Vec::new();
            for sm in &self.samples {
                for pair in sm.data.chunks_exact(2) {
                    let v = i16::from_le_bytes([pair[0], pair[1]]);
                    f32_samples.push((v as f32) / 32768.0);
                }
            }
            Ok(encode_wav_pcm16(
                audio_mt.sample_rate,
                audio_mt.channels,
                &f32_samples,
            ))
        }
    }
}

// ---------------------------------------------------------------------------
// DirectShow Filter Graph (IGraphBuilder + IMediaControl)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilterState {
    Stopped,
    Paused,
    Running,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinDirection {
    Input,
    Output,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilterPin {
    pub name: String,
    pub direction: PinDirection,
    pub media_type: Option<MfMajorType>,
    pub connected_to: Option<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilterKind {
    FileSource,
    AviSplitter,
    WavParser,
    VideoDecoder,
    AudioDecoder,
    VideoRenderer,
    AudioRenderer,
    Custom(String),
}

#[derive(Debug, Clone)]
pub struct FilterNode {
    pub id: usize,
    pub name: String,
    pub kind: FilterKind,
    pub pins: Vec<FilterPin>,
    pub samples_processed: usize,
}

/// DirectShow `IGraphBuilder` + `IMediaControl` filter graph.
#[derive(Debug, Clone)]
pub struct DirectShowGraph {
    filters: Vec<FilterNode>,
    state: FilterState,
    source_reader: Option<MfSourceReader>,
    pub rendered_video_frames: Vec<Vec<u8>>,
    pub rendered_audio_buffers: Vec<Vec<u8>>,
}

impl Default for DirectShowGraph {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectShowGraph {
    pub fn new() -> Self {
        Self {
            filters: Vec::new(),
            state: FilterState::Stopped,
            source_reader: None,
            rendered_video_frames: Vec::new(),
            rendered_audio_buffers: Vec::new(),
        }
    }

    /// `IGraphBuilder::AddFilter`.
    pub fn add_filter(&mut self, name: &str, kind: FilterKind, pins: Vec<FilterPin>) -> usize {
        let id = self.filters.len();
        self.filters.push(FilterNode {
            id,
            name: name.to_string(),
            kind,
            pins,
            samples_processed: 0,
        });
        id
    }

    /// `IGraphBuilder::FindFilterByName`.
    pub fn find_filter_by_name(&self, name: &str) -> Option<&FilterNode> {
        self.filters.iter().find(|f| f.name == name)
    }

    pub fn filters(&self) -> &[FilterNode] {
        &self.filters
    }

    /// `IGraphBuilder::Connect` between an output pin and an input pin.
    pub fn connect(
        &mut self,
        src_filter: usize,
        src_pin: usize,
        dst_filter: usize,
        dst_pin: usize,
    ) -> Result<(), MediaError> {
        let s_dir = self
            .filters
            .get(src_filter)
            .and_then(|f| f.pins.get(src_pin))
            .ok_or(MediaError::PinNotFound)?
            .direction;
        let d_dir = self
            .filters
            .get(dst_filter)
            .and_then(|f| f.pins.get(dst_pin))
            .ok_or(MediaError::PinNotFound)?
            .direction;
        if s_dir != PinDirection::Output || d_dir != PinDirection::Input {
            return Err(MediaError::InvalidFormat);
        }
        self.filters[src_filter].pins[src_pin].connected_to = Some((dst_filter, dst_pin));
        self.filters[dst_filter].pins[dst_pin].connected_to = Some((src_filter, src_pin));
        Ok(())
    }

    /// `IGraphBuilder::RenderFile` from an in-memory container payload.
    /// Automatically builds Source -> Splitter -> Decoder -> Renderer chains.
    pub fn render_file(&mut self, filename: &str, data: &[u8]) -> Result<(), MediaError> {
        self.filters.clear();
        self.rendered_video_frames.clear();
        self.rendered_audio_buffers.clear();
        self.state = FilterState::Stopped;

        let reader = MfSourceReader::from_bytes(data)?;
        let src_id = self.add_filter(
            filename,
            FilterKind::FileSource,
            vec![FilterPin {
                name: "Output".to_string(),
                direction: PinDirection::Output,
                media_type: None,
                connected_to: None,
            }],
        );

        let is_avi = data.len() >= 12 && &data[8..12] == b"AVI ";
        let splitter_kind = if is_avi {
            FilterKind::AviSplitter
        } else {
            FilterKind::WavParser
        };
        let mut splitter_pins = vec![FilterPin {
            name: "Input".to_string(),
            direction: PinDirection::Input,
            media_type: None,
            connected_to: None,
        }];
        for idx in 0..reader.get_stream_count() {
            let mt = reader.get_native_media_type(idx as u32)?;
            splitter_pins.push(FilterPin {
                name: if mt.major_type == MfMajorType::Video {
                    "StreamVideo".to_string()
                } else {
                    "StreamAudio".to_string()
                },
                direction: PinDirection::Output,
                media_type: Some(mt.major_type),
                connected_to: None,
            });
        }
        let splitter_id = self.add_filter("Splitter", splitter_kind, splitter_pins);
        self.connect(src_id, 0, splitter_id, 0)?;

        for idx in 0..reader.get_stream_count() {
            let mt = reader.get_native_media_type(idx as u32)?;
            let out_pin_idx = idx + 1;
            match mt.major_type {
                MfMajorType::Video => {
                    let dec_id = self.add_filter(
                        "VideoDecoder",
                        FilterKind::VideoDecoder,
                        vec![
                            FilterPin {
                                name: "In".to_string(),
                                direction: PinDirection::Input,
                                media_type: Some(MfMajorType::Video),
                                connected_to: None,
                            },
                            FilterPin {
                                name: "Out".to_string(),
                                direction: PinDirection::Output,
                                media_type: Some(MfMajorType::Video),
                                connected_to: None,
                            },
                        ],
                    );
                    let ren_id = self.add_filter(
                        "VideoRenderer",
                        FilterKind::VideoRenderer,
                        vec![FilterPin {
                            name: "In".to_string(),
                            direction: PinDirection::Input,
                            media_type: Some(MfMajorType::Video),
                            connected_to: None,
                        }],
                    );
                    self.connect(splitter_id, out_pin_idx, dec_id, 0)?;
                    self.connect(dec_id, 1, ren_id, 0)?;
                }
                MfMajorType::Audio => {
                    let dec_id = self.add_filter(
                        "AudioDecoder",
                        FilterKind::AudioDecoder,
                        vec![
                            FilterPin {
                                name: "In".to_string(),
                                direction: PinDirection::Input,
                                media_type: Some(MfMajorType::Audio),
                                connected_to: None,
                            },
                            FilterPin {
                                name: "Out".to_string(),
                                direction: PinDirection::Output,
                                media_type: Some(MfMajorType::Audio),
                                connected_to: None,
                            },
                        ],
                    );
                    let ren_id = self.add_filter(
                        "DirectSoundAudioRenderer",
                        FilterKind::AudioRenderer,
                        vec![FilterPin {
                            name: "In".to_string(),
                            direction: PinDirection::Input,
                            media_type: Some(MfMajorType::Audio),
                            connected_to: None,
                        }],
                    );
                    self.connect(splitter_id, out_pin_idx, dec_id, 0)?;
                    self.connect(dec_id, 1, ren_id, 0)?;
                }
            }
        }

        self.source_reader = Some(reader);
        Ok(())
    }

    /// `IMediaControl::Run`.
    pub fn run(&mut self) -> Result<(), MediaError> {
        if self.filters.is_empty() {
            return Err(MediaError::InvalidState);
        }
        self.state = FilterState::Running;
        Ok(())
    }

    /// `IMediaControl::Pause`.
    pub fn pause(&mut self) -> Result<(), MediaError> {
        self.state = FilterState::Paused;
        Ok(())
    }

    /// `IMediaControl::Stop`.
    pub fn stop(&mut self) -> Result<(), MediaError> {
        self.state = FilterState::Stopped;
        if let Some(ref mut reader) = self.source_reader {
            reader.set_current_position(0);
        }
        Ok(())
    }

    /// `IMediaControl::GetState`.
    pub fn get_state(&self) -> FilterState {
        self.state
    }

    /// Pumps up to `max_samples` through the running graph into video and audio renderers.
    pub fn step_samples(&mut self, max_samples: usize) -> Result<usize, MediaError> {
        if self.state != FilterState::Running {
            return Err(MediaError::InvalidState);
        }
        let reader = self
            .source_reader
            .as_mut()
            .ok_or(MediaError::InvalidState)?;
        let stream_count = reader.get_stream_count();
        let mut pumped = 0usize;

        while pumped < max_samples {
            let mut any = false;
            for s_idx in 0..stream_count {
                if pumped >= max_samples {
                    break;
                }
                let major = reader.get_native_media_type(s_idx as u32)?.major_type;
                if let Some(sample) = reader.read_sample(s_idx as u32)? {
                    any = true;
                    pumped += 1;
                    for f in &mut self.filters {
                        match (&f.kind, major) {
                            (FilterKind::FileSource | FilterKind::AviSplitter | FilterKind::WavParser, _) => {
                                f.samples_processed += 1;
                            }
                            (FilterKind::VideoDecoder | FilterKind::VideoRenderer, MfMajorType::Video) => {
                                f.samples_processed += 1;
                            }
                            (FilterKind::AudioDecoder | FilterKind::AudioRenderer, MfMajorType::Audio) => {
                                f.samples_processed += 1;
                            }
                            _ => {}
                        }
                    }
                    match major {
                        MfMajorType::Video => self.rendered_video_frames.push(sample.data),
                        MfMajorType::Audio => self.rendered_audio_buffers.push(sample.data),
                    }
                }
            }
            if !any {
                break;
            }
        }
        Ok(pumped)
    }
}
