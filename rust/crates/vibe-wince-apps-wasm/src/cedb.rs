//! CEDB / ActiveSync database store and delta-sync helper.
//! Grounded in `/home/dev/src/WINCE600/PRIVATE/TEST/BASEOS/FILESYS/DATABASE/DBTST/dbtst.h`.

pub const DB_DBASE_TYPE_TEST: u32 = 555;
pub const CEDB_MAX_DBS: usize = 8;
pub const CEDB_MAX_RECORDS: usize = 64;
pub const CEDB_MAX_PAYLOAD: usize = 64;

pub const CEDB_SEEK_BEGINNING: u32 = 0x0000_0001;
pub const CEDB_SEEK_CURRENT: u32 = 0x0000_0002;
pub const CEDB_SEEK_END: u32 = 0x0000_0004;

pub const CEVT_I2: u16 = 2;
pub const CEVT_UI2: u16 = 18;
pub const CEVT_I4: u16 = 3;
pub const CEVT_UI4: u16 = 19;
pub const CEVT_BOOL: u16 = 11;
pub const CEVT_LPWSTR: u16 = 31;
pub const CEVT_BLOB: u16 = 65;

#[derive(Clone, Copy)]
pub struct CeRecord {
    pub oid: u32,
    pub used: bool,
    pub dirty: bool,
    pub prop_type: u16,
    pub len: u16,
    pub data: [u8; CEDB_MAX_PAYLOAD],
}

impl CeRecord {
    pub const fn empty() -> Self {
        Self {
            oid: 0,
            used: false,
            dirty: false,
            prop_type: 0,
            len: 0,
            data: [0; CEDB_MAX_PAYLOAD],
        }
    }
}

pub struct CeDatabase {
    pub used: bool,
    pub db_type: u32,
    pub next_oid: u32,
    pub cursor: usize,
    pub name_len: u8,
    pub name: [u8; 32],
    pub records: [CeRecord; CEDB_MAX_RECORDS],
}

impl CeDatabase {
    pub const fn empty() -> Self {
        Self {
            used: false,
            db_type: 0,
            next_oid: 1,
            cursor: 0,
            name_len: 0,
            name: [0; 32],
            records: [CeRecord::empty(); CEDB_MAX_RECORDS],
        }
    }
}

pub struct CeDbStore {
    pub dbs: [CeDatabase; CEDB_MAX_DBS],
}

impl CeDbStore {
    pub const fn new() -> Self {
        Self {
            dbs: [const { CeDatabase::empty() }; CEDB_MAX_DBS],
        }
    }

    pub fn reset(&mut self) {
        let mut i = 0;
        while i < CEDB_MAX_DBS {
            self.dbs[i] = CeDatabase::empty();
            i += 1;
        }
    }

    pub fn create_db(&mut self, db_type: u32, name: &[u8]) -> i32 {
        let mut i = 0;
        while i < CEDB_MAX_DBS {
            if !self.dbs[i].used {
                let db = &mut self.dbs[i];
                *db = CeDatabase::empty();
                db.used = true;
                db.db_type = db_type;
                let n = name.len().min(32);
                db.name_len = n as u8;
                db.name[..n].copy_from_slice(&name[..n]);
                return i as i32;
            }
            i += 1;
        }
        -1
    }

    pub fn find_db_by_type(&self, db_type: u32) -> i32 {
        let mut i = 0;
        while i < CEDB_MAX_DBS {
            if self.dbs[i].used && self.dbs[i].db_type == db_type {
                return i as i32;
            }
            i += 1;
        }
        -1
    }

    pub fn delete_db(&mut self, handle: usize) -> bool {
        if handle < CEDB_MAX_DBS && self.dbs[handle].used {
            self.dbs[handle] = CeDatabase::empty();
            true
        } else {
            false
        }
    }

    pub fn write_record(&mut self, handle: usize, prop_type: u16, payload: &[u8]) -> u32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return 0;
        }
        let db = &mut self.dbs[handle];
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            if !db.records[i].used {
                let oid = db.next_oid;
                db.next_oid = db.next_oid.saturating_add(1);
                let rec = &mut db.records[i];
                rec.oid = oid;
                rec.used = true;
                rec.dirty = true;
                rec.prop_type = prop_type;
                let n = payload.len().min(CEDB_MAX_PAYLOAD);
                rec.len = n as u16;
                rec.data[..n].copy_from_slice(&payload[..n]);
                return oid;
            }
            i += 1;
        }
        0
    }

    pub fn read_record(&self, handle: usize, oid: u32, out: &mut [u8]) -> i32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return -1;
        }
        let db = &self.dbs[handle];
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            let rec = &db.records[i];
            if rec.used && rec.oid == oid {
                let n = (rec.len as usize).min(out.len());
                out[..n].copy_from_slice(&rec.data[..n]);
                return n as i32;
            }
            i += 1;
        }
        -1
    }

    pub fn delete_record(&mut self, handle: usize, oid: u32) -> bool {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return false;
        }
        let db = &mut self.dbs[handle];
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            if db.records[i].used && db.records[i].oid == oid {
                db.records[i] = CeRecord::empty();
                return true;
            }
            i += 1;
        }
        false
    }

    pub fn record_count(&self, handle: usize) -> u32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return 0;
        }
        let mut c = 0u32;
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            if self.dbs[handle].records[i].used {
                c += 1;
            }
            i += 1;
        }
        c
    }

    pub fn seek(&mut self, handle: usize, origin: u32, offset: i32) -> u32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return 0;
        }
        let db = &mut self.dbs[handle];
        let base = match origin {
            CEDB_SEEK_BEGINNING => 0i32,
            CEDB_SEEK_CURRENT => db.cursor as i32,
            CEDB_SEEK_END => (CEDB_MAX_RECORDS - 1) as i32,
            _ => db.cursor as i32,
        };
        let target = (base + offset).clamp(0, (CEDB_MAX_RECORDS - 1) as i32) as usize;
        db.cursor = target;
        target as u32
    }

    /// ActiveSync helper: FNV-1a delta digest over all dirty records and clears dirty flags.
    pub fn activesync_commit_delta(&mut self, handle: usize) -> u32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return 0;
        }
        let mut hash: u32 = 0x811c_9dc5;
        let db = &mut self.dbs[handle];
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            let rec = &mut db.records[i];
            if rec.used && rec.dirty {
                for b in rec.oid.to_le_bytes() {
                    hash ^= b as u32;
                    hash = hash.wrapping_mul(0x0100_0193);
                }
                let mut j = 0usize;
                while j < rec.len as usize {
                    hash ^= rec.data[j] as u32;
                    hash = hash.wrapping_mul(0x0100_0193);
                    j += 1;
                }
                rec.dirty = false;
            }
            i += 1;
        }
        hash
    }

    pub fn dirty_count(&self, handle: usize) -> u32 {
        if handle >= CEDB_MAX_DBS || !self.dbs[handle].used {
            return 0;
        }
        let mut c = 0u32;
        let mut i = 0;
        while i < CEDB_MAX_RECORDS {
            if self.dbs[handle].records[i].used && self.dbs[handle].records[i].dirty {
                c += 1;
            }
            i += 1;
        }
        c
    }
}
