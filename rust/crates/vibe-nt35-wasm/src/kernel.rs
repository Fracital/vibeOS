//! NT 3.5 build 782 (Daytona) executive kernel primitives grounded in `/home/dev/src/NT-782/`:
//! - `PUBLIC/SDK/INC/NTVERP.H`: exact version, build number 782, OS flags
//! - `PRIVATE/NTOS/OB/`: Object Manager namespace table (37 hash buckets, refcounts, handles)
//! - `PRIVATE/NTOS/LPC/`: LPC message types, ID generator, and CSR API port routing

// Constants from PUBLIC/SDK/INC/NTVERP.H
pub const NT35_MAJOR_VERSION: u32 = 3;
pub const NT35_MINOR_VERSION: u32 = 50;
pub const NT35_BUILD_NUMBER: u32 = 782;
pub const NT35_CSD_VERSION: u32 = 1;
pub const NT35_VOS_NT_WINDOWS32: u32 = 0x0004_0004;
pub const NT35_VERSION_STR: &[u8] = b"3.50";
pub const NT35_BETA_STR: &[u8] = b"Release Candidate";
pub const NT35_PRODUCT_NAME: &[u8] = b"Microsoft Windows NT(TM) Operating System";

// NT3.5 PEB/TEB minimal metadata (offsets compatible with NT 3.50 i386 layout)
pub const PEB_OFFSET_IMAGE_BASE: u32 = 0x08;
pub const PEB_OFFSET_OS_MAJOR: u32 = 0xA4;
pub const PEB_OFFSET_OS_MINOR: u32 = 0xA8;
pub const PEB_OFFSET_OS_BUILD: u32 = 0xAC;
pub const TEB_OFFSET_PID: u32 = 0x20;
pub const TEB_OFFSET_TID: u32 = 0x24;
pub const TEB_OFFSET_PEB: u32 = 0x30;

// Object Manager (OBP.H)
pub const OB_HASH_BUCKETS: usize = 37;
pub const OB_MAX_OBJECTS: usize = 64;
pub const OB_MAX_NAME_LEN: usize = 64;

pub const OB_TYPE_DIRECTORY: u32 = 1;
pub const OB_TYPE_SYMBOLIC_LINK: u32 = 2;
pub const OB_TYPE_DEVICE: u32 = 3;
pub const OB_TYPE_PORT: u32 = 4;
pub const OB_TYPE_EVENT: u32 = 5;
pub const OB_TYPE_SECTION: u32 = 6;
pub const OB_TYPE_MUTANT: u32 = 7;

// LPC message types (ntos/inc/ntlpcapi.h)
pub const LPC_REQUEST: u32 = 1;
pub const LPC_REPLY: u32 = 2;
pub const LPC_DATAGRAM: u32 = 3;
pub const LPC_LOST_REPLY: u32 = 4;
pub const LPC_PORT_CLOSED: u32 = 5;
pub const LPC_CLIENT_DIED: u32 = 6;
pub const LPC_EXCEPTION: u32 = 7;
pub const LPC_DEBUG_EVENT: u32 = 8;
pub const LPC_ERROR_EVENT: u32 = 9;
pub const LPC_CONNECTION_REQUEST: u32 = 10;

pub const LPC_MAX_DATA_LENGTH: u32 = 256;

// CSR subsystem routing indices (PRIVATE/CSR/)
pub const CSR_SERVER_BASE: u32 = 0; // basesrv (KERNEL32)
pub const CSR_SERVER_CONSOLE: u32 = 1; // winsrv console
pub const CSR_SERVER_USER: u32 = 2; // winsrv USER
pub const CSR_SERVER_GDI: u32 = 3; // winsrv GDI
pub const CSR_SERVER_UNKNOWN: u32 = 0xFFFF_FFFF;

#[derive(Clone, Copy)]
pub struct ObObject {
    pub in_use: bool,
    pub obj_type: u32,
    pub handle: u32,
    pub ref_count: u32,
    pub hash: u32,
    pub name_len: usize,
    pub name: [u8; OB_MAX_NAME_LEN],
}

impl ObObject {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            obj_type: 0,
            handle: 0,
            ref_count: 0,
            hash: 0,
            name_len: 0,
            name: [0; OB_MAX_NAME_LEN],
        }
    }
}

pub struct ObNamespace {
    objects: [ObObject; OB_MAX_OBJECTS],
    next_handle: u32,
}

impl ObNamespace {
    pub const fn new() -> Self {
        Self {
            objects: [ObObject::empty(); OB_MAX_OBJECTS],
            next_handle: 0x10,
        }
    }

