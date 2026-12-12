//! COM / OLE2 (`ole32.dll`, `oleaut32.dll`): `CoInitializeEx`, `CLSID`/`ProgID`
//! registry, `IUnknown` refcounting, `IClassFactory`, `IStorage`/`IStream` with
//! OLE2 Compound File Binary (CFB v3) reader/writer, `IMoniker`, `BSTR`,
//! `Variant`, and `SafeArray`.

use std::collections::BTreeMap;

use super::{Guid, HResult};

// CoInitializeEx flags.
pub const COINIT_MULTITHREADED: u32 = 0x0;
pub const COINIT_APARTMENTTHREADED: u32 = 0x2;
pub const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
pub const COINIT_SPEED_OVER_MEMORY: u32 = 0x8;

// Well-known COM interface IDs.
pub const IID_IUNKNOWN: Guid = Guid::new(
    0x0000_0000,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
pub const IID_ICLASSFACTORY: Guid = Guid::new(
    0x0000_0001,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
pub const IID_ISTREAM: Guid = Guid::new(
    0x0000_000C,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
pub const IID_ISTORAGE: Guid = Guid::new(
    0x0000_000B,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
pub const IID_IMONIKER: Guid = Guid::new(
    0x0000_000F,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);

// IStream seek origins.
pub const STREAM_SEEK_SET: u32 = 0;
pub const STREAM_SEEK_CUR: u32 = 1;
pub const STREAM_SEEK_END: u32 = 2;

// OLE2 Compound File Binary (CFB v3) constants.
pub const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const CFB_SECTOR_SIZE: usize = 512;
const CFB_MINI_SECTOR_SIZE: usize = 64;
const CFB_MINI_STREAM_CUTOFF: usize = 4096;
const CFB_DIR_ENTRY_SIZE: usize = 128;
const CFB_FREESECT: u32 = 0xFFFF_FFFF;
const CFB_ENDOFCHAIN: u32 = 0xFFFF_FFFE;
const CFB_FATSECT: u32 = 0xFFFF_FFFD;
const CFB_DIFSECT: u32 = 0xFFFF_FFFC;
const CFB_NOSTREAM: u32 = 0xFFFF_FFFF;

// VARIANT type tags (VARTYPE).
pub const VT_EMPTY: u16 = 0;
pub const VT_NULL: u16 = 1;
pub const VT_I2: u16 = 2;
pub const VT_I4: u16 = 3;
pub const VT_R4: u16 = 4;
pub const VT_R8: u16 = 5;
pub const VT_BSTR: u16 = 8;
pub const VT_ERROR: u16 = 10;
pub const VT_BOOL: u16 = 11;
pub const VT_UI1: u16 = 17;
pub const VT_UI2: u16 = 18;
pub const VT_UI4: u16 = 19;
pub const VT_I8: u16 = 20;
pub const VT_UI8: u16 = 21;
pub const VT_ARRAY: u16 = 0x2000;

/// Handle/ID to an instantiated COM object managed by `ComRuntime`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ComObjectId(pub u64);

/// Trait implemented by COM objects hosted inside `ComRuntime`.
pub trait ComObject {
    fn query_interface(&self, iid: &Guid) -> bool;
    fn type_name(&self) -> &'static str;
}

/// `IClassFactory` trait for instantiating COM objects by `CLSID`.
pub trait ClassFactory {
    fn create_instance(&self, iid: &Guid) -> Result<Box<dyn ComObject>, HResult>;
}

struct ComObjectSlot {
    ref_count: u32,
    object: Box<dyn ComObject>,
}

struct RegisteredClass {
    clsid: Guid,
    prog_id: Option<String>,
    description: String,
    factory: Box<dyn ClassFactory>,
}

struct ThreadApartment {
    coinit_flags: u32,
    init_count: u32,
}

/// COM runtime (`ole32` + `oleaut32`).
pub struct ComRuntime {
    apartments: BTreeMap<u32, ThreadApartment>,
    classes: BTreeMap<Guid, RegisteredClass>,
    prog_ids: BTreeMap<String, Guid>,
    objects: BTreeMap<ComObjectId, ComObjectSlot>,
    next_object_id: u64,
}

impl Default for ComRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl ComRuntime {
    pub fn new() -> Self {
        Self {
            apartments: BTreeMap::new(),
            classes: BTreeMap::new(),
            prog_ids: BTreeMap::new(),
            objects: BTreeMap::new(),
            next_object_id: 1,
        }
    }

    /// `CoInitializeEx`: initialize COM apartment for `thread_id`.
    pub fn co_initialize_ex(&mut self, thread_id: u32, flags: u32) -> HResult {
        let model = flags & COINIT_APARTMENTTHREADED;
        if let Some(ap) = self.apartments.get_mut(&thread_id) {
            if (ap.coinit_flags & COINIT_APARTMENTTHREADED) != model {
                return HResult::RPC_E_CHANGED_MODE;
            }
            ap.init_count += 1;
            return HResult::S_FALSE;
        }
        self.apartments.insert(
            thread_id,
            ThreadApartment {
                coinit_flags: flags,
                init_count: 1,
            },
        );
        HResult::S_OK
    }

    /// `CoUninitialize`: balance a prior `CoInitializeEx` on `thread_id`.
    pub fn co_uninitialize(&mut self, thread_id: u32) {
        let remove = match self.apartments.get_mut(&thread_id) {
            Some(ap) => {
                ap.init_count = ap.init_count.saturating_sub(1);
                ap.init_count == 0
            }
            None => false,
        };
        if remove {
            self.apartments.remove(&thread_id);
        }
    }

    pub fn is_initialized(&self, thread_id: u32) -> bool {
        self.apartments.contains_key(&thread_id)
    }

    /// Register a `CLSID`, optional `ProgID`, description, and `IClassFactory`.
    pub fn register_class(
        &mut self,
        clsid: Guid,
        prog_id: Option<&str>,
        description: &str,
        factory: Box<dyn ClassFactory>,
    ) {
        if let Some(pid) = prog_id {
            self.prog_ids.insert(pid.to_ascii_lowercase(), clsid);
        }
        self.classes.insert(
            clsid,
            RegisteredClass {
                clsid,
                prog_id: prog_id.map(|s| s.to_string()),
                description: description.to_string(),
                factory,
            },
        );
    }

    /// `CLSIDFromProgID`.
    pub fn clsid_from_prog_id(&self, prog_id: &str) -> Result<Guid, HResult> {
        self.prog_ids
            .get(&prog_id.to_ascii_lowercase())
            .copied()
            .ok_or(HResult::REGDB_E_CLASSNOTREG)
    }

    /// `ProgIDFromCLSID`.
    pub fn prog_id_from_clsid(&self, clsid: &Guid) -> Result<String, HResult> {
        self.classes
            .get(clsid)
            .and_then(|c| c.prog_id.clone())
            .ok_or(HResult::REGDB_E_CLASSNOTREG)
    }

    /// `CoCreateInstance`: instantiate a registered class on an initialized thread.
    pub fn co_create_instance(
        &mut self,
        thread_id: u32,
        clsid: &Guid,
        iid: &Guid,
    ) -> Result<ComObjectId, HResult> {
        if !self.is_initialized(thread_id) {
            return Err(HResult::CO_E_NOTINITIALIZED);
        }
        let reg = self
            .classes
            .get(clsid)
            .ok_or(HResult::REGDB_E_CLASSNOTREG)?;
        let obj = reg.factory.create_instance(iid)?;
        if *iid != IID_IUNKNOWN && !obj.query_interface(iid) {
            return Err(HResult::E_NOINTERFACE);
        }
        let id = ComObjectId(self.next_object_id);
        self.next_object_id += 1;
        self.objects.insert(
            id,
            ComObjectSlot {
                ref_count: 1,
                object: obj,
            },
        );
        Ok(id)
    }

    /// `IUnknown::AddRef`.
    pub fn add_ref(&mut self, id: ComObjectId) -> Result<u32, HResult> {
        let slot = self.objects.get_mut(&id).ok_or(HResult::E_HANDLE)?;
        slot.ref_count = slot.ref_count.saturating_add(1);
        Ok(slot.ref_count)
    }

    /// `IUnknown::Release`: decrements ref count and frees the object at 0.
    pub fn release(&mut self, id: ComObjectId) -> Result<u32, HResult> {
        let count = {
            let slot = self.objects.get_mut(&id).ok_or(HResult::E_HANDLE)?;
            slot.ref_count = slot.ref_count.saturating_sub(1);
            slot.ref_count
        };
        if count == 0 {
            self.objects.remove(&id);
        }
        Ok(count)
    }

    /// `IUnknown::QueryInterface`: checks interface support and calls `AddRef` on success.
    pub fn query_interface(&mut self, id: ComObjectId, iid: &Guid) -> Result<ComObjectId, HResult> {
        let supported = {
            let slot = self.objects.get(&id).ok_or(HResult::E_HANDLE)?;
            *iid == IID_IUNKNOWN || slot.object.query_interface(iid)
        };
        if !supported {
            return Err(HResult::E_NOINTERFACE);
        }
        self.add_ref(id)?;
        Ok(id)
    }

    pub fn ref_count(&self, id: ComObjectId) -> Option<u32> {
        self.objects.get(&id).map(|s| s.ref_count)
    }

    pub fn object_type_name(&self, id: ComObjectId) -> Option<&'static str> {
        self.objects.get(&id).map(|s| s.object.type_name())
    }
}

// --- IStream / IStorage & OLE2 Compound File Binary (CFB v3) ---

/// In-memory `IStream` implementation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MemStream {
    data: Vec<u8>,
    pos: usize,
}

impl MemStream {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_bytes(data: Vec<u8>) -> Self {
        Self { data, pos: 0 }
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.data
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }

    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    pub fn position(&self) -> usize {
        self.pos
    }

    pub fn read(&mut self, buf: &mut [u8]) -> usize {
        if self.pos >= self.data.len() {
            return 0;
        }
        let avail = (self.data.len() - self.pos).min(buf.len());
        buf[..avail].copy_from_slice(&self.data[self.pos..self.pos + avail]);
        self.pos += avail;
        avail
    }

    pub fn write(&mut self, buf: &[u8]) -> usize {
        let end = self.pos + buf.len();
        if end > self.data.len() {
            self.data.resize(end, 0);
        }
        self.data[self.pos..end].copy_from_slice(buf);
        self.pos = end;
        buf.len()
    }

    pub fn seek(&mut self, offset: i64, origin: u32) -> Result<u64, HResult> {
        let base: i64 = match origin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => self.pos as i64,
            STREAM_SEEK_END => self.data.len() as i64,
            _ => return Err(HResult::STG_E_INVALIDFUNCTION),
        };
        let next = base.checked_add(offset).ok_or(HResult::E_INVALIDARG)?;
        if next < 0 {
            return Err(HResult::E_INVALIDARG);
        }
        self.pos = next as usize;
        Ok(self.pos as u64)
    }

    pub fn set_size(&mut self, new_size: usize) {
        self.data.resize(new_size, 0);
    }
}

/// In-memory `IStorage` container supporting nested storages and streams.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MemStorage {
    pub clsid: Guid,
    // lower_name -> (display_name, stream)
    streams: BTreeMap<String, (String, MemStream)>,
    // lower_name -> (display_name, storage)
    storages: BTreeMap<String, (String, MemStorage)>,
}

