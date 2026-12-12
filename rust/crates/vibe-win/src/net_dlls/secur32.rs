//! `secur32.dll` SSPI security support provider runtime for vibeOS.
//!
//! Pure-Rust, zero-dependency implementation of SSPI (`EnumerateSecurityPackages`,
//! `AcquireCredentialsHandle`, `InitializeSecurityContext`, `AcceptSecurityContext`,
//! `EncryptMessage`, `DecryptMessage`, `QueryContextAttributes`, `DeleteSecurityContext`),
//! supporting `NTLM`, `Negotiate`, `Schannel`, and `Kerberos`, with MS-NLMP Type 1/2/3
//! wire encoding/decoding, RFC 1320 MD4, RFC 1321 MD5, RFC 2104 HMAC-MD5, and RC4 sealing.

use std::collections::BTreeMap;

// SSPI SECURITY_STATUS codes
pub const SEC_E_OK: i32 = 0x0000_0000;
pub const SEC_I_CONTINUE_NEEDED: i32 = 0x0009_0312;
pub const SEC_I_COMPLETE_NEEDED: i32 = 0x0009_0313;
pub const SEC_I_COMPLETE_AND_CONTINUE: i32 = 0x0009_0314;
pub const SEC_E_INVALID_HANDLE: i32 = 0x8009_0301u32 as i32;
pub const SEC_E_UNSUPPORTED_FUNCTION: i32 = 0x8009_0302u32 as i32;
pub const SEC_E_SECPKG_NOT_FOUND: i32 = 0x8009_0305u32 as i32;
pub const SEC_E_INVALID_TOKEN: i32 = 0x8009_0308u32 as i32;
pub const SEC_E_LOGON_DENIED: i32 = 0x8009_030Cu32 as i32;
pub const SEC_E_MESSAGE_ALTERED: i32 = 0x8009_030Fu32 as i32;
pub const SEC_E_OUT_OF_SEQUENCE: i32 = 0x8009_0310u32 as i32;
pub const SEC_E_INCOMPLETE_MESSAGE: i32 = 0x8009_0318u32 as i32;
pub const SEC_E_BUFFER_TOO_SMALL: i32 = 0x8009_0321u32 as i32;

// Credential usage flags
pub const SECPKG_CRED_INBOUND: u32 = 0x0000_0001;
pub const SECPKG_CRED_OUTBOUND: u32 = 0x0000_0002;
pub const SECPKG_CRED_BOTH: u32 = 0x0000_0003;

// Context requirement flags (ISC_REQ_* / ASC_REQ_*)
pub const ISC_REQ_DELEGATE: u32 = 0x0000_0001;
pub const ISC_REQ_MUTUAL_AUTH: u32 = 0x0000_0002;
pub const ISC_REQ_REPLAY_DETECT: u32 = 0x0000_0004;
pub const ISC_REQ_SEQUENCE_DETECT: u32 = 0x0000_0008;
pub const ISC_REQ_CONFIDENTIALITY: u32 = 0x0000_0010;
pub const ISC_REQ_INTEGRITY: u32 = 0x0001_0000;
pub const ISC_REQ_STREAM: u32 = 0x0000_8000;

// Security package capabilities
pub const SECPKG_FLAG_INTEGRITY: u32 = 0x0000_0001;
pub const SECPKG_FLAG_PRIVACY: u32 = 0x0000_0002;
pub const SECPKG_FLAG_TOKEN_ONLY: u32 = 0x0000_0004;
pub const SECPKG_FLAG_CONNECTION: u32 = 0x0000_0010;
pub const SECPKG_FLAG_MULTI_REQUIRED: u32 = 0x0000_0020;
pub const SECPKG_FLAG_MUTUAL_AUTH: u32 = 0x0000_0400;
pub const SECPKG_FLAG_STREAM: u32 = 0x0000_2000;

// MS-NLMP NTLM signature and message types
pub const NTLMSSP_SIGNATURE: &[u8; 8] = b"NTLMSSP\0";
pub const NTLM_MSG_NEGOTIATE: u32 = 1;
pub const NTLM_MSG_CHALLENGE: u32 = 2;
pub const NTLM_MSG_AUTHENTICATE: u32 = 3;

// MS-NLMP Negotiate flags
pub const NTLMSSP_NEGOTIATE_UNICODE: u32 = 0x0000_0001;
pub const NTLMSSP_NEGOTIATE_OEM: u32 = 0x0000_0002;
pub const NTLMSSP_REQUEST_TARGET: u32 = 0x0000_0004;
pub const NTLMSSP_NEGOTIATE_SIGN: u32 = 0x0000_0010;
pub const NTLMSSP_NEGOTIATE_SEAL: u32 = 0x0000_0020;
pub const NTLMSSP_NEGOTIATE_NTLM: u32 = 0x0000_0200;
pub const NTLMSSP_NEGOTIATE_ALWAYS_SIGN: u32 = 0x0000_8000;
pub const NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY: u32 = 0x0008_0000;
pub const NTLMSSP_NEGOTIATE_TARGET_INFO: u32 = 0x0080_0000;
pub const NTLMSSP_NEGOTIATE_128: u32 = 0x2000_0000;
pub const NTLMSSP_NEGOTIATE_KEY_EXCH: u32 = 0x4000_0000;
pub const NTLMSSP_NEGOTIATE_56: u32 = 0x8000_0000;

// AV_PAIR IDs for NTLMv2 target info
pub const MSV_AV_EOL: u16 = 0x0000;
pub const MSV_AV_NB_COMPUTER_NAME: u16 = 0x0001;
pub const MSV_AV_NB_DOMAIN_NAME: u16 = 0x0002;
pub const MSV_AV_DNS_COMPUTER_NAME: u16 = 0x0003;
pub const MSV_AV_DNS_DOMAIN_NAME: u16 = 0x0004;
pub const MSV_AV_TIMESTAMP: u16 = 0x0007;

/// Opaque SSPI credential handle (`CredHandle`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CredHandle(pub u64);

/// Opaque SSPI security context handle (`CtxtHandle`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CtxtHandle(pub u64);

/// Security package descriptor (`SecPkgInfoW`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecPkgInfo {
    pub capabilities: u32,
    pub version: u16,
    pub rpc_id: u16,
    pub max_token: u32,
    pub name: String,
    pub comment: String,
}

/// Caller credentials (`SEC_WINNT_AUTH_IDENTITY`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthIdentity {
    pub user: String,
    pub domain: String,
    pub password: String,
}

/// Result of `InitializeSecurityContext` or `AcceptSecurityContext`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextStepResult {
    pub status: i32,
    pub context: CtxtHandle,
    pub output_token: Vec<u8>,
    pub context_attr: u32,
}

/// Sealed/signed message produced by `EncryptMessage` and consumed by `DecryptMessage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SealedMessage {
    pub signature: Vec<u8>,
    pub ciphertext: Vec<u8>,
    pub qop: u32,
}

/// Attribute selector for `QueryContextAttributes`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecPkgAttr {
    Sizes,
    Names,
    TargetName,
    NegotiationInfo,
    SessionKey,
    StreamSizes,
    ConnectionInfo,
}

/// `SecPkgContext_Sizes`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SecPkgContextSizes {
    pub max_token: u32,
    pub max_signature: u32,
    pub block_size: u32,
    pub security_trailer: u32,
}

/// `SecPkgContext_StreamSizes` (used by Schannel).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SecPkgContextStreamSizes {
    pub header: u32,
    pub trailer: u32,
    pub maximum_message: u32,
    pub buffers: u32,
    pub block_size: u32,
}

/// `SecPkgContext_ConnectionInfo` (used by Schannel).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SecPkgContextConnectionInfo {
    pub protocol: u32,
    pub ai_cipher: u32,
    pub cipher_strength: u32,
    pub ai_hash: u32,
    pub hash_strength: u32,
    pub ai_exch: u32,
    pub exch_strength: u32,
}

/// Returned attribute payload from `QueryContextAttributes`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextAttribute {
    Sizes(SecPkgContextSizes),
    Names(String),
    TargetName(String),
    NegotiationInfo {
        package_name: String,
        completed: bool,
    },
    SessionKey(Vec<u8>),
    StreamSizes(SecPkgContextStreamSizes),
    ConnectionInfo(SecPkgContextConnectionInfo),
}

// ============================================================================
// NTLM (MS-NLMP) wire messages
// ============================================================================

/// NTLM Type 1 Negotiate message (`NEGOTIATE_MESSAGE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtlmNegotiateMessage {
    pub flags: u32,
    pub domain: Option<String>,
    pub workstation: Option<String>,
}

/// NTLMv2 target info AV_PAIR entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtlmAvPair {
    pub av_id: u16,
    pub value: Vec<u8>,
}

/// NTLM Type 2 Challenge message (`CHALLENGE_MESSAGE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtlmChallengeMessage {
    pub target_name: String,
    pub flags: u32,
    pub server_challenge: [u8; 8],
    pub target_info: Vec<NtlmAvPair>,
}