    pub fn reset(&mut self) {
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            self.objects[i] = ObObject::empty();
            i += 1;
        }
        self.next_handle = 0x10;
    }

    /// Seed the core NT 3.5 build 782 namespace directories, devices, and LPC ports.
    pub fn seed_defaults(&mut self) {
        self.reset();
        let _ = self.insert(b"\\Device", OB_TYPE_DIRECTORY);
        let _ = self.insert(b"\\Windows", OB_TYPE_DIRECTORY);
        let _ = self.insert(b"\\BaseNamedObjects", OB_TYPE_DIRECTORY);
        let _ = self.insert(b"\\Device\\PointerClass0", OB_TYPE_DEVICE);
        let _ = self.insert(b"\\Device\\KeyboardClass0", OB_TYPE_DEVICE);
        let _ = self.insert(b"\\Device\\Harddisk0\\Partition0", OB_TYPE_DEVICE);
        let _ = self.insert(b"\\Windows\\ApiPort", OB_TYPE_PORT);
        let _ = self.insert(b"\\Windows\\SbApiPort", OB_TYPE_PORT);
        let _ = self.insert(b"\\NLS\\NlsSectionUnicode", OB_TYPE_SECTION);
    }

    pub fn insert(&mut self, name: &[u8], obj_type: u32) -> u32 {
        let existing = self.lookup(name);
        if existing != 0 {
            return existing;
        }
        let n = name.len().min(OB_MAX_NAME_LEN);
        let h = ob_hash_name(&name[..n]);
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            if !self.objects[i].in_use {
                let handle = self.next_handle;
                self.next_handle = self.next_handle.wrapping_add(4);
                let obj = &mut self.objects[i];
                obj.in_use = true;
                obj.obj_type = obj_type;
                obj.handle = handle;
                obj.ref_count = 1;
                obj.hash = h;
                obj.name_len = n;
                let mut k = 0;
                while k < n {
                    obj.name[k] = name[k];
                    k += 1;
                }
                return handle;
            }
            i += 1;
        }
        0
    }

    pub fn lookup(&self, name: &[u8]) -> u32 {
        let n = name.len().min(OB_MAX_NAME_LEN);
        let h = ob_hash_name(&name[..n]);
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            let obj = &self.objects[i];
            if obj.in_use && obj.hash == h && obj.name_len == n {
                if ascii_eq_ignore_case(&obj.name[..n], &name[..n]) {
                    return obj.handle;
                }
            }
            i += 1;
        }
        0
    }

    pub fn ref_object(&mut self, handle: u32) -> u32 {
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            if self.objects[i].in_use && self.objects[i].handle == handle {
                self.objects[i].ref_count = self.objects[i].ref_count.saturating_add(1);
                return self.objects[i].ref_count;
            }
            i += 1;
        }
        0
    }

    pub fn deref_object(&mut self, handle: u32) -> i32 {
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            if self.objects[i].in_use && self.objects[i].handle == handle {
                if self.objects[i].ref_count > 1 {
                    self.objects[i].ref_count -= 1;
                    return self.objects[i].ref_count as i32;
                }
                self.objects[i] = ObObject::empty();
                return 0;
            }
            i += 1;
        }
        -1
    }

    pub fn count(&self) -> u32 {
        let mut c = 0u32;
        let mut i = 0;
        while i < OB_MAX_OBJECTS {
            if self.objects[i].in_use {
                c += 1;
            }
            i += 1;
        }
        c
    }
}

/// Case-insensitive NT Object Manager hash mapped into `OB_HASH_BUCKETS` (37).
pub fn ob_hash_name(name: &[u8]) -> u32 {
    let mut hash: u32 = 0;
    let mut i = 0;
    while i < name.len() {
        let b = to_upper_ascii(name[i]) as u32;
        hash = hash.wrapping_add(hash << 1).wrapping_add(hash >> 1).wrapping_add(b);
        i += 1;
    }
    hash % (OB_HASH_BUCKETS as u32)
}

#[inline]
fn to_upper_ascii(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

fn ascii_eq_ignore_case(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if to_upper_ascii(a[i]) != to_upper_ascii(b[i]) {
            return false;
        }
        i += 1;
    }
    true
}

/// LPC message ID generator matching `LpcpGenerateMessageId()` in `PRIVATE/NTOS/LPC/LPCP.H`.
pub struct LpcState {
    next_message_id: u32,
    total_messages: u32,
}

impl LpcState {
    pub const fn new() -> Self {
        Self {
            next_message_id: 1,
            total_messages: 0,
        }
    }

    pub fn reset(&mut self) {
        self.next_message_id = 1;
        self.total_messages = 0;
    }

    pub fn next_message_id(&mut self) -> u32 {
        let id = self.next_message_id;
        self.next_message_id = self.next_message_id.wrapping_add(1);
        if self.next_message_id == 0 {
            self.next_message_id = 1;
        }
        self.total_messages = self.total_messages.wrapping_add(1);
        id
    }

    pub fn total_messages(&self) -> u32 {
        self.total_messages
    }
}

/// Route a CSR API number (`(server_dll_index << 16) | api_index`) to its NT 3.5 server index.
#[inline]
pub fn csr_route_api(api_number: u32) -> u32 {
    let server = api_number >> 16;
    match server {
        0 => CSR_SERVER_BASE,
        1 => CSR_SERVER_CONSOLE,
        2 => CSR_SERVER_USER,
        3 => CSR_SERVER_GDI,
        _ => CSR_SERVER_UNKNOWN,
    }
}

#[derive(Clone, Copy)]
pub struct ProcessBlock {
    pub pid: u32,
    pub tid: u32,
    pub image_base: u32,
    pub peb_addr: u32,
    pub teb_addr: u32,
}

impl ProcessBlock {
    pub const fn default_nt35() -> Self {
        Self {
            pid: 0x0040,
            tid: 0x0044,
            image_base: 0x0040_0000,
            peb_addr: 0x7FFD_F000,
            teb_addr: 0x7FFD_E000,
        }
    }
}
