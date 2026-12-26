//! User Manager (`musrmgr` / `lusrmgr`) account flags, logon hours bitmap,
//! password policy validation, and well-known NT RID classifier.
//! Grounded in `/home/dev/src/NT-782/PRIVATE/NET/UI/ADMIN/USER/H/USRMGR.H`
//! and NT SAM / LAN Manager user account flag definitions.

pub const UF_SCRIPT: u32 = 0x0001;
pub const UF_ACCOUNTDISABLE: u32 = 0x0002;
pub const UF_HOMEDIR_REQUIRED: u32 = 0x0008;
pub const UF_LOCKOUT: u32 = 0x0010;
pub const UF_PASSWD_NOTREQD: u32 = 0x0020;
pub const UF_PASSWD_CANT_CHANGE: u32 = 0x0040;
pub const UF_NORMAL_ACCOUNT: u32 = 0x0200;
pub const UF_DONT_EXPIRE_PASSWD: u32 = 0x0001_0000;
pub const UF_PASSWORD_EXPIRED: u32 = 0x0080_0000;

pub const LOGON_HOURS_BYTES: usize = 21; // 7 days * 24 hours / 8 bits

pub const DOMAIN_USER_RID_ADMIN: u32 = 500;
pub const DOMAIN_USER_RID_GUEST: u32 = 501;
pub const DOMAIN_GROUP_RID_ADMINS: u32 = 512;
pub const DOMAIN_GROUP_RID_USERS: u32 = 513;
pub const DOMAIN_GROUP_RID_GUESTS: u32 = 514;
pub const DOMAIN_ALIAS_RID_ADMINS: u32 = 544;
pub const DOMAIN_ALIAS_RID_USERS: u32 = 545;
pub const DOMAIN_ALIAS_RID_GUESTS: u32 = 546;
pub const DOMAIN_ALIAS_RID_POWER_USERS: u32 = 547;
pub const DOMAIN_ALIAS_RID_BACKUP_OPS: u32 = 551;

pub fn is_logon_hour_allowed(bitmap: &[u8], day: u8, hour: u8) -> bool {
    if bitmap.len() < LOGON_HOURS_BYTES || day >= 7 || hour >= 24 {
        return false;
    }
    let bit_idx = (day as usize) * 24 + (hour as usize);
    let byte_idx = bit_idx / 8;
    let bit = bit_idx % 8;
    (bitmap[byte_idx] & (1u8 << bit)) != 0
}

pub fn set_logon_hour(bitmap: &mut [u8], day: u8, hour: u8, allow: bool) -> bool {
    if bitmap.len() < LOGON_HOURS_BYTES || day >= 7 || hour >= 24 {
        return false;
    }
    let bit_idx = (day as usize) * 24 + (hour as usize);
    let byte_idx = bit_idx / 8;
    let mask = 1u8 << (bit_idx % 8);
    if allow {
        bitmap[byte_idx] |= mask;
    } else {
        bitmap[byte_idx] &= !mask;
    }
    true
}

pub fn count_allowed_hours(bitmap: &[u8]) -> u32 {
    let mut total = 0u32;
    let n = bitmap.len().min(LOGON_HOURS_BYTES);
    for &b in &bitmap[..n] {
        total += b.count_ones();
    }
    total
}

/// Bitmask result:
/// - bit 0: meets min length
/// - bit 1: has uppercase
/// - bit 2: has lowercase
/// - bit 3: has digit
/// - bit 4: has symbol/punctuation
/// - bit 8: overall pass (min_len ok AND at least 3 character classes if `require_complex`)
pub fn validate_password(pwd: &[u8], min_len: usize, require_complex: bool) -> u32 {
    let mut flags = 0u32;
    if pwd.len() >= min_len {
        flags |= 1 << 0;
    }
    let mut has_upper = false;
    let mut has_lower = false;
    let mut has_digit = false;
    let mut has_sym = false;
    for &b in pwd {
        if b.is_ascii_uppercase() {
            has_upper = true;
        } else if b.is_ascii_lowercase() {
            has_lower = true;
        } else if b.is_ascii_digit() {
            has_digit = true;
        } else if b >= 0x21 && b <= 0x7e {
            has_sym = true;
        }
    }
    let mut classes = 0u32;
    if has_upper { flags |= 1 << 1; classes += 1; }
    if has_lower { flags |= 1 << 2; classes += 1; }
    if has_digit { flags |= 1 << 3; classes += 1; }
    if has_sym   { flags |= 1 << 4; classes += 1; }

    let ok = (flags & 1) != 0 && (!require_complex || classes >= 3);
    if ok {
        flags |= 1 << 8;
    }
    flags
}

/// Formats account flags as a compact flag string (e.g. `D,L,N,X`).
/// - `D` = disabled, `L` = locked out, `N` = password never expires,
/// - `C` = user cannot change password, `P` = password not required, `E` = expired.
pub fn format_account_flags(uf: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    let entries: [(u32, u8); 6] = [
        (UF_ACCOUNTDISABLE, b'D'),
        (UF_LOCKOUT, b'L'),
        (UF_DONT_EXPIRE_PASSWD, b'N'),
        (UF_PASSWD_CANT_CHANGE, b'C'),
        (UF_PASSWD_NOTREQD, b'P'),
        (UF_PASSWORD_EXPIRED, b'E'),
    ];
    for &(mask, ch) in &entries {
        if (uf & mask) != 0 && pos < out.len() {
            if pos > 0 && pos + 1 < out.len() {
                out[pos] = b',';
                pos += 1;
            }
            out[pos] = ch;
            pos += 1;
        }
    }
    pos
}

pub fn rid_name(rid: u32) -> &'static [u8] {
    match rid {
        DOMAIN_USER_RID_ADMIN => b"Administrator",
        DOMAIN_USER_RID_GUEST => b"Guest",
        DOMAIN_GROUP_RID_ADMINS => b"Domain Admins",
        DOMAIN_GROUP_RID_USERS => b"Domain Users",
        DOMAIN_GROUP_RID_GUESTS => b"Domain Guests",
        DOMAIN_ALIAS_RID_ADMINS => b"Administrators",
        DOMAIN_ALIAS_RID_USERS => b"Users",
        DOMAIN_ALIAS_RID_GUESTS => b"Guests",
        DOMAIN_ALIAS_RID_POWER_USERS => b"Power Users",
        DOMAIN_ALIAS_RID_BACKUP_OPS => b"Backup Operators",
        _ => b"Custom RID",
    }
}