impl MemStorage {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create_stream(&mut self, name: &str) -> &mut MemStream {
        let key = name.to_ascii_lowercase();
        let entry = self
            .streams
            .entry(key)
            .or_insert_with(|| (name.to_string(), MemStream::new()));
        entry.0 = name.to_string();
        entry.1 = MemStream::new();
        &mut entry.1
    }

    pub fn open_stream(&self, name: &str) -> Result<&MemStream, HResult> {
        self.streams
            .get(&name.to_ascii_lowercase())
            .map(|(_, s)| s)
            .ok_or(HResult::STG_E_FILENOTFOUND)
    }

    pub fn open_stream_mut(&mut self, name: &str) -> Result<&mut MemStream, HResult> {
        self.streams
            .get_mut(&name.to_ascii_lowercase())
            .map(|(_, s)| s)
            .ok_or(HResult::STG_E_FILENOTFOUND)
    }

    pub fn create_storage(&mut self, name: &str) -> &mut MemStorage {
        let key = name.to_ascii_lowercase();
        let entry = self
            .storages
            .entry(key)
            .or_insert_with(|| (name.to_string(), MemStorage::new()));
        entry.0 = name.to_string();
        &mut entry.1
    }

    pub fn open_storage(&self, name: &str) -> Result<&MemStorage, HResult> {
        self.storages
            .get(&name.to_ascii_lowercase())
            .map(|(_, s)| s)
            .ok_or(HResult::STG_E_FILENOTFOUND)
    }

    pub fn open_storage_mut(&mut self, name: &str) -> Result<&mut MemStorage, HResult> {
        self.storages
            .get_mut(&name.to_ascii_lowercase())
            .map(|(_, s)| s)
            .ok_or(HResult::STG_E_FILENOTFOUND)
    }