/// NTLM Type 3 Authenticate message (`AUTHENTICATE_MESSAGE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtlmAuthenticateMessage {
    pub lm_challenge_response: Vec<u8>,
    pub nt_challenge_response: Vec<u8>,
    pub domain_name: String,
    pub user_name: String,
    pub workstation: String,
    pub encrypted_random_session_key: Vec<u8>,
    pub flags: u32,
}

fn encode_utf16le(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out
}

fn decode_utf16le(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
    }
    String::from_utf16_lossy(&units)
}

fn write_sec_buf(buf: &mut [u8], len: usize, offset: usize) {
    let l = len as u16;
    buf[0..2].copy_from_slice(&l.to_le_bytes());
    buf[2..4].copy_from_slice(&l.to_le_bytes());
    buf[4..8].copy_from_slice(&(offset as u32).to_le_bytes());
}

fn read_sec_buf<'a>(msg: &'a [u8], field_offset: usize) -> Result<&'a [u8], i32> {
    if msg.len() < field_offset + 8 {
        return Err(SEC_E_INVALID_TOKEN);
    }
    let len = u16::from_le_bytes([msg[field_offset], msg[field_offset + 1]]) as usize;
    let off = u32::from_le_bytes([
        msg[field_offset + 4],
        msg[field_offset + 5],
        msg[field_offset + 6],
        msg[field_offset + 7],
    ]) as usize;
    if len == 0 {
        return Ok(&[]);
    }
    if off.checked_add(len).is_none_or(|end| end > msg.len()) {
        return Err(SEC_E_INVALID_TOKEN);
    }
    Ok(&msg[off..off + len])
}

/// Encode AV_PAIR list with terminating `MsvAvEOL`.
pub fn encode_av_pairs(pairs: &[NtlmAvPair]) -> Vec<u8> {
    let mut out = Vec::new();
    for p in pairs {
        if p.av_id == MSV_AV_EOL {
            continue;
        }
        out.extend_from_slice(&p.av_id.to_le_bytes());
        out.extend_from_slice(&(p.value.len() as u16).to_le_bytes());
        out.extend_from_slice(&p.value);
    }
    out.extend_from_slice(&MSV_AV_EOL.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Decode AV_PAIR list up to `MsvAvEOL`.
pub fn decode_av_pairs(bytes: &[u8]) -> Result<Vec<NtlmAvPair>, i32> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 4 <= bytes.len() {
        let av_id = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
        let av_len = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]) as usize;
        pos += 4;
        if av_id == MSV_AV_EOL {
            break;
        }
        if pos + av_len > bytes.len() {
            return Err(SEC_E_INVALID_TOKEN);
        }
        out.push(NtlmAvPair {
            av_id,
            value: bytes[pos..pos + av_len].to_vec(),
        });
        pos += av_len;
    }
    Ok(out)
}

impl NtlmNegotiateMessage {
    /// Encode to MS-NLMP Type 1 wire bytes.
    pub fn encode(&self) -> Vec<u8> {
        let domain_bytes = self
            .domain
            .as_deref()
            .map(|s| s.as_bytes().to_vec())
            .unwrap_or_default();
        let ws_bytes = self
            .workstation
            .as_deref()
            .map(|s| s.as_bytes().to_vec())
            .unwrap_or_default();

        let header_len = 32usize;
        let domain_off = header_len;
        let ws_off = domain_off + domain_bytes.len();
        let mut out = vec![0u8; ws_off + ws_bytes.len()];
        out[0..8].copy_from_slice(NTLMSSP_SIGNATURE);
        out[8..12].copy_from_slice(&NTLM_MSG_NEGOTIATE.to_le_bytes());
        out[12..16].copy_from_slice(&self.flags.to_le_bytes());
        write_sec_buf(&mut out[16..24], domain_bytes.len(), domain_off);
        write_sec_buf(&mut out[24..32], ws_bytes.len(), ws_off);
        out[domain_off..ws_off].copy_from_slice(&domain_bytes);
        out[ws_off..].copy_from_slice(&ws_bytes);
        out
    }

    /// Decode from MS-NLMP Type 1 wire bytes.
    pub fn decode(bytes: &[u8]) -> Result<Self, i32> {
        if bytes.len() < 16 || &bytes[0..8] != NTLMSSP_SIGNATURE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let msg_type = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        if msg_type != NTLM_MSG_NEGOTIATE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let flags = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let (domain, workstation) = if bytes.len() >= 32 {
            let d = read_sec_buf(bytes, 16)?;
            let w = read_sec_buf(bytes, 24)?;
            (
                (!d.is_empty()).then(|| String::from_utf8_lossy(d).into_owned()),
                (!w.is_empty()).then(|| String::from_utf8_lossy(w).into_owned()),
            )
        } else {
            (None, None)
        };
        Ok(Self {
            flags,
            domain,
            workstation,
        })
    }
}

impl NtlmChallengeMessage {
    /// Encode to MS-NLMP Type 2 wire bytes.
    pub fn encode(&self) -> Vec<u8> {
        let unicode = (self.flags & NTLMSSP_NEGOTIATE_UNICODE) != 0;
        let target_bytes = if unicode {
            encode_utf16le(&self.target_name)
        } else {
            self.target_name.as_bytes().to_vec()
        };
        let info_bytes = if self.target_info.is_empty() {
            Vec::new()
        } else {
            encode_av_pairs(&self.target_info)
        };

        let header_len = 48usize;
        let target_off = header_len;
        let info_off = target_off + target_bytes.len();
        let mut out = vec![0u8; info_off + info_bytes.len()];
        out[0..8].copy_from_slice(NTLMSSP_SIGNATURE);
        out[8..12].copy_from_slice(&NTLM_MSG_CHALLENGE.to_le_bytes());
        write_sec_buf(&mut out[12..20], target_bytes.len(), target_off);
        out[20..24].copy_from_slice(&self.flags.to_le_bytes());
        out[24..32].copy_from_slice(&self.server_challenge);
        // 32..40 reserved (zero)
        write_sec_buf(&mut out[40..48], info_bytes.len(), info_off);
        out[target_off..info_off].copy_from_slice(&target_bytes);
        out[info_off..].copy_from_slice(&info_bytes);
        out
    }

    /// Decode from MS-NLMP Type 2 wire bytes.
    pub fn decode(bytes: &[u8]) -> Result<Self, i32> {
        if bytes.len() < 32 || &bytes[0..8] != NTLMSSP_SIGNATURE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let msg_type = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        if msg_type != NTLM_MSG_CHALLENGE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let flags = u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        let unicode = (flags & NTLMSSP_NEGOTIATE_UNICODE) != 0;
        let target_raw = read_sec_buf(bytes, 12)?;
        let target_name = if unicode {
            decode_utf16le(target_raw)
        } else {
            String::from_utf8_lossy(target_raw).into_owned()
        };
        let mut server_challenge = [0u8; 8];
        server_challenge.copy_from_slice(&bytes[24..32]);
        let target_info = if bytes.len() >= 48 {
            let info_raw = read_sec_buf(bytes, 40)?;
            if info_raw.is_empty() {
                Vec::new()
            } else {
                decode_av_pairs(info_raw)?
            }
        } else {
            Vec::new()
        };
        Ok(Self {
            target_name,
            flags,
            server_challenge,
            target_info,
        })
    }
}

impl NtlmAuthenticateMessage {
    /// Encode to MS-NLMP Type 3 wire bytes.
    pub fn encode(&self) -> Vec<u8> {
        let unicode = (self.flags & NTLMSSP_NEGOTIATE_UNICODE) != 0;
        let dom = if unicode {
            encode_utf16le(&self.domain_name)
        } else {
            self.domain_name.as_bytes().to_vec()
        };
        let usr = if unicode {
            encode_utf16le(&self.user_name)
        } else {
            self.user_name.as_bytes().to_vec()
        };
        let ws = if unicode {
            encode_utf16le(&self.workstation)
        } else {
            self.workstation.as_bytes().to_vec()
        };

        let header_len = 64usize;
        let dom_off = header_len;
        let usr_off = dom_off + dom.len();
        let ws_off = usr_off + usr.len();
        let lm_off = ws_off + ws.len();
        let nt_off = lm_off + self.lm_challenge_response.len();
        let key_off = nt_off + self.nt_challenge_response.len();
        let total = key_off + self.encrypted_random_session_key.len();

        let mut out = vec![0u8; total];
        out[0..8].copy_from_slice(NTLMSSP_SIGNATURE);
        out[8..12].copy_from_slice(&NTLM_MSG_AUTHENTICATE.to_le_bytes());
        write_sec_buf(&mut out[12..20], self.lm_challenge_response.len(), lm_off);
        write_sec_buf(&mut out[20..28], self.nt_challenge_response.len(), nt_off);
        write_sec_buf(&mut out[28..36], dom.len(), dom_off);
        write_sec_buf(&mut out[36..44], usr.len(), usr_off);
        write_sec_buf(&mut out[44..52], ws.len(), ws_off);
        write_sec_buf(
            &mut out[52..60],
            self.encrypted_random_session_key.len(),
            key_off,
        );
        out[60..64].copy_from_slice(&self.flags.to_le_bytes());

        out[dom_off..usr_off].copy_from_slice(&dom);
        out[usr_off..ws_off].copy_from_slice(&usr);
        out[ws_off..lm_off].copy_from_slice(&ws);
        out[lm_off..nt_off].copy_from_slice(&self.lm_challenge_response);
        out[nt_off..key_off].copy_from_slice(&self.nt_challenge_response);
        out[key_off..total].copy_from_slice(&self.encrypted_random_session_key);
        out
    }