    pub fn destroy_element(&mut self, name: &str) -> Result<(), HResult> {
        let key = name.to_ascii_lowercase();
        if self.streams.remove(&key).is_some() || self.storages.remove(&key).is_some() {
            Ok(())
        } else {
            Err(HResult::STG_E_FILENOTFOUND)
        }
    }

    pub fn stream_names(&self) -> Vec<String> {
        self.streams.values().map(|(n, _)| n.clone()).collect()
    }

    pub fn storage_names(&self) -> Vec<String> {
        self.storages.values().map(|(n, _)| n.clone()).collect()
    }

    /// Serialize this `MemStorage` tree into an OLE2 Compound File Binary (CFB v3) byte image.
    pub fn to_cfb_bytes(&self) -> Vec<u8> {
        write_cfb(self)
    }

    /// Parse an OLE2 Compound File Binary (CFB v3) byte image into a `MemStorage`.
    pub fn from_cfb_bytes(bytes: &[u8]) -> Result<Self, HResult> {
        read_cfb(bytes)
    }
}

// --- OLE2 Compound File Binary (CFB v3) Writer & Reader ---

struct CfbDirNode {
    name: String,
    obj_type: u8, // 5=root, 1=storage, 2=stream
    clsid: Guid,
    left: u32,
    right: u32,
    child: u32,
    start_sector: u32,
    stream_size: u64,
}

fn cfb_name_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let au: Vec<u16> = a.encode_utf16().collect();
    let bu: Vec<u16> = b.encode_utf16().collect();
    au.len().cmp(&bu.len()).then_with(|| {
        for (&ca, &cb) in au.iter().zip(bu.iter()) {
            let la = char::from_u32(ca as u32)
                .map_or(ca, |c| c.to_ascii_uppercase() as u16);
            let lb = char::from_u32(cb as u32)
                .map_or(cb, |c| c.to_ascii_uppercase() as u16);
            match la.cmp(&lb) {
                std::cmp::Ordering::Equal => continue,
                ord => return ord,
            }
        }
        std::cmp::Ordering::Equal
    })
}

fn build_bst(nodes: &mut [CfbDirNode], indices: &[u32]) -> u32 {
    if indices.is_empty() {
        return CFB_NOSTREAM;
    }
    let mid = indices.len() / 2;
    let root_id = indices[mid];
    let left_id = build_bst(nodes, &indices[..mid]);
    let right_id = build_bst(nodes, &indices[mid + 1..]);
    nodes[root_id as usize].left = left_id;
    nodes[root_id as usize].right = right_id;
    root_id
}

fn collect_cfb_tree(
    storage: &MemStorage,
    nodes: &mut Vec<CfbDirNode>,
    parent_idx: usize,
    sectors: &mut Vec<[u8; CFB_SECTOR_SIZE]>,
    fat: &mut Vec<u32>,
    mini_stream: &mut Vec<u8>,
    mini_fat: &mut Vec<u32>,
) {
    let mut children: Vec<(String, u32)> = Vec::new();

    for (name, stg) in storage.storages.values() {
        let idx = nodes.len() as u32;
        nodes.push(CfbDirNode {
            name: name.clone(),
            obj_type: 1,
            clsid: stg.clsid,
            left: CFB_NOSTREAM,
            right: CFB_NOSTREAM,
            child: CFB_NOSTREAM,
            start_sector: 0,
            stream_size: 0,
        });
        collect_cfb_tree(stg, nodes, idx as usize, sectors, fat, mini_stream, mini_fat);
        children.push((name.clone(), idx));
    }

    for (name, stream) in storage.streams.values() {
        let data = stream.as_bytes();
        let (start_sector, size) = if data.is_empty() {
            (CFB_ENDOFCHAIN, 0u64)
        } else if data.len() < CFB_MINI_STREAM_CUTOFF {
            let start = mini_fat.len() as u32;
            let count = data.len().div_ceil(CFB_MINI_SECTOR_SIZE);
            for i in 0..count {
                let off = i * CFB_MINI_SECTOR_SIZE;
                let end = (off + CFB_MINI_SECTOR_SIZE).min(data.len());
                let mut block = [0u8; CFB_MINI_SECTOR_SIZE];
                block[..end - off].copy_from_slice(&data[off..end]);
                mini_stream.extend_from_slice(&block);
                let next = if i + 1 < count {
                    start + (i as u32) + 1
                } else {
                    CFB_ENDOFCHAIN
                };
                mini_fat.push(next);
            }
            (start, data.len() as u64)
        } else {
            let start = sectors.len() as u32;
            let count = data.len().div_ceil(CFB_SECTOR_SIZE);
            for i in 0..count {
                let off = i * CFB_SECTOR_SIZE;
                let end = (off + CFB_SECTOR_SIZE).min(data.len());
                let mut sec = [0u8; CFB_SECTOR_SIZE];
                sec[..end - off].copy_from_slice(&data[off..end]);
                sectors.push(sec);
                let next = if i + 1 < count {
                    start + (i as u32) + 1
                } else {
                    CFB_ENDOFCHAIN
                };
                fat.push(next);
            }
            (start, data.len() as u64)
        };

        let idx = nodes.len() as u32;
        nodes.push(CfbDirNode {
            name: name.clone(),
            obj_type: 2,
            clsid: Guid::ZERO,
            left: CFB_NOSTREAM,
            right: CFB_NOSTREAM,
            child: CFB_NOSTREAM,
            start_sector,
            stream_size: size,
        });
        children.push((name.clone(), idx));
    }

    children.sort_by(|a, b| cfb_name_cmp(&a.0, &b.0));
    let sorted_ids: Vec<u32> = children.into_iter().map(|(_, id)| id).collect();
    let root_child = build_bst(nodes, &sorted_ids);
    nodes[parent_idx].child = root_child;
}