    /// Decode from MS-NLMP Type 3 wire bytes.
    pub fn decode(bytes: &[u8]) -> Result<Self, i32> {
        if bytes.len() < 64 || &bytes[0..8] != NTLMSSP_SIGNATURE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let msg_type = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        if msg_type != NTLM_MSG_AUTHENTICATE {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let flags = u32::from_le_bytes([bytes[60], bytes[61], bytes[62], bytes[63]]);
        let unicode = (flags & NTLMSSP_NEGOTIATE_UNICODE) != 0;

        let lm = read_sec_buf(bytes, 12)?.to_vec();
        let nt = read_sec_buf(bytes, 20)?.to_vec();
        let dom_raw = read_sec_buf(bytes, 28)?;
        let usr_raw = read_sec_buf(bytes, 36)?;
        let ws_raw = read_sec_buf(bytes, 44)?;
        let key = read_sec_buf(bytes, 52)?.to_vec();

        let decode_str = |raw: &[u8]| {
            if unicode {
                decode_utf16le(raw)
            } else {
                String::from_utf8_lossy(raw).into_owned()
            }
        };

        Ok(Self {
            lm_challenge_response: lm,
            nt_challenge_response: nt,
            domain_name: decode_str(dom_raw),
            user_name: decode_str(usr_raw),
            workstation: decode_str(ws_raw),
            encrypted_random_session_key: key,
            flags,
        })
    }
}

// ============================================================================
// Pure-Rust crypto primitives: MD4, MD5, HMAC-MD5, RC4, NTLMv2 KDF
// ============================================================================

/// Compute RFC 1320 MD4 digest.
pub fn md4(input: &[u8]) -> [u8; 16] {
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x6745_2301;
    let mut b0: u32 = 0xEFCD_AB89;
    let mut c0: u32 = 0x98BA_DCFE;
    let mut d0: u32 = 0x1032_5476;

    for chunk in msg.chunks_exact(64) {
        let mut x = [0u32; 16];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            x[i] = u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);

        // Round 1
        let r1 = [
            (0, 3),
            (1, 7),
            (2, 11),
            (3, 19),
            (4, 3),
            (5, 7),
            (6, 11),
            (7, 19),
            (8, 3),
            (9, 7),
            (10, 11),
            (11, 19),
            (12, 3),
            (13, 7),
            (14, 11),
            (15, 19),
        ];
        for (idx, &(k, s)) in r1.iter().enumerate() {
            let f = (b & c) | ((!b) & d);
            let tmp = a.wrapping_add(f).wrapping_add(x[k]).rotate_left(s);
            a = d;
            d = c;
            c = b;
            b = tmp;
            let _ = idx;
        }

        // Round 2
        let r2 = [
            (0, 3),
            (4, 5),
            (8, 9),
            (12, 13),
            (1, 3),
            (5, 5),
            (9, 9),
            (13, 13),
            (2, 3),
            (6, 5),
            (10, 9),
            (14, 13),
            (3, 3),
            (7, 5),
            (11, 9),
            (15, 13),
        ];
        for &(k, s) in &r2 {
            let g = (b & c) | (b & d) | (c & d);
            let tmp = a
                .wrapping_add(g)
                .wrapping_add(x[k])
                .wrapping_add(0x5A82_7999)
                .rotate_left(s);
            a = d;
            d = c;
            c = b;
            b = tmp;
        }

        // Round 3
        let r3 = [
            (0, 3),
            (8, 9),
            (4, 11),
            (12, 15),
            (2, 3),
            (10, 9),
            (6, 11),
            (14, 15),
            (1, 3),
            (9, 9),
            (5, 11),
            (13, 15),
            (3, 3),
            (11, 9),
            (7, 11),
            (15, 15),
        ];
        for &(k, s) in &r3 {
            let h = b ^ c ^ d;
            let tmp = a
                .wrapping_add(h)
                .wrapping_add(x[k])
                .wrapping_add(0x6ED9_EBA1)
                .rotate_left(s);
            a = d;
            d = c;
            c = b;
            b = tmp;
        }

        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

/// Compute RFC 1321 MD5 digest.
pub fn md5(input: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xD76A_A478, 0xE8C7_B756, 0x2420_70DB, 0xC1BD_CEEE, 0xF57C_0FAF, 0x4787_C62A,
        0xA830_4613, 0xFD46_9501, 0x6980_98D8, 0x8B44_F7AF, 0xFFFF_5BB1, 0x895C_D7BE,
        0x6B90_1122, 0xFD98_7193, 0xA679_438E, 0x49B4_0821, 0xF61E_2562, 0xC040_B340,
        0x265E_5A51, 0xE9B6_C7AA, 0xD62F_105D, 0x0244_1453, 0xD8A1_E681, 0xE7D3_FBC8,
        0x21E1_CDE6, 0xC337_07D6, 0xF4D5_0D87, 0x455A_14ED, 0xA9E3_E905, 0xFCEF_A3F8,
        0x676F_02D9, 0x8D2A_4C8A, 0xFFFA_3942, 0x8771_F681, 0x6D9D_6122, 0xFDE5_380C,
        0xA4BE_EA44, 0x4BDE_CFA9, 0xF6BB_4B60, 0xBEBF_BC70, 0x289B_7EC6, 0xEAA1_27FA,
        0xD4EF_3085, 0x0488_1D05, 0xD9D4_D039, 0xE6DB_99E5, 0x1FA2_7CF8, 0xC4AC_5665,
        0xF429_2244, 0x432A_FF97, 0xAB94_23A7, 0xFC93_A039, 0x655B_59C3, 0x8F0C_CC92,
        0xFFEF_F47D, 0x8584_5DD1, 0x6FA8_7E4F, 0xFE2C_E6E0, 0xA301_4314, 0x4E08_11A1,
        0xF753_7E82, 0xBD3A_F235, 0x2AD7_D2BB, 0xEB86_D391,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x6745_2301;
    let mut b0: u32 = 0xEFCD_AB89;
    let mut c0: u32 = 0x98BA_DCFE;
    let mut d0: u32 = 0x1032_5476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            m[i] = u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let next_d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = d;
            d = next_d;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

/// Compute RFC 2104 HMAC-MD5.
pub fn hmac_md5(key: &[u8], data: &[u8]) -> [u8; 16] {
    let mut key_block = [0u8; 64];
    if key.len() > 64 {
        key_block[..16].copy_from_slice(&md5(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5Cu8; 64];
    for i in 0..64 {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Vec::with_capacity(64 + data.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(data);
    let inner_hash = md5(&inner);

    let mut outer = [0u8; 80];
    outer[..64].copy_from_slice(&opad);
    outer[64..80].copy_from_slice(&inner_hash);
    md5(&outer)
}

/// Apply RC4 stream cipher (symmetric encrypt/decrypt).
pub fn rc4_apply(key: &[u8], data: &[u8]) -> Vec<u8> {
    if key.is_empty() {
        return data.to_vec();
    }
    let mut s = [0u8; 256];
    for (i, slot) in s.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let mut i: u8 = 0;
    let mut j: u8 = 0;
    let mut out = Vec::with_capacity(data.len());
    for &b in data {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[s[i as usize].wrapping_add(s[j as usize]) as usize];
        out.push(b ^ k);
    }
    out
}

/// Compute NTLM NT password hash: `MD4(UTF-16LE(password))`.
pub fn ntlm_nt_hash(password: &str) -> [u8; 16] {
    md4(&encode_utf16le(password))
}

/// Compute NTLMv2 response (`NTProofStr || blob`) and 16-byte `SessionBaseKey`.
pub fn compute_ntlmv2_response(
    nt_hash: &[u8; 16],
    user: &str,
    domain: &str,
    server_challenge: &[u8; 8],
    client_challenge: &[u8; 8],
    timestamp: u64,
    target_info_raw: &[u8],
) -> (Vec<u8>, [u8; 16]) {
    let mut user_dom = user.to_uppercase();
    user_dom.push_str(domain);
    let response_key_nt = hmac_md5(nt_hash, &encode_utf16le(&user_dom));

    // NTLMv2 client blob: RespType(1) HiRespType(1) Reserved(6) TimeStamp(8)
    // ClientChallenge(8) Reserved(4) TargetInfo(...) Reserved(4)
    let mut blob = Vec::with_capacity(28 + target_info_raw.len() + 4);
    blob.push(1);
    blob.push(1);
    blob.extend_from_slice(&[0u8; 6]);
    blob.extend_from_slice(&timestamp.to_le_bytes());
    blob.extend_from_slice(client_challenge);
    blob.extend_from_slice(&[0u8; 4]);
    blob.extend_from_slice(target_info_raw);
    blob.extend_from_slice(&[0u8; 4]);

    let mut proof_input = Vec::with_capacity(8 + blob.len());
    proof_input.extend_from_slice(server_challenge);
    proof_input.extend_from_slice(&blob);
    let nt_proof_str = hmac_md5(&response_key_nt, &proof_input);
    let session_base_key = hmac_md5(&response_key_nt, &nt_proof_str);

    let mut nt_response = Vec::with_capacity(16 + blob.len());
    nt_response.extend_from_slice(&nt_proof_str);
    nt_response.extend_from_slice(&blob);
    (nt_response, session_base_key)
}

fn derive_direction_keys(session_key: &[u8; 16], label: &[u8]) -> [u8; 16] {
    let mut buf = Vec::with_capacity(16 + label.len());
    buf.extend_from_slice(session_key);
    buf.extend_from_slice(label);
    md5(&buf)
}

// ============================================================================
// SSPI Engine (`secur32.dll`)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PackageKind {
    Ntlm,
    Negotiate,
    Schannel,
    Kerberos,
}

impl PackageKind {
    fn from_name(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "ntlm" => Some(Self::Ntlm),
            "negotiate" => Some(Self::Negotiate),
            "schannel" | "microsoft unified security protocol provider" => Some(Self::Schannel),
            "kerberos" => Some(Self::Kerberos),
            _ => None,
        }
    }

    fn as_str(&self) -> &'static str {
        match self {
            Self::Ntlm => "NTLM",
            Self::Negotiate => "Negotiate",
            Self::Schannel => "Schannel",
            Self::Kerberos => "Kerberos",
        }
    }
}

#[derive(Debug, Clone)]
struct CredEntry {
    package: PackageKind,
    cred_use: u32,
    principal: String,
    identity: Option<AuthIdentity>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContextRole {
    Client,
    Server,
}

#[derive(Debug, Clone)]
struct SecurityContext {
    package: PackageKind,
    role: ContextRole,
    completed: bool,
    step: u8,
    principal: String,
    target_name: String,
    context_attr: u32,
    server_challenge: [u8; 8],
    client_random: [u8; 16],
    server_random: [u8; 16],
    session_key: [u8; 16],
    send_sign_key: [u8; 16],
    recv_sign_key: [u8; 16],
    send_seal_key: [u8; 16],
    recv_seal_key: [u8; 16],
    send_seq: u32,
    recv_seq: u32,
}

/// `secur32.dll` SSPI security provider engine.
#[derive(Debug, Clone)]
pub struct SspiEngine {
    server_name: String,
    domain_name: String,
    dns_domain: String,
    next_cred: u64,
    next_ctx: u64,
    nonce_counter: u64,
    accounts: BTreeMap<(String, String), [u8; 16]>,
    creds: BTreeMap<CredHandle, CredEntry>,
    contexts: BTreeMap<CtxtHandle, SecurityContext>,
}

impl Default for SspiEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SspiEngine {
    /// Create a new `SspiEngine` with default vibeOS domain metadata.
    pub fn new() -> Self {
        let mut engine = Self {
            server_name: "VIBEOS-PC".to_string(),
            domain_name: "WORKGROUP".to_string(),
            dns_domain: "vibeos.local".to_string(),
            next_cred: 1,
            next_ctx: 1,
            nonce_counter: 1,
            accounts: BTreeMap::new(),
            creds: BTreeMap::new(),
            contexts: BTreeMap::new(),
        };
        engine.register_account("WORKGROUP", "Administrator", "admin");
        engine.register_account("WORKGROUP", "vida", "vibeos");
        engine
    }

    /// Register a local or domain account (stores its NT hash) for server-side NTLM verification.
    pub fn register_account(&mut self, domain: &str, user: &str, password: &str) {
        self.accounts.insert(
            (domain.to_ascii_uppercase(), user.to_ascii_uppercase()),
            ntlm_nt_hash(password),
        );
    }

    fn next_nonce8(&mut self) -> [u8; 8] {
        let n = self.nonce_counter;
        self.nonce_counter = self.nonce_counter.wrapping_add(1);
        let h = md5(&n.to_le_bytes());
        let mut out = [0u8; 8];
        out.copy_from_slice(&h[0..8]);
        out
    }

    fn next_nonce16(&mut self) -> [u8; 16] {
        let n = self.nonce_counter;
        self.nonce_counter = self.nonce_counter.wrapping_add(1);
        md5(&n.to_le_bytes())
    }

    /// `EnumerateSecurityPackages`.
    pub fn enumerate_security_packages(&self) -> Vec<SecPkgInfo> {
        vec![
            SecPkgInfo {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MULTI_REQUIRED,
                version: 1,
                rpc_id: 10,
                max_token: 2888,
                name: "NTLM".to_string(),
                comment: "NTLM Security Package".to_string(),
            },
            SecPkgInfo {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MULTI_REQUIRED
                    | SECPKG_FLAG_MUTUAL_AUTH,
                version: 1,
                rpc_id: 9,
                max_token: 12_288,
                name: "Negotiate".to_string(),
                comment: "Microsoft Package Negotiator".to_string(),
            },
            SecPkgInfo {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_STREAM
                    | SECPKG_FLAG_MUTUAL_AUTH,
                version: 1,
                rpc_id: 14,
                max_token: 24_576,
                name: "Schannel".to_string(),
                comment: "Schannel Security Package".to_string(),
            },
            SecPkgInfo {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MUTUAL_AUTH,
                version: 1,
                rpc_id: 16,
                max_token: 48_000,
                name: "Kerberos".to_string(),
                comment: "Microsoft Kerberos V1.0".to_string(),
            },
        ]
    }

    /// `AcquireCredentialsHandle`.
    pub fn acquire_credentials_handle(
        &mut self,
        principal: Option<&str>,
        package_name: &str,
        cred_use: u32,
        auth_identity: Option<AuthIdentity>,
    ) -> Result<CredHandle, i32> {
        let Some(package) = PackageKind::from_name(package_name) else {
            return Err(SEC_E_SECPKG_NOT_FOUND);
        };
        if cred_use == 0 || (cred_use & !SECPKG_CRED_BOTH) != 0 {
            return Err(SEC_E_UNSUPPORTED_FUNCTION);
        }
        let handle = CredHandle(self.next_cred);
        self.next_cred += 1;
        let resolved_principal = principal
            .map(ToOwned::to_owned)
            .or_else(|| {
                auth_identity
                    .as_ref()
                    .map(|id| format!("{}\\{}", id.domain, id.user))
            })
            .unwrap_or_else(|| format!("{}\\Administrator", self.domain_name));
        self.creds.insert(
            handle,
            CredEntry {
                package,
                cred_use,
                principal: resolved_principal,
                identity: auth_identity,
            },
        );
        Ok(handle)
    }

    /// `FreeCredentialsHandle`.
    pub fn free_credentials_handle(&mut self, handle: CredHandle) -> i32 {
        if self.creds.remove(&handle).is_some() {
            SEC_E_OK
        } else {
            SEC_E_INVALID_HANDLE
        }
    }

    /// `DeleteSecurityContext`.
    pub fn delete_security_context(&mut self, handle: CtxtHandle) -> i32 {
        if self.contexts.remove(&handle).is_some() {
            SEC_E_OK
        } else {
            SEC_E_INVALID_HANDLE
        }
    }

    fn install_keys(ctx: &mut SecurityContext, session_key: [u8; 16]) {
        ctx.session_key = session_key;
        let c2s_sign = derive_direction_keys(&session_key, b"client-to-server-sign");
        let s2c_sign = derive_direction_keys(&session_key, b"server-to-client-sign");
        let c2s_seal = derive_direction_keys(&session_key, b"client-to-server-seal");
        let s2c_seal = derive_direction_keys(&session_key, b"server-to-client-seal");
        match ctx.role {
            ContextRole::Client => {
                ctx.send_sign_key = c2s_sign;
                ctx.recv_sign_key = s2c_sign;
                ctx.send_seal_key = c2s_seal;
                ctx.recv_seal_key = s2c_seal;
            }
            ContextRole::Server => {
                ctx.send_sign_key = s2c_sign;
                ctx.recv_sign_key = c2s_sign;
                ctx.send_seal_key = s2c_seal;
                ctx.recv_seal_key = c2s_seal;
            }
        }
    }

    /// `InitializeSecurityContext` (client side).
    pub fn initialize_security_context(
        &mut self,
        cred: CredHandle,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<ContextStepResult, i32> {
        let cred_entry = self.creds.get(&cred).cloned().ok_or(SEC_E_INVALID_HANDLE)?;
        if (cred_entry.cred_use & SECPKG_CRED_OUTBOUND) == 0 {
            return Err(SEC_E_INVALID_HANDLE);
        }

        match cred_entry.package {
            PackageKind::Ntlm | PackageKind::Negotiate => {
                self.isc_ntlm(cred_entry, existing_ctx, target_name, context_req, input_token)
            }
            PackageKind::Schannel => {
                self.isc_schannel(cred_entry, existing_ctx, target_name, context_req, input_token)
            }
            PackageKind::Kerberos => {
                self.isc_kerberos(cred_entry, existing_ctx, target_name, context_req, input_token)
            }
        }
    }

    fn isc_ntlm(
        &mut self,
        cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<ContextStepResult, i32> {
        match existing_ctx {
            None => {
                let flags = NTLMSSP_NEGOTIATE_UNICODE
                    | NTLMSSP_REQUEST_TARGET
                    | NTLMSSP_NEGOTIATE_SIGN
                    | NTLMSSP_NEGOTIATE_SEAL
                    | NTLMSSP_NEGOTIATE_NTLM
                    | NTLMSSP_NEGOTIATE_ALWAYS_SIGN
                    | NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY
                    | NTLMSSP_NEGOTIATE_128
                    | NTLMSSP_NEGOTIATE_56;
                let msg = NtlmNegotiateMessage {
                    flags,
                    domain: cred.identity.as_ref().map(|i| i.domain.clone()),
                    workstation: Some(self.server_name.clone()),
                };
                let ctx_h = CtxtHandle(self.next_ctx);
                self.next_ctx += 1;
                self.contexts.insert(
                    ctx_h,
                    SecurityContext {
                        package: cred.package,
                        role: ContextRole::Client,
                        completed: false,
                        step: 1,
                        principal: cred.principal,
                        target_name: target_name.to_string(),
                        context_attr: context_req,
                        server_challenge: [0u8; 8],
                        client_random: [0u8; 16],
                        server_random: [0u8; 16],
                        session_key: [0u8; 16],
                        send_sign_key: [0u8; 16],
                        recv_sign_key: [0u8; 16],
                        send_seal_key: [0u8; 16],
                        recv_seal_key: [0u8; 16],
                        send_seq: 0,
                        recv_seq: 0,
                    },
                );
                Ok(ContextStepResult {
                    status: SEC_I_CONTINUE_NEEDED,
                    context: ctx_h,
                    output_token: msg.encode(),
                    context_attr: context_req,
                })
            }
            Some(ctx_h) => {
                let token = input_token.ok_or(SEC_E_INVALID_TOKEN)?;
                let challenge = NtlmChallengeMessage::decode(token)?;
                let id = cred.identity.unwrap_or(AuthIdentity {
                    user: "Administrator".to_string(),
                    domain: self.domain_name.clone(),
                    password: "admin".to_string(),
                });
                let nt_hash = ntlm_nt_hash(&id.password);
                let client_challenge = self.next_nonce8();
                let target_info_raw = encode_av_pairs(&challenge.target_info);
                let timestamp: u64 = 0x01DB_3F00_0000_0000;
                let (nt_resp, session_base_key) = compute_ntlmv2_response(
                    &nt_hash,
                    &id.user,
                    &id.domain,
                    &challenge.server_challenge,
                    &client_challenge,
                    timestamp,
                    &target_info_raw,
                );

                let auth = NtlmAuthenticateMessage {
                    lm_challenge_response: vec![0u8; 24],
                    nt_challenge_response: nt_resp,
                    domain_name: id.domain.clone(),
                    user_name: id.user.clone(),
                    workstation: self.server_name.clone(),
                    encrypted_random_session_key: Vec::new(),
                    flags: challenge.flags,
                };

                let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
                ctx.server_challenge = challenge.server_challenge;
                ctx.principal = format!("{}\\{}", id.domain, id.user);
                ctx.completed = true;
                ctx.step = 2;
                Self::install_keys(ctx, session_base_key);

                Ok(ContextStepResult {
                    status: SEC_E_OK,
                    context: ctx_h,
                    output_token: auth.encode(),
                    context_attr: ctx.context_attr,
                })
            }
        }
    }

    fn isc_schannel(
        &mut self,
        cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<ContextStepResult, i32> {
        match existing_ctx {
            None => {
                let client_random = self.next_nonce16();
                let mut token = Vec::with_capacity(24 + target_name.len());
                // TLS 1.2 Handshake Record (0x16, 0x03, 0x03) + ClientHello marker (0x01)
                token.extend_from_slice(&[0x16, 0x03, 0x03, 0x01]);
                token.extend_from_slice(&client_random);
                token.extend_from_slice(&(target_name.len() as u16).to_be_bytes());
                token.extend_from_slice(target_name.as_bytes());

                let ctx_h = CtxtHandle(self.next_ctx);
                self.next_ctx += 1;
                self.contexts.insert(
                    ctx_h,
                    SecurityContext {
                        package: PackageKind::Schannel,
                        role: ContextRole::Client,
                        completed: false,
                        step: 1,
                        principal: cred.principal,
                        target_name: target_name.to_string(),
                        context_attr: context_req | ISC_REQ_STREAM,
                        server_challenge: [0u8; 8],
                        client_random,
                        server_random: [0u8; 16],
                        session_key: [0u8; 16],
                        send_sign_key: [0u8; 16],
                        recv_sign_key: [0u8; 16],
                        send_seal_key: [0u8; 16],
                        recv_seal_key: [0u8; 16],
                        send_seq: 0,
                        recv_seq: 0,
                    },
                );
                Ok(ContextStepResult {
                    status: SEC_I_CONTINUE_NEEDED,
                    context: ctx_h,
                    output_token: token,
                    context_attr: context_req | ISC_REQ_STREAM,
                })
            }
            Some(ctx_h) => {
                let token = input_token.ok_or(SEC_E_INVALID_TOKEN)?;
                if token.len() < 20 || token[0..4] != [0x16, 0x03, 0x03, 0x02] {
                    return Err(SEC_E_INVALID_TOKEN);
                }
                let mut server_random = [0u8; 16];
                server_random.copy_from_slice(&token[4..20]);

                let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
                ctx.server_random = server_random;
                let mut seed = [0u8; 32];
                seed[0..16].copy_from_slice(&ctx.client_random);
                seed[16..32].copy_from_slice(&server_random);
                let session_key = md5(&seed);
                Self::install_keys(ctx, session_key);
                ctx.completed = true;
                ctx.step = 2;

                // Emit Client Finished token (0x16, 0x03, 0x03, 0x14 + 16-byte verify_data)
                let verify = hmac_md5(&session_key, b"client finished");
                let mut out = Vec::with_capacity(20);
                out.extend_from_slice(&[0x16, 0x03, 0x03, 0x14]);
                out.extend_from_slice(&verify);

                Ok(ContextStepResult {
                    status: SEC_E_OK,
                    context: ctx_h,
                    output_token: out,
                    context_attr: ctx.context_attr,
                })
            }
        }
    }

    fn isc_kerberos(
        &mut self,
        cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<ContextStepResult, i32> {
        match existing_ctx {
            None => {
                let nonce = self.next_nonce16();
                let session_key = md5(&nonce);
                let mut token = Vec::new();
                token.extend_from_slice(b"KRB5APQ1");
                token.extend_from_slice(&session_key);
                token.extend_from_slice(&(cred.principal.len() as u16).to_le_bytes());
                token.extend_from_slice(cred.principal.as_bytes());
                token.extend_from_slice(&(target_name.len() as u16).to_le_bytes());
                token.extend_from_slice(target_name.as_bytes());

                let ctx_h = CtxtHandle(self.next_ctx);
                self.next_ctx += 1;
                let mutual = (context_req & ISC_REQ_MUTUAL_AUTH) != 0;
                let mut ctx = SecurityContext {
                    package: PackageKind::Kerberos,
                    role: ContextRole::Client,
                    completed: !mutual,
                    step: 1,
                    principal: cred.principal,
                    target_name: target_name.to_string(),
                    context_attr: context_req,
                    server_challenge: [0u8; 8],
                    client_random: nonce,
                    server_random: [0u8; 16],
                    session_key: [0u8; 16],
                    send_sign_key: [0u8; 16],
                    recv_sign_key: [0u8; 16],
                    send_seal_key: [0u8; 16],
                    recv_seal_key: [0u8; 16],
                    send_seq: 0,
                    recv_seq: 0,
                };
                Self::install_keys(&mut ctx, session_key);
                self.contexts.insert(ctx_h, ctx);
                Ok(ContextStepResult {
                    status: if mutual {
                        SEC_I_CONTINUE_NEEDED
                    } else {
                        SEC_E_OK
                    },
                    context: ctx_h,
                    output_token: token,
                    context_attr: context_req,
                })
            }
            Some(ctx_h) => {
                let token = input_token.ok_or(SEC_E_INVALID_TOKEN)?;
                if token.len() < 24 || &token[0..8] != b"KRB5APR1" {
                    return Err(SEC_E_INVALID_TOKEN);
                }
                let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
                let expected = hmac_md5(&ctx.session_key, b"kerberos-ap-rep");
                if &token[8..24] != expected.as_slice() {
                    return Err(SEC_E_LOGON_DENIED);
                }
                ctx.completed = true;
                ctx.step = 2;
                Ok(ContextStepResult {
                    status: SEC_E_OK,
                    context: ctx_h,
                    output_token: Vec::new(),
                    context_attr: ctx.context_attr,
                })
            }
        }
    }

    /// `AcceptSecurityContext` (server side).
    pub fn accept_security_context(
        &mut self,
        cred: CredHandle,
        existing_ctx: Option<CtxtHandle>,
        input_token: &[u8],
        context_req: u32,
    ) -> Result<ContextStepResult, i32> {
        let cred_entry = self.creds.get(&cred).cloned().ok_or(SEC_E_INVALID_HANDLE)?;
        if (cred_entry.cred_use & SECPKG_CRED_INBOUND) == 0 {
            return Err(SEC_E_INVALID_HANDLE);
        }

        match cred_entry.package {
            PackageKind::Ntlm | PackageKind::Negotiate => {
                self.asc_ntlm(cred_entry, existing_ctx, input_token, context_req)
            }
            PackageKind::Schannel => {
                self.asc_schannel(cred_entry, existing_ctx, input_token, context_req)
            }
            PackageKind::Kerberos => {
                self.asc_kerberos(cred_entry, existing_ctx, input_token, context_req)
            }
        }
    }

    fn asc_ntlm(
        &mut self,
        cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        input_token: &[u8],
        context_req: u32,
    ) -> Result<ContextStepResult, i32> {
        match existing_ctx {
            None => {
                let neg = NtlmNegotiateMessage::decode(input_token)?;
                let server_challenge = self.next_nonce8();
                let flags = (neg.flags
                    & (NTLMSSP_NEGOTIATE_UNICODE
                        | NTLMSSP_NEGOTIATE_OEM
                        | NTLMSSP_NEGOTIATE_SIGN
                        | NTLMSSP_NEGOTIATE_SEAL
                        | NTLMSSP_NEGOTIATE_NTLM
                        | NTLMSSP_NEGOTIATE_ALWAYS_SIGN
                        | NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY
                        | NTLMSSP_NEGOTIATE_128
                        | NTLMSSP_NEGOTIATE_56))
                    | NTLMSSP_NEGOTIATE_TARGET_INFO
                    | NTLMSSP_REQUEST_TARGET;

                let target_info = vec![
                    NtlmAvPair {
                        av_id: MSV_AV_NB_DOMAIN_NAME,
                        value: encode_utf16le(&self.domain_name),
                    },
                    NtlmAvPair {
                        av_id: MSV_AV_NB_COMPUTER_NAME,
                        value: encode_utf16le(&self.server_name),
                    },
                    NtlmAvPair {
                        av_id: MSV_AV_DNS_DOMAIN_NAME,
                        value: encode_utf16le(&self.dns_domain),
                    },
                    NtlmAvPair {
                        av_id: MSV_AV_DNS_COMPUTER_NAME,
                        value: encode_utf16le(&format!("{}.{}", self.server_name, self.dns_domain)),
                    },
                ];

                let challenge = NtlmChallengeMessage {
                    target_name: self.domain_name.clone(),
                    flags,
                    server_challenge,
                    target_info,
                };

                let ctx_h = CtxtHandle(self.next_ctx);
                self.next_ctx += 1;
                self.contexts.insert(
                    ctx_h,
                    SecurityContext {
                        package: cred.package,
                        role: ContextRole::Server,
                        completed: false,
                        step: 1,
                        principal: String::new(),
                        target_name: self.server_name.clone(),
                        context_attr: context_req,
                        server_challenge,
                        client_random: [0u8; 16],
                        server_random: [0u8; 16],
                        session_key: [0u8; 16],
                        send_sign_key: [0u8; 16],
                        recv_sign_key: [0u8; 16],
                        send_seal_key: [0u8; 16],
                        recv_seal_key: [0u8; 16],
                        send_seq: 0,
                        recv_seq: 0,
                    },
                );
                Ok(ContextStepResult {
                    status: SEC_I_CONTINUE_NEEDED,
                    context: ctx_h,
                    output_token: challenge.encode(),
                    context_attr: context_req,
                })
            }
            Some(ctx_h) => {
                let auth = NtlmAuthenticateMessage::decode(input_token)?;
                if auth.nt_challenge_response.len() < 16 {
                    return Err(SEC_E_LOGON_DENIED);
                }

                let server_challenge = self
                    .contexts
                    .get(&ctx_h)
                    .ok_or(SEC_E_INVALID_HANDLE)?
                    .server_challenge;

                let key = (
                    auth.domain_name.to_ascii_uppercase(),
                    auth.user_name.to_ascii_uppercase(),
                );
                let Some(&nt_hash) = self.accounts.get(&key) else {
                    return Err(SEC_E_LOGON_DENIED);
                };

                // Recompute NTLMv2 NTProofStr over server_challenge || client_blob.
                let client_proof = &auth.nt_challenge_response[0..16];
                let client_blob = &auth.nt_challenge_response[16..];
                let mut user_dom = auth.user_name.to_uppercase();
                user_dom.push_str(&auth.domain_name);
                let response_key_nt = hmac_md5(&nt_hash, &encode_utf16le(&user_dom));

                let mut proof_input = Vec::with_capacity(8 + client_blob.len());
                proof_input.extend_from_slice(&server_challenge);
                proof_input.extend_from_slice(client_blob);
                let expected_proof = hmac_md5(&response_key_nt, &proof_input);
                if client_proof != expected_proof.as_slice() {
                    return Err(SEC_E_LOGON_DENIED);
                }
                let session_base_key = hmac_md5(&response_key_nt, &expected_proof);

                let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
                ctx.principal = format!("{}\\{}", auth.domain_name, auth.user_name);
                ctx.completed = true;
                ctx.step = 2;
                Self::install_keys(ctx, session_base_key);

                Ok(ContextStepResult {
                    status: SEC_E_OK,
                    context: ctx_h,
                    output_token: Vec::new(),
                    context_attr: ctx.context_attr,
                })
            }
        }
    }

    fn asc_schannel(
        &mut self,
        cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        input_token: &[u8],
        context_req: u32,
    ) -> Result<ContextStepResult, i32> {
        match existing_ctx {
            None => {
                if input_token.len() < 22 || input_token[0..4] != [0x16, 0x03, 0x03, 0x01] {
                    return Err(SEC_E_INVALID_TOKEN);
                }
                let mut client_random = [0u8; 16];
                client_random.copy_from_slice(&input_token[4..20]);
                let sni_len = u16::from_be_bytes([input_token[20], input_token[21]]) as usize;
                let sni = if input_token.len() >= 22 + sni_len {
                    String::from_utf8_lossy(&input_token[22..22 + sni_len]).into_owned()
                } else {
                    String::new()
                };

                let server_random = self.next_nonce16();
                let mut seed = [0u8; 32];
                seed[0..16].copy_from_slice(&client_random);
                seed[16..32].copy_from_slice(&server_random);
                let session_key = md5(&seed);

                let ctx_h = CtxtHandle(self.next_ctx);
                self.next_ctx += 1;
                let mut ctx = SecurityContext {
                    package: PackageKind::Schannel,
                    role: ContextRole::Server,
                    completed: false,
                    step: 1,
                    principal: cred.principal,
                    target_name: sni,
                    context_attr: context_req | ISC_REQ_STREAM,
                    server_challenge: [0u8; 8],
                    client_random,
                    server_random,
                    session_key: [0u8; 16],
                    send_sign_key: [0u8; 16],
                    recv_sign_key: [0u8; 16],
                    send_seal_key: [0u8; 16],
                    recv_seal_key: [0u8; 16],
                    send_seq: 0,
                    recv_seq: 0,
                };
                Self::install_keys(&mut ctx, session_key);
                self.contexts.insert(ctx_h, ctx);

                let mut out = Vec::with_capacity(20);
                out.extend_from_slice(&[0x16, 0x03, 0x03, 0x02]);
                out.extend_from_slice(&server_random);
                Ok(ContextStepResult {
                    status: SEC_I_CONTINUE_NEEDED,
                    context: ctx_h,
                    output_token: out,
                    context_attr: context_req | ISC_REQ_STREAM,
                })
            }
            Some(ctx_h) => {
                if input_token.len() < 20 || input_token[0..4] != [0x16, 0x03, 0x03, 0x14] {
                    return Err(SEC_E_INVALID_TOKEN);
                }
                let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
                let expected = hmac_md5(&ctx.session_key, b"client finished");
                if &input_token[4..20] != expected.as_slice() {
                    return Err(SEC_E_LOGON_DENIED);
                }
                ctx.completed = true;
                ctx.step = 2;
                Ok(ContextStepResult {
                    status: SEC_E_OK,
                    context: ctx_h,
                    output_token: Vec::new(),
                    context_attr: ctx.context_attr,
                })
            }
        }
    }

    fn asc_kerberos(
        &mut self,
        _cred: CredEntry,
        existing_ctx: Option<CtxtHandle>,
        input_token: &[u8],
        context_req: u32,
    ) -> Result<ContextStepResult, i32> {
        if existing_ctx.is_some() {
            return Err(SEC_E_UNSUPPORTED_FUNCTION);
        }
        if input_token.len() < 26 || &input_token[0..8] != b"KRB5APQ1" {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let mut session_key = [0u8; 16];
        session_key.copy_from_slice(&input_token[8..24]);
        let plen = u16::from_le_bytes([input_token[24], input_token[25]]) as usize;
        if input_token.len() < 26 + plen + 2 {
            return Err(SEC_E_INVALID_TOKEN);
        }
        let principal = String::from_utf8_lossy(&input_token[26..26 + plen]).into_owned();
        let t_off = 26 + plen;
        let tlen = u16::from_le_bytes([input_token[t_off], input_token[t_off + 1]]) as usize;
        let target = if input_token.len() >= t_off + 2 + tlen {
            String::from_utf8_lossy(&input_token[t_off + 2..t_off + 2 + tlen]).into_owned()
        } else {
            String::new()
        };

        let ctx_h = CtxtHandle(self.next_ctx);
        self.next_ctx += 1;
        let mut ctx = SecurityContext {
            package: PackageKind::Kerberos,
            role: ContextRole::Server,
            completed: true,
            step: 1,
            principal,
            target_name: target,
            context_attr: context_req,
            server_challenge: [0u8; 8],
            client_random: [0u8; 16],
            server_random: [0u8; 16],
            session_key: [0u8; 16],
            send_sign_key: [0u8; 16],
            recv_sign_key: [0u8; 16],
            send_seal_key: [0u8; 16],
            recv_seal_key: [0u8; 16],
            send_seq: 0,
            recv_seq: 0,
        };
        Self::install_keys(&mut ctx, session_key);
        self.contexts.insert(ctx_h, ctx);

        let mut ap_rep = Vec::with_capacity(24);
        ap_rep.extend_from_slice(b"KRB5APR1");
        ap_rep.extend_from_slice(&hmac_md5(&session_key, b"kerberos-ap-rep"));

        Ok(ContextStepResult {
            status: SEC_E_OK,
            context: ctx_h,
            output_token: ap_rep,
            context_attr: context_req,
        })
    }

    /// `EncryptMessage` (seal and sign plaintext with the established context).
    pub fn encrypt_message(
        &mut self,
        ctx_h: CtxtHandle,
        qop: u32,
        plaintext: &[u8],
    ) -> Result<SealedMessage, i32> {
        let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
        if !ctx.completed {
            return Err(SEC_E_INVALID_HANDLE);
        }
        let seq = ctx.send_seq;
        ctx.send_seq = ctx.send_seq.wrapping_add(1);

        let mut per_msg_key_in = [0u8; 20];
        per_msg_key_in[0..16].copy_from_slice(&ctx.send_seal_key);
        per_msg_key_in[16..20].copy_from_slice(&seq.to_le_bytes());
        let per_msg_key = md5(&per_msg_key_in);
        let ciphertext = rc4_apply(&per_msg_key, plaintext);

        let mut mac_input = Vec::with_capacity(4 + plaintext.len());
        mac_input.extend_from_slice(&seq.to_le_bytes());
        mac_input.extend_from_slice(plaintext);
        let mac = hmac_md5(&ctx.send_sign_key, &mac_input);

        // NTLMSSP 16-byte signature format: Version(4=1) || Checksum(8) || SeqNum(4)
        let mut sig = Vec::with_capacity(16);
        sig.extend_from_slice(&1u32.to_le_bytes());
        sig.extend_from_slice(&mac[0..8]);
        sig.extend_from_slice(&seq.to_le_bytes());

        Ok(SealedMessage {
            signature: sig,
            ciphertext,
            qop,
        })
    }

    /// `DecryptMessage` (unseal and verify signature and sequence number).
    pub fn decrypt_message(
        &mut self,
        ctx_h: CtxtHandle,
        sealed: &SealedMessage,
    ) -> Result<Vec<u8>, i32> {
        let ctx = self.contexts.get_mut(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
        if !ctx.completed {
            return Err(SEC_E_INVALID_HANDLE);
        }
        if sealed.signature.len() != 16 {
            return Err(SEC_E_INCOMPLETE_MESSAGE);
        }
        let version = u32::from_le_bytes([
            sealed.signature[0],
            sealed.signature[1],
            sealed.signature[2],
            sealed.signature[3],
        ]);
        if version != 1 {
            return Err(SEC_E_MESSAGE_ALTERED);
        }
        let seq = u32::from_le_bytes([
            sealed.signature[12],
            sealed.signature[13],
            sealed.signature[14],
            sealed.signature[15],
        ]);
        if seq != ctx.recv_seq {
            return Err(SEC_E_OUT_OF_SEQUENCE);
        }

        let mut per_msg_key_in = [0u8; 20];
        per_msg_key_in[0..16].copy_from_slice(&ctx.recv_seal_key);
        per_msg_key_in[16..20].copy_from_slice(&seq.to_le_bytes());
        let per_msg_key = md5(&per_msg_key_in);
        let plaintext = rc4_apply(&per_msg_key, &sealed.ciphertext);

        let mut mac_input = Vec::with_capacity(4 + plaintext.len());
        mac_input.extend_from_slice(&seq.to_le_bytes());
        mac_input.extend_from_slice(&plaintext);
        let expected_mac = hmac_md5(&ctx.recv_sign_key, &mac_input);
        if &sealed.signature[4..12] != &expected_mac[0..8] {
            return Err(SEC_E_MESSAGE_ALTERED);
        }
        ctx.recv_seq = ctx.recv_seq.wrapping_add(1);
        Ok(plaintext)
    }

    /// `QueryContextAttributes`.
    pub fn query_context_attributes(
        &self,
        ctx_h: CtxtHandle,
        attr: SecPkgAttr,
    ) -> Result<ContextAttribute, i32> {
        let ctx = self.contexts.get(&ctx_h).ok_or(SEC_E_INVALID_HANDLE)?;
        match attr {
            SecPkgAttr::Sizes => Ok(ContextAttribute::Sizes(SecPkgContextSizes {
                max_token: match ctx.package {
                    PackageKind::Ntlm => 2888,
                    PackageKind::Negotiate => 12_288,
                    PackageKind::Schannel => 24_576,
                    PackageKind::Kerberos => 48_000,
                },
                max_signature: 16,
                block_size: 1,
                security_trailer: 16,
            })),
            SecPkgAttr::Names => Ok(ContextAttribute::Names(ctx.principal.clone())),
            SecPkgAttr::TargetName => Ok(ContextAttribute::TargetName(ctx.target_name.clone())),
            SecPkgAttr::NegotiationInfo => Ok(ContextAttribute::NegotiationInfo {
                package_name: ctx.package.as_str().to_string(),
                completed: ctx.completed,
            }),
            SecPkgAttr::SessionKey => Ok(ContextAttribute::SessionKey(ctx.session_key.to_vec())),
            SecPkgAttr::StreamSizes => Ok(ContextAttribute::StreamSizes(SecPkgContextStreamSizes {
                header: 5,
                trailer: 16,
                maximum_message: 16_384,
                buffers: 4,
                block_size: 1,
            })),
            SecPkgAttr::ConnectionInfo => {
                if ctx.package != PackageKind::Schannel {
                    return Err(SEC_E_UNSUPPORTED_FUNCTION);
                }
                Ok(ContextAttribute::ConnectionInfo(
                    SecPkgContextConnectionInfo {
                        protocol: 0x0000_0800, // SP_PROT_TLS1_2_CLIENT
                        ai_cipher: 0x6610,     // CALG_AES_256
                        cipher_strength: 256,
                        ai_hash: 0x800C,       // CALG_SHA_256
                        hash_strength: 256,
                        ai_exch: 0xAA05,       // CALG_ECDH_EPHEM
                        exch_strength: 256,
                    },
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            s.push_str(&format!("{:02x}", b));
        }
        s
    }

    #[test]
    fn crypto_rfc_vectors() {
        assert_eq!(to_hex(&md4(b"")), "31d6cfe0d16ae931b73c59d7e0c089c0");
        assert_eq!(to_hex(&md4(b"abc")), "a448017aaf21d8525fc10ae87aa6729d");
        assert_eq!(to_hex(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(to_hex(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            to_hex(&hmac_md5(b"Jefe", b"what do ya want for nothing?")),
            "750c783e6ab0b503eaa86e310a5db738"
        );
    }

    #[test]
    fn ntlm_wire_encode_decode_roundtrip() {
        let t1 = NtlmNegotiateMessage {
            flags: NTLMSSP_NEGOTIATE_UNICODE | NTLMSSP_NEGOTIATE_NTLM,
            domain: Some("WORKGROUP".to_string()),
            workstation: Some("VIBEOS-PC".to_string()),
        };
        assert_eq!(NtlmNegotiateMessage::decode(&t1.encode()).unwrap(), t1);

        let t2 = NtlmChallengeMessage {
            target_name: "WORKGROUP".to_string(),
            flags: NTLMSSP_NEGOTIATE_UNICODE | NTLMSSP_NEGOTIATE_TARGET_INFO,
            server_challenge: [1, 2, 3, 4, 5, 6, 7, 8],
            target_info: vec![NtlmAvPair {
                av_id: MSV_AV_NB_DOMAIN_NAME,
                value: encode_utf16le("WORKGROUP"),
            }],
        };
        assert_eq!(NtlmChallengeMessage::decode(&t2.encode()).unwrap(), t2);

        let t3 = NtlmAuthenticateMessage {
            lm_challenge_response: vec![0xAA; 24],
            nt_challenge_response: vec![0xBB; 48],
            domain_name: "WORKGROUP".to_string(),
            user_name: "vida".to_string(),
            workstation: "VIBEOS-PC".to_string(),
            encrypted_random_session_key: vec![0xCC; 16],
            flags: NTLMSSP_NEGOTIATE_UNICODE | NTLMSSP_NEGOTIATE_NTLM,
        };
        assert_eq!(NtlmAuthenticateMessage::decode(&t3.encode()).unwrap(), t3);
    }

    #[test]
    fn ntlm_handshake_seal_unseal_and_tamper_detection() {
        let mut sspi = SspiEngine::new();
        let pkgs = sspi.enumerate_security_packages();
        assert_eq!(pkgs.len(), 4);

        let c_cred = sspi
            .acquire_credentials_handle(
                None,
                "NTLM",
                SECPKG_CRED_OUTBOUND,
                Some(AuthIdentity {
                    user: "vida".to_string(),
                    domain: "WORKGROUP".to_string(),
                    password: "vibeos".to_string(),
                }),
            )
            .unwrap();
        let s_cred = sspi
            .acquire_credentials_handle(None, "NTLM", SECPKG_CRED_INBOUND, None)
            .unwrap();

        let step1 = sspi
            .initialize_security_context(c_cred, None, "HOST/VIBEOS-PC", ISC_REQ_CONFIDENTIALITY, None)
            .unwrap();
        assert_eq!(step1.status, SEC_I_CONTINUE_NEEDED);

        let step2 = sspi
            .accept_security_context(s_cred, None, &step1.output_token, ISC_REQ_CONFIDENTIALITY)
            .unwrap();
        assert_eq!(step2.status, SEC_I_CONTINUE_NEEDED);

        let step3 = sspi
            .initialize_security_context(
                c_cred,
                Some(step1.context),
                "HOST/VIBEOS-PC",
                ISC_REQ_CONFIDENTIALITY,
                Some(&step2.output_token),
            )
            .unwrap();
        assert_eq!(step3.status, SEC_E_OK);

        let step4 = sspi
            .accept_security_context(
                s_cred,
                Some(step2.context),
                &step3.output_token,
                ISC_REQ_CONFIDENTIALITY,
            )
            .unwrap();
        assert_eq!(step4.status, SEC_E_OK);

        // Client seals, server unseals.
        let sealed = sspi
            .encrypt_message(step1.context, 0, b"top secret payload")
            .unwrap();
        assert_ne!(sealed.ciphertext, b"top secret payload");
        let plain = sspi.decrypt_message(step2.context, &sealed).unwrap();
        assert_eq!(plain, b"top secret payload");

        // Replay / out-of-sequence rejected.
        assert_eq!(
            sspi.decrypt_message(step2.context, &sealed),
            Err(SEC_E_OUT_OF_SEQUENCE)
        );

        // Tampered ciphertext rejected.
        let mut tampered = sspi.encrypt_message(step1.context, 0, b"second").unwrap();
        tampered.ciphertext[0] ^= 0xFF;
        assert_eq!(
            sspi.decrypt_message(step2.context, &tampered),
            Err(SEC_E_MESSAGE_ALTERED)
        );

        // Query attributes.
        assert_eq!(
            sspi.query_context_attributes(step2.context, SecPkgAttr::Names)
                .unwrap(),
            ContextAttribute::Names("WORKGROUP\\vida".to_string())
        );
    }

    #[test]
    fn ntlm_rejects_wrong_password() {
        let mut sspi = SspiEngine::new();
        let c_cred = sspi
            .acquire_credentials_handle(
                None,
                "NTLM",
                SECPKG_CRED_OUTBOUND,
                Some(AuthIdentity {
                    user: "vida".to_string(),
                    domain: "WORKGROUP".to_string(),
                    password: "wrong-password".to_string(),
                }),
            )
            .unwrap();
        let s_cred = sspi
            .acquire_credentials_handle(None, "NTLM", SECPKG_CRED_INBOUND, None)
            .unwrap();
        let s1 = sspi
            .initialize_security_context(c_cred, None, "HOST/VIBEOS-PC", 0, None)
            .unwrap();
        let s2 = sspi
            .accept_security_context(s_cred, None, &s1.output_token, 0)
            .unwrap();
        let s3 = sspi
            .initialize_security_context(
                c_cred,
                Some(s1.context),
                "HOST/VIBEOS-PC",
                0,
                Some(&s2.output_token),
            )
            .unwrap();
        assert_eq!(
            sspi.accept_security_context(s_cred, Some(s2.context), &s3.output_token, 0),
            Err(SEC_E_LOGON_DENIED)
        );
    }

    #[test]
    fn schannel_and_kerberos_handshakes() {
        let mut sspi = SspiEngine::new();

        // Schannel TLS handshake + seal/unseal + ConnectionInfo
        let sc_cli = sspi
            .acquire_credentials_handle(None, "Schannel", SECPKG_CRED_OUTBOUND, None)
            .unwrap();
        let sc_srv = sspi
            .acquire_credentials_handle(None, "Schannel", SECPKG_CRED_INBOUND, None)
            .unwrap();
        let ch = sspi
            .initialize_security_context(sc_cli, None, "vibeos.local", ISC_REQ_STREAM, None)
            .unwrap();
        let sh = sspi
            .accept_security_context(sc_srv, None, &ch.output_token, ISC_REQ_STREAM)
            .unwrap();
        let fin = sspi
            .initialize_security_context(
                sc_cli,
                Some(ch.context),
                "vibeos.local",
                ISC_REQ_STREAM,
                Some(&sh.output_token),
            )
            .unwrap();
        assert_eq!(fin.status, SEC_E_OK);
        let done = sspi
            .accept_security_context(sc_srv, Some(sh.context), &fin.output_token, ISC_REQ_STREAM)
            .unwrap();
        assert_eq!(done.status, SEC_E_OK);
        assert!(matches!(
            sspi.query_context_attributes(ch.context, SecPkgAttr::ConnectionInfo)
                .unwrap(),
            ContextAttribute::ConnectionInfo(_)
        ));
        let msg = sspi
            .encrypt_message(ch.context, 0, b"GET / HTTP/1.1\r\n\r\n")
            .unwrap();
        assert_eq!(
            sspi.decrypt_message(sh.context, &msg).unwrap(),
            b"GET / HTTP/1.1\r\n\r\n"
        );

        // Kerberos mutual auth handshake
        let k_cli = sspi
            .acquire_credentials_handle(Some("vida@VIBEOS.LOCAL"), "Kerberos", SECPKG_CRED_OUTBOUND, None)
            .unwrap();
        let k_srv = sspi
            .acquire_credentials_handle(Some("HTTP/vibeos.local"), "Kerberos", SECPKG_CRED_INBOUND, None)
            .unwrap();
        let ap_req = sspi
            .initialize_security_context(k_cli, None, "HTTP/vibeos.local", ISC_REQ_MUTUAL_AUTH, None)
            .unwrap();
        assert_eq!(ap_req.status, SEC_I_CONTINUE_NEEDED);
        let ap_rep = sspi
            .accept_security_context(k_srv, None, &ap_req.output_token, ISC_REQ_MUTUAL_AUTH)
            .unwrap();
        assert_eq!(ap_rep.status, SEC_E_OK);
        let k_done = sspi
            .initialize_security_context(
                k_cli,
                Some(ap_req.context),
                "HTTP/vibeos.local",
                ISC_REQ_MUTUAL_AUTH,
                Some(&ap_rep.output_token),
            )
            .unwrap();
        assert_eq!(k_done.status, SEC_E_OK);
    }
}