/// Serialize a `MemStorage` into an OLE2 Compound File Binary (CFB v3) image.
pub fn write_cfb(root: &MemStorage) -> Vec<u8> {
    let mut sectors: Vec<[u8; CFB_SECTOR_SIZE]> = Vec::new();
    let mut fat: Vec<u32> = Vec::new();
    let mut mini_stream: Vec<u8> = Vec::new();
    let mut mini_fat: Vec<u32> = Vec::new();
    let mut nodes: Vec<CfbDirNode> = vec![CfbDirNode {
        name: "Root Entry".to_string(),
        obj_type: 5,
        clsid: root.clsid,
        left: CFB_NOSTREAM,
        right: CFB_NOSTREAM,
        child: CFB_NOSTREAM,
        start_sector: CFB_ENDOFCHAIN,
        stream_size: 0,
    }];

    collect_cfb_tree(
        root,
        &mut nodes,
        0,
        &mut sectors,
        &mut fat,
        &mut mini_stream,
        &mut mini_fat,
    );

    // Store MiniStream in regular sectors if non-empty.
    if !mini_stream.is_empty() {
        let start = sectors.len() as u32;
        let count = mini_stream.len().div_ceil(CFB_SECTOR_SIZE);
        for i in 0..count {
            let off = i * CFB_SECTOR_SIZE;
            let end = (off + CFB_SECTOR_SIZE).min(mini_stream.len());
            let mut sec = [0u8; CFB_SECTOR_SIZE];
            sec[..end - off].copy_from_slice(&mini_stream[off..end]);
            sectors.push(sec);
            fat.push(if i + 1 < count {
                start + (i as u32) + 1
            } else {
                CFB_ENDOFCHAIN
            });
        }
        nodes[0].start_sector = start;
        nodes[0].stream_size = mini_stream.len() as u64;
    }

    // Store MiniFAT sectors if non-empty.
    let (first_mini_fat_sect, num_mini_fat_sects) = if mini_fat.is_empty() {
        (CFB_ENDOFCHAIN, 0u32)
    } else {
        let start = sectors.len() as u32;
        let entries_per_sect = CFB_SECTOR_SIZE / 4;
        let count = mini_fat.len().div_ceil(entries_per_sect);
        for i in 0..count {
            let mut sec = [0xFFu8; CFB_SECTOR_SIZE];
            for j in 0..entries_per_sect {
                let idx = i * entries_per_sect + j;
                let val = mini_fat.get(idx).copied().unwrap_or(CFB_FREESECT);
                sec[j * 4..j * 4 + 4].copy_from_slice(&val.to_le_bytes());
            }
            sectors.push(sec);
            fat.push(if i + 1 < count {
                start + (i as u32) + 1
            } else {
                CFB_ENDOFCHAIN
            });
        }
        (start, count as u32)
    };

    // Store Directory sectors (4 entries per 512-byte sector).
    let first_dir_sect = sectors.len() as u32;
    let dir_sectors_count = nodes.len().div_ceil(4);
    for s in 0..dir_sectors_count {
        let mut sec = [0u8; CFB_SECTOR_SIZE];
        for slot in 0..4 {
            let idx = s * 4 + slot;
            let base = slot * CFB_DIR_ENTRY_SIZE;
            if let Some(node) = nodes.get(idx) {
                let utf16: Vec<u16> = node.name.encode_utf16().take(31).collect();
                for (k, &u) in utf16.iter().enumerate() {
                    sec[base + k * 2..base + k * 2 + 2].copy_from_slice(&u.to_le_bytes());
                }
                let name_bytes_len = ((utf16.len() + 1) * 2) as u16;
                sec[base + 64..base + 66].copy_from_slice(&name_bytes_len.to_le_bytes());
                sec[base + 66] = node.obj_type;
                sec[base + 67] = 1; // Black
                sec[base + 68..base + 72].copy_from_slice(&node.left.to_le_bytes());
                sec[base + 72..base + 76].copy_from_slice(&node.right.to_le_bytes());
                sec[base + 76..base + 80].copy_from_slice(&node.child.to_le_bytes());
                sec[base + 80..base + 96].copy_from_slice(&node.clsid.to_bytes_le());
                sec[base + 116..base + 120].copy_from_slice(&node.start_sector.to_le_bytes());
                sec[base + 120..base + 128].copy_from_slice(&node.stream_size.to_le_bytes());
            } else {
                sec[base + 68..base + 72].copy_from_slice(&CFB_NOSTREAM.to_le_bytes());
                sec[base + 72..base + 76].copy_from_slice(&CFB_NOSTREAM.to_le_bytes());
                sec[base + 76..base + 80].copy_from_slice(&CFB_NOSTREAM.to_le_bytes());
            }
        }
        sectors.push(sec);
        fat.push(if s + 1 < dir_sectors_count {
            first_dir_sect + (s as u32) + 1
        } else {
            CFB_ENDOFCHAIN
        });
    }

    // Allocate FAT sectors (converge on count since FAT sectors appear in FAT).
    let entries_per_fat = CFB_SECTOR_SIZE / 4;
    let mut num_fat_sects = (fat.len() + 1).div_ceil(entries_per_fat).max(1);
    loop {
        let needed = (fat.len() + num_fat_sects).div_ceil(entries_per_fat).max(1);
        if needed == num_fat_sects {
            break;
        }
        num_fat_sects = needed;
    }
    let first_fat_sect = sectors.len() as u32;
    let mut fat_sector_ids = Vec::with_capacity(num_fat_sects);
    for i in 0..num_fat_sects {
        fat_sector_ids.push(first_fat_sect + i as u32);
        fat.push(CFB_FATSECT);
    }
    for i in 0..num_fat_sects {
        let mut sec = [0xFFu8; CFB_SECTOR_SIZE];
        for j in 0..entries_per_fat {
            let idx = i * entries_per_fat + j;
            let val = fat.get(idx).copied().unwrap_or(CFB_FREESECT);
            sec[j * 4..j * 4 + 4].copy_from_slice(&val.to_le_bytes());
        }
        sectors.push(sec);
    }

    // Build 512-byte CFB header.
    let mut header = [0u8; CFB_SECTOR_SIZE];
    header[0..8].copy_from_slice(&CFB_MAGIC);
    header[24..26].copy_from_slice(&0x003Eu16.to_le_bytes());
    header[26..28].copy_from_slice(&0x0003u16.to_le_bytes());
    header[28..30].copy_from_slice(&0xFFFEu16.to_le_bytes());
    header[30..32].copy_from_slice(&9u16.to_le_bytes());
    header[32..34].copy_from_slice(&6u16.to_le_bytes());
    header[44..48].copy_from_slice(&(num_fat_sects as u32).to_le_bytes());
    header[48..52].copy_from_slice(&first_dir_sect.to_le_bytes());
    header[56..60].copy_from_slice(&(CFB_MINI_STREAM_CUTOFF as u32).to_le_bytes());
    header[60..64].copy_from_slice(&first_mini_fat_sect.to_le_bytes());
    header[64..68].copy_from_slice(&num_mini_fat_sects.to_le_bytes());
    header[68..72].copy_from_slice(&CFB_ENDOFCHAIN.to_le_bytes());
    header[72..76].copy_from_slice(&0u32.to_le_bytes());
    for i in 0..109 {
        let val = fat_sector_ids.get(i).copied().unwrap_or(CFB_FREESECT);
        header[76 + i * 4..76 + i * 4 + 4].copy_from_slice(&val.to_le_bytes());
    }

    let mut out = Vec::with_capacity((1 + sectors.len()) * CFB_SECTOR_SIZE);
    out.extend_from_slice(&header);
    for sec in &sectors {
        out.extend_from_slice(sec);
    }
    out
}

fn read_u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn read_u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u64_le(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off],
        b[off + 1],
        b[off + 2],
        b[off + 3],
        b[off + 4],
        b[off + 5],
        b[off + 6],
        b[off + 7],
    ])
}

fn read_sector<'a>(bytes: &'a [u8], sector_id: u32, sector_size: usize) -> Result<&'a [u8], HResult> {
    let start = ((sector_id as usize) + 1)
        .checked_mul(sector_size)
        .ok_or(HResult::STG_E_INVALIDHEADER)?;
    let end = start
        .checked_add(sector_size)
        .ok_or(HResult::STG_E_INVALIDHEADER)?;
    bytes.get(start..end).ok_or(HResult::STG_E_INVALIDHEADER)
}

fn read_chain(
    bytes: &[u8],
    fat: &[u32],
    start: u32,
    sector_size: usize,
) -> Result<Vec<u8>, HResult> {
    let mut out = Vec::new();
    let mut cur = start;
    let mut steps = 0usize;
    let max_steps = fat.len().max(1);
    while cur != CFB_ENDOFCHAIN && cur != CFB_FREESECT {
        if steps > max_steps {
            return Err(HResult::STG_E_INVALIDHEADER);
        }
        steps += 1;
        out.extend_from_slice(read_sector(bytes, cur, sector_size)?);
        cur = *fat.get(cur as usize).ok_or(HResult::STG_E_INVALIDHEADER)?;
    }
    Ok(out)
}

fn read_mini_chain(
    mini_stream: &[u8],
    mini_fat: &[u32],
    start: u32,
    size: usize,
) -> Result<Vec<u8>, HResult> {
    let mut out = Vec::with_capacity(size);
    let mut cur = start;
    let mut steps = 0usize;
    let max_steps = mini_fat.len().max(1);
    while cur != CFB_ENDOFCHAIN && cur != CFB_FREESECT && out.len() < size {
        if steps > max_steps {
            return Err(HResult::STG_E_INVALIDHEADER);
        }
        steps += 1;
        let off = (cur as usize) * CFB_MINI_SECTOR_SIZE;
        let end = off + CFB_MINI_SECTOR_SIZE;
        let slice = mini_stream
            .get(off..end)
            .ok_or(HResult::STG_E_INVALIDHEADER)?;
        let need = (size - out.len()).min(CFB_MINI_SECTOR_SIZE);
        out.extend_from_slice(&slice[..need]);
        cur = *mini_fat
            .get(cur as usize)
            .ok_or(HResult::STG_E_INVALIDHEADER)?;
    }
    Ok(out)
}

/// Parse an OLE2 Compound File Binary (CFB v3) byte image into a `MemStorage`.
pub fn read_cfb(bytes: &[u8]) -> Result<MemStorage, HResult> {
    if bytes.len() < CFB_SECTOR_SIZE || bytes[0..8] != CFB_MAGIC {
        return Err(HResult::STG_E_INVALIDHEADER);
    }
    let sector_shift = read_u16_le(bytes, 30);
    if sector_shift != 9 && sector_shift != 12 {
        return Err(HResult::STG_E_INVALIDHEADER);
    }
    let sector_size = 1usize << sector_shift;
    let num_fat_sects = read_u32_le(bytes, 44) as usize;
    let first_dir_sect = read_u32_le(bytes, 48);
    let mini_cutoff = read_u32_le(bytes, 56) as usize;
    let first_mini_fat_sect = read_u32_le(bytes, 60);
    let first_difat_sect = read_u32_le(bytes, 68);
    let num_difat_sects = read_u32_le(bytes, 72) as usize;

    // Collect FAT sector IDs from header DIFAT + chained DIFAT sectors.
    let mut fat_sect_ids = Vec::with_capacity(num_fat_sects);
    for i in 0..109 {
        let sid = read_u32_le(bytes, 76 + i * 4);
        if sid != CFB_FREESECT && sid != CFB_ENDOFCHAIN {
            fat_sect_ids.push(sid);
        }
    }
    let mut difat_cur = first_difat_sect;
    for _ in 0..num_difat_sects {
        if difat_cur == CFB_ENDOFCHAIN || difat_cur == CFB_FREESECT {
            break;
        }
        let sec = read_sector(bytes, difat_cur, sector_size)?;
        let count = (sector_size / 4) - 1;
        for i in 0..count {
            let sid = read_u32_le(sec, i * 4);
            if sid != CFB_FREESECT && sid != CFB_ENDOFCHAIN {
                fat_sect_ids.push(sid);
            }
        }
        difat_cur = read_u32_le(sec, count * 4);
    }

    // Build flat FAT table.
    let mut fat = Vec::new();
    for &sid in &fat_sect_ids {
        let sec = read_sector(bytes, sid, sector_size)?;
        for i in 0..(sector_size / 4) {
            fat.push(read_u32_le(sec, i * 4));
        }
    }

    // Read directory stream and parse 128-byte entries.
    let dir_bytes = read_chain(bytes, &fat, first_dir_sect, sector_size)?;
    let entry_count = dir_bytes.len() / CFB_DIR_ENTRY_SIZE;
    if entry_count == 0 {
        return Err(HResult::STG_E_INVALIDHEADER);
    }

    let mut nodes = Vec::with_capacity(entry_count);
    for i in 0..entry_count {
        let e = &dir_bytes[i * CFB_DIR_ENTRY_SIZE..(i + 1) * CFB_DIR_ENTRY_SIZE];
        let name_len_bytes = (read_u16_le(e, 64) as usize).min(64);
        let u16_count = name_len_bytes / 2;
        let mut u16s = Vec::with_capacity(u16_count);
        for k in 0..u16_count {
            let v = read_u16_le(e, k * 2);
            if v == 0 {
                break;
            }
            u16s.push(v);
        }
        let name = String::from_utf16_lossy(&u16s);
        let mut clsid_bytes = [0u8; 16];
        clsid_bytes.copy_from_slice(&e[80..96]);
        let obj_type = e[66];
        let raw_size = if sector_size == 512 {
            read_u32_le(e, 120) as u64
        } else {
            read_u64_le(e, 120)
        };
        nodes.push(CfbDirNode {
            name,
            obj_type,
            clsid: Guid::from_bytes_le(clsid_bytes),
            left: read_u32_le(e, 68),
            right: read_u32_le(e, 72),
            child: read_u32_le(e, 76),
            start_sector: read_u32_le(e, 116),
            stream_size: raw_size,
        });
    }

    // Read MiniFAT and Root's MiniStream if present.
    let mini_fat: Vec<u32> = if first_mini_fat_sect != CFB_ENDOFCHAIN
        && first_mini_fat_sect != CFB_FREESECT
    {
        let raw = read_chain(bytes, &fat, first_mini_fat_sect, sector_size)?;
        (0..raw.len() / 4).map(|i| read_u32_le(&raw, i * 4)).collect()
    } else {
        Vec::new()
    };

    let mini_stream = if nodes[0].start_sector != CFB_ENDOFCHAIN
        && nodes[0].start_sector != CFB_FREESECT
        && nodes[0].stream_size > 0
    {
        let mut ms = read_chain(bytes, &fat, nodes[0].start_sector, sector_size)?;
        ms.truncate(nodes[0].stream_size as usize);
        ms
    } else {
        Vec::new()
    };

    fn populate_storage(
        node_idx: u32,
        nodes: &[CfbDirNode],
        bytes: &[u8],
        fat: &[u32],
        mini_stream: &[u8],
        mini_fat: &[u32],
        sector_size: usize,
        mini_cutoff: usize,
        out: &mut MemStorage,
        visited: &mut Vec<bool>,
    ) -> Result<(), HResult> {
        if node_idx == CFB_NOSTREAM {
            return Ok(());
        }
        let idx = node_idx as usize;
        if idx >= nodes.len() || visited[idx] {
            return Ok(());
        }
        visited[idx] = true;
        let node = &nodes[idx];

        populate_storage(
            node.left,
            nodes,
            bytes,
            fat,
            mini_stream,
            mini_fat,
            sector_size,
            mini_cutoff,
            out,
            visited,
        )?;
        populate_storage(
            node.right,
            nodes,
            bytes,
            fat,
            mini_stream,
            mini_fat,
            sector_size,
            mini_cutoff,
            out,
            visited,
        )?;

        match node.obj_type {
            1 => {
                let mut child_stg = MemStorage {
                    clsid: node.clsid,
                    ..MemStorage::new()
                };
                populate_storage(
                    node.child,
                    nodes,
                    bytes,
                    fat,
                    mini_stream,
                    mini_fat,
                    sector_size,
                    mini_cutoff,
                    &mut child_stg,
                    visited,
                )?;
                let key = node.name.to_ascii_lowercase();
                out.storages.insert(key, (node.name.clone(), child_stg));
            }
            2 => {
                let size = node.stream_size as usize;
                let data = if size == 0 {
                    Vec::new()
                } else if size < mini_cutoff {
                    read_mini_chain(mini_stream, mini_fat, node.start_sector, size)?
                } else {
                    let mut raw = read_chain(bytes, fat, node.start_sector, sector_size)?;
                    raw.truncate(size);
                    raw
                };
                let key = node.name.to_ascii_lowercase();
                out.streams
                    .insert(key, (node.name.clone(), MemStream::from_bytes(data)));
            }
            _ => {}
        }
        Ok(())
    }

    let mut root_stg = MemStorage {
        clsid: nodes[0].clsid,
        ..MemStorage::new()
    };
    let mut visited = vec![false; nodes.len()];
    visited[0] = true;
    populate_storage(
        nodes[0].child,
        &nodes,
        bytes,
        &fat,
        &mini_stream,
        &mini_fat,
        sector_size,
        mini_cutoff,
        &mut root_stg,
        &mut visited,
    )?;
    Ok(root_stg)
}

// --- IMoniker ---

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Moniker {
    File(String),
    Item { delim: String, item: String },
    Class(Guid),
    Composite(Vec<Moniker>),
}

impl Moniker {
    pub fn file(path: &str) -> Self {
        Self::File(path.to_string())
    }

    pub fn item(delim: &str, item: &str) -> Self {
        Self::Item {
            delim: delim.to_string(),
            item: item.to_string(),
        }
    }

    pub fn class(clsid: Guid) -> Self {
        Self::Class(clsid)
    }

    pub fn compose_with(&self, right: Moniker) -> Self {
        let mut parts = match self {
            Self::Composite(v) => v.clone(),
            other => vec![other.clone()],
        };
        match right {
            Self::Composite(v) => parts.extend(v),
            other => parts.push(other),
        }
        Self::Composite(parts)
    }

    pub fn get_display_name(&self) -> String {
        match self {
            Self::File(p) => p.clone(),
            Self::Item { delim, item } => format!("{delim}{item}"),
            Self::Class(clsid) => format!("clsid:{clsid}"),
            Self::Composite(parts) => parts.iter().map(|m| m.get_display_name()).collect(),
        }
    }

    /// Parse a display name like `clsid:{...}` or `C:\doc.ole!Sheet1`.
    pub fn parse_display_name(display: &str) -> Result<Self, HResult> {
        let trimmed = display.trim();
        if trimmed.is_empty() {
            return Err(HResult::MK_E_SYNTAX);
        }
        if let Some(rest) = trimmed
            .strip_prefix("clsid:")
            .or_else(|| trimmed.strip_prefix("CLSID:"))
        {
            let g = Guid::parse(rest).map_err(|_| HResult::MK_E_SYNTAX)?;
            return Ok(Self::Class(g));
        }
        if let Some(bang) = trimmed.find('!') {
            let left = &trimmed[..bang];
            let right = &trimmed[bang + 1..];
            if left.is_empty() || right.is_empty() {
                return Err(HResult::MK_E_SYNTAX);
            }
            return Ok(Self::file(left).compose_with(Self::item("!", right)));
        }
        Ok(Self::file(trimmed))
    }
}

// --- OLE Automation: BSTR, SafeArray, Variant ---

/// Length-prefixed UTF-16 OLE Automation string (`BSTR`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BStr {
    units: Vec<u16>,
}

impl BStr {
    pub fn from_str(s: &str) -> Self {
        Self {
            units: s.encode_utf16().collect(),
        }
    }

    pub fn from_utf16(units: Vec<u16>) -> Self {
        Self { units }
    }

    pub fn as_utf16(&self) -> &[u16] {
        &self.units
    }

    pub fn char_len(&self) -> usize {
        self.units.len()
    }

    pub fn byte_len(&self) -> usize {
        self.units.len() * 2
    }

    pub fn to_string_lossy(&self) -> String {
        String::from_utf16_lossy(&self.units)
    }

    /// Wire layout: 4-byte LE byte length prefix + UTF-16LE code units + 2-byte null terminator.
    pub fn to_wire_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + self.byte_len() + 2);
        out.extend_from_slice(&(self.byte_len() as u32).to_le_bytes());
        for &u in &self.units {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&[0, 0]);
        out
    }

    pub fn from_wire_bytes(bytes: &[u8]) -> Result<Self, HResult> {
        if bytes.len() < 6 {
            return Err(HResult::E_INVALIDARG);
        }
        let byte_len = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        if byte_len % 2 != 0 || 4 + byte_len + 2 > bytes.len() {
            return Err(HResult::E_INVALIDARG);
        }
        let count = byte_len / 2;
        let mut units = Vec::with_capacity(count);
        for i in 0..count {
            units.push(u16::from_le_bytes([
                bytes[4 + i * 2],
                bytes[4 + i * 2 + 1],
            ]));
        }
        Ok(Self { units })
    }
}

/// Dimension descriptor for `SafeArray`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SafeArrayBound {
    pub c_elements: u32,
    pub l_bound: i32,
}

/// Multi-dimensional OLE Automation `SAFEARRAY`.
#[derive(Debug, Clone, PartialEq)]
pub struct SafeArray {
    pub elem_vt: u16,
    bounds: Vec<SafeArrayBound>,
    elements: Vec<Variant>,
}

impl SafeArray {
    pub fn new(elem_vt: u16, bounds: Vec<SafeArrayBound>) -> Result<Self, HResult> {
        if bounds.is_empty() {
            return Err(HResult::E_INVALIDARG);
        }
        let mut total: usize = 1;
        for b in &bounds {
            total = total
                .checked_mul(b.c_elements as usize)
                .ok_or(HResult::E_OUTOFMEMORY)?;
        }
        Ok(Self {
            elem_vt,
            bounds,
            elements: vec![Variant::Empty; total],
        })
    }

    pub fn dims(&self) -> usize {
        self.bounds.len()
    }

    pub fn lbound(&self, dim_1based: usize) -> Result<i32, HResult> {
        self.bounds
            .get(dim_1based.wrapping_sub(1))
            .map(|b| b.l_bound)
            .ok_or(HResult::DISP_E_BADINDEX)
    }

    pub fn ubound(&self, dim_1based: usize) -> Result<i32, HResult> {
        let b = self
            .bounds
            .get(dim_1based.wrapping_sub(1))
            .ok_or(HResult::DISP_E_BADINDEX)?;
        Ok(b.l_bound + (b.c_elements as i32) - 1)
    }

    fn flat_index(&self, indices: &[i32]) -> Result<usize, HResult> {
        if indices.len() != self.bounds.len() {
            return Err(HResult::DISP_E_BADINDEX);
        }
        let mut flat = 0usize;
        let mut stride = 1usize;
        for (i, &idx) in indices.iter().enumerate() {
            let b = self.bounds[i];
            let rel = idx.checked_sub(b.l_bound).ok_or(HResult::DISP_E_BADINDEX)?;
            if rel < 0 || (rel as u32) >= b.c_elements {
                return Err(HResult::DISP_E_BADINDEX);
            }
            flat += (rel as usize) * stride;
            stride *= b.c_elements as usize;
        }
        Ok(flat)
    }

    pub fn put_element(&mut self, indices: &[i32], value: Variant) -> Result<(), HResult> {
        let idx = self.flat_index(indices)?;
        self.elements[idx] = value;
        Ok(())
    }

    pub fn get_element(&self, indices: &[i32]) -> Result<&Variant, HResult> {
        let idx = self.flat_index(indices)?;
        Ok(&self.elements[idx])
    }
}

/// OLE Automation `VARIANT`.
#[derive(Debug, Clone, PartialEq)]
pub enum Variant {
    Empty,
    Null,
    I2(i16),
    I4(i32),
    I8(i64),
    UI1(u8),
    UI2(u16),
    UI4(u32),
    UI8(u64),
    R4(f32),
    R8(f64),
    Bool(bool),
    BStr(BStr),
    Error(HResult),
    Array(SafeArray),
}

impl Variant {
    pub fn vt(&self) -> u16 {
        match self {
            Self::Empty => VT_EMPTY,
            Self::Null => VT_NULL,
            Self::I2(_) => VT_I2,
            Self::I4(_) => VT_I4,
            Self::I8(_) => VT_I8,
            Self::UI1(_) => VT_UI1,
            Self::UI2(_) => VT_UI2,
            Self::UI4(_) => VT_UI4,
            Self::UI8(_) => VT_UI8,
            Self::R4(_) => VT_R4,
            Self::R8(_) => VT_R8,
            Self::Bool(_) => VT_BOOL,
            Self::BStr(_) => VT_BSTR,
            Self::Error(_) => VT_ERROR,
            Self::Array(sa) => VT_ARRAY | sa.elem_vt,
        }
    }

    /// `VariantChangeType` coercion for common numeric, boolean, and BSTR conversions.
    pub fn change_type(&self, target_vt: u16) -> Result<Variant, HResult> {
        if self.vt() == target_vt {
            return Ok(self.clone());
        }
        match target_vt {
            VT_BSTR => {
                let s = match self {
                    Self::Empty => String::new(),
                    Self::I2(v) => v.to_string(),
                    Self::I4(v) => v.to_string(),
                    Self::I8(v) => v.to_string(),
                    Self::UI1(v) => v.to_string(),
                    Self::UI2(v) => v.to_string(),
                    Self::UI4(v) => v.to_string(),
                    Self::UI8(v) => v.to_string(),
                    Self::R4(v) => v.to_string(),
                    Self::R8(v) => v.to_string(),
                    Self::Bool(b) => if *b { "True" } else { "False" }.to_string(),
                    Self::BStr(b) => b.to_string_lossy(),
                    _ => return Err(HResult::DISP_E_TYPEMISMATCH),
                };
                Ok(Self::BStr(BStr::from_str(&s)))
            }
            VT_I4 => match self {
                Self::Empty => Ok(Self::I4(0)),
                Self::I2(v) => Ok(Self::I4(*v as i32)),
                Self::I4(v) => Ok(Self::I4(*v)),
                Self::UI1(v) => Ok(Self::I4(*v as i32)),
                Self::UI2(v) => Ok(Self::I4(*v as i32)),
                Self::R8(v) => Ok(Self::I4(*v as i32)),
                Self::Bool(b) => Ok(Self::I4(if *b { -1 } else { 0 })),
                Self::BStr(b) => b
                    .to_string_lossy()
                    .trim()
                    .parse::<i32>()
                    .map(Self::I4)
                    .map_err(|_| HResult::DISP_E_TYPEMISMATCH),
                _ => Err(HResult::DISP_E_TYPEMISMATCH),
            },
            VT_R8 => match self {
                Self::Empty => Ok(Self::R8(0.0)),
                Self::I2(v) => Ok(Self::R8(*v as f64)),
                Self::I4(v) => Ok(Self::R8(*v as f64)),
                Self::R4(v) => Ok(Self::R8(*v as f64)),
                Self::BStr(b) => b
                    .to_string_lossy()
                    .trim()
                    .parse::<f64>()
                    .map(Self::R8)
                    .map_err(|_| HResult::DISP_E_TYPEMISMATCH),
                _ => Err(HResult::DISP_E_TYPEMISMATCH),
            },
            VT_BOOL => match self {
                Self::Empty => Ok(Self::Bool(false)),
                Self::I4(v) => Ok(Self::Bool(*v != 0)),
                Self::I2(v) => Ok(Self::Bool(*v != 0)),
                Self::BStr(b) => match b.to_string_lossy().trim().to_ascii_lowercase().as_str() {
                    "true" | "1" | "-1" => Ok(Self::Bool(true)),
                    "false" | "0" => Ok(Self::Bool(false)),
                    _ => Err(HResult::DISP_E_TYPEMISMATCH),
                },
                _ => Err(HResult::DISP_E_TYPEMISMATCH),
            },
            _ => Err(HResult::DISP_E_TYPEMISMATCH),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct DummyObj;
    impl ComObject for DummyObj {
        fn query_interface(&self, iid: &Guid) -> bool {
            *iid == IID_IUNKNOWN || *iid == IID_ISTREAM
        }
        fn type_name(&self) -> &'static str {
            "DummyObj"
        }
    }

    struct DummyFactory;
    impl ClassFactory for DummyFactory {
        fn create_instance(&self, _iid: &Guid) -> Result<Box<dyn ComObject>, HResult> {
            Ok(Box::new(DummyObj))
        }
    }

    #[test]
    fn com_init_registry_factory_and_refcounting() {
        let mut com = ComRuntime::new();
        let clsid = Guid::parse("{11111111-2222-3333-4444-555555555555}").unwrap();
        com.register_class(clsid, Some("Vibe.Dummy.1"), "Dummy", Box::new(DummyFactory));

        assert_eq!(com.clsid_from_prog_id("vibe.dummy.1").unwrap(), clsid);
        assert_eq!(com.prog_id_from_clsid(&clsid).unwrap(), "Vibe.Dummy.1");

        // Uninitialized thread fails.
        assert_eq!(
            com.co_create_instance(1, &clsid, &IID_IUNKNOWN),
            Err(HResult::CO_E_NOTINITIALIZED)
        );

        assert_eq!(com.co_initialize_ex(1, COINIT_APARTMENTTHREADED), HResult::S_OK);
        assert_eq!(
            com.co_initialize_ex(1, COINIT_APARTMENTTHREADED),
            HResult::S_FALSE
        );
        assert_eq!(
            com.co_initialize_ex(1, COINIT_MULTITHREADED),
            HResult::RPC_E_CHANGED_MODE
        );

        let obj = com.co_create_instance(1, &clsid, &IID_ISTREAM).unwrap();
        assert_eq!(com.ref_count(obj), Some(1));
        assert_eq!(com.query_interface(obj, &IID_ISTREAM).unwrap(), obj);
        assert_eq!(com.ref_count(obj), Some(2));
        assert_eq!(
            com.query_interface(obj, &IID_ISTORAGE),
            Err(HResult::E_NOINTERFACE)
        );
        assert_eq!(com.release(obj).unwrap(), 1);
        assert_eq!(com.release(obj).unwrap(), 0);
        assert_eq!(com.ref_count(obj), None);

        com.co_uninitialize(1);
        assert!(com.is_initialized(1));
        com.co_uninitialize(1);
        assert!(!com.is_initialized(1));
    }

    #[test]
    fn ole2_cfb_roundtrip_nested_storages_mini_and_large_streams() {
        let mut root = MemStorage::new();
        root.clsid = Guid::parse("{00020906-0000-0000-C000-000000000046}").unwrap();

        // Small stream (< 4096 bytes) -> MiniStream / MiniFAT.
        let s_small = root.create_stream("SummaryInfo");
        s_small.write(b"vibeOS OLE2 mini-stream payload");

        // Large stream (>= 4096 bytes) -> regular FAT chain.
        let large_payload: Vec<u8> = (0..6000).map(|i| (i % 251) as u8).collect();
        root.create_stream("WordDocument").write(&large_payload);

        // Nested sub-storage with its own stream.
        let sub = root.create_storage("Macros");
        sub.create_stream("VBA").write(b"Sub AutoOpen()\r\nEnd Sub");

        let cfb = root.to_cfb_bytes();
        assert_eq!(&cfb[0..8], &CFB_MAGIC);

        let parsed = MemStorage::from_cfb_bytes(&cfb).unwrap();
        assert_eq!(parsed.clsid, root.clsid);
        assert_eq!(
            parsed.open_stream("summaryinfo").unwrap().as_bytes(),
            b"vibeOS OLE2 mini-stream payload"
        );
        assert_eq!(
            parsed.open_stream("WordDocument").unwrap().as_bytes(),
            large_payload.as_slice()
        );
        let parsed_sub = parsed.open_storage("MACROS").unwrap();
        assert_eq!(
            parsed_sub.open_stream("VBA").unwrap().as_bytes(),
            b"Sub AutoOpen()\r\nEnd Sub"
        );
    }

    #[test]
    fn moniker_bstr_variant_and_safearray() {
        let mk = Moniker::parse_display_name(r"C:\docs\book.xls!Sheet1").unwrap();
        assert_eq!(mk.get_display_name(), r"C:\docs\book.xls!Sheet1");
        let cmk =
            Moniker::parse_display_name("clsid:{00000001-0000-0000-C000-000000000046}").unwrap();
        assert_eq!(cmk, Moniker::class(IID_ICLASSFACTORY));

        let b = BStr::from_str("Hello OLE");
        let wire = b.to_wire_bytes();
        assert_eq!(BStr::from_wire_bytes(&wire).unwrap(), b);

        let v_str = Variant::BStr(BStr::from_str("42"));
        assert_eq!(v_str.change_type(VT_I4).unwrap(), Variant::I4(42));
        assert_eq!(
            Variant::I4(123).change_type(VT_BSTR).unwrap(),
            Variant::BStr(BStr::from_str("123"))
        );

        let mut sa = SafeArray::new(
            VT_I4,
            vec![
                SafeArrayBound {
                    c_elements: 2,
                    l_bound: 1,
                },
                SafeArrayBound {
                    c_elements: 3,
                    l_bound: 0,
                },
            ],
        )
        .unwrap();
        assert_eq!(sa.lbound(1).unwrap(), 1);
        assert_eq!(sa.ubound(1).unwrap(), 2);
        sa.put_element(&[2, 1], Variant::I4(99)).unwrap();
        assert_eq!(sa.get_element(&[2, 1]).unwrap(), &Variant::I4(99));
        assert_eq!(sa.get_element(&[0, 0]), Err(HResult::DISP_E_BADINDEX));
    }
}
