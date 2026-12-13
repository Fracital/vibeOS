//! Clean-room NVMe storage driver (`stornvme.sys`), ported from LiberNT's
//! `drivers/storage` architecture.
//!
//! Covers:
//! - Admin and I/O Submission/Completion Queues with phase tags and doorbell
//!   registers.
//! - `IdentifyController`, `IdentifyNamespace`, `Read`, `Write`, and `Flush`
//!   commands backed by an in-memory sparse block namespace.

use super::alloc::collections::{BTreeMap, BTreeSet};
use super::alloc::string::{String, ToString};
use super::alloc::vec;
use super::alloc::vec::Vec;

pub const ADMIN_OP_DELETE_IO_SQ: u8 = 0x00;
pub const ADMIN_OP_CREATE_IO_SQ: u8 = 0x01;
pub const ADMIN_OP_DELETE_IO_CQ: u8 = 0x04;
pub const ADMIN_OP_CREATE_IO_CQ: u8 = 0x05;
pub const ADMIN_OP_IDENTIFY: u8 = 0x06;

pub const NVM_OP_FLUSH: u8 = 0x00;
pub const NVM_OP_WRITE: u8 = 0x01;
pub const NVM_OP_READ: u8 = 0x02;

pub const IDENTIFY_CNS_NAMESPACE: u32 = 0x00;
pub const IDENTIFY_CNS_CONTROLLER: u32 = 0x01;

pub const NVME_SC_SUCCESS: u8 = 0x00;
pub const NVME_SC_INVALID_OPCODE: u8 = 0x01;
pub const NVME_SC_INVALID_FIELD: u8 = 0x02;
pub const NVME_SC_INVALID_NS: u8 = 0x0B;
pub const NVME_SC_LBA_OUT_OF_RANGE: u8 = 0x80;

const DEFAULT_DMA_BASE: u64 = 0x1000_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NvmeError {
    ControllerDisabled,
    QueueNotFound(u16),
    QueueFull(u16),
    NamespaceNotFound(u32),
    InvalidBlockAlignment { len: usize, lba_size: u32 },
    LbaOutOfRange { start_lba: u64, count: u64, total: u64 },
    CommandFailed { command_id: u16, status_code: u8 },
    NoCompletionReady(u16),
}

/// 64-byte NVMe Submission Queue Entry (SQE).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NvmeSubmissionEntry {
    pub opcode: u8,
    pub flags: u8,
    pub command_id: u16,
    pub nsid: u32,
    pub prp1: u64,
    pub prp2: u64,
    pub cdw10: u32,
    pub cdw11: u32,
    pub cdw12: u32,
    pub cdw13: u32,
    pub cdw14: u32,
    pub cdw15: u32,
}

/// 16-byte NVMe Completion Queue Entry (CQE) with Phase Tag bit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NvmeCompletionEntry {
    pub dw0: u32,
    pub dw1: u32,
    pub sq_head: u16,
    pub sq_id: u16,
    pub command_id: u16,
    /// Bit 0 = Phase Tag (P), Bits 1..=8 = Status Code (SC), Bits 9..=11 = SCT.
    pub status_and_phase: u16,
}

impl NvmeCompletionEntry {
    pub fn new(sq_head: u16, sq_id: u16, command_id: u16, status_code: u8, phase: bool) -> Self {
        let status_and_phase = ((status_code as u16) << 1) | u16::from(phase);
        Self {
            dw0: 0,
            dw1: 0,
            sq_head,
            sq_id,
            command_id,
            status_and_phase,
        }
    }

    pub fn phase_tag(&self) -> bool {
        (self.status_and_phase & 1) != 0
    }

    pub fn status_code(&self) -> u8 {
        ((self.status_and_phase >> 1) & 0xFF) as u8
    }

    pub fn is_success(&self) -> bool {
        self.status_code() == NVME_SC_SUCCESS
    }
}

#[derive(Debug, Clone)]
pub struct NvmeSubmissionQueue {
    pub qid: u16,
    pub cq_id: u16,
    pub capacity: u16,
    pub head: u16,
    pub tail: u16,
    pub tail_doorbell: u16,
    pub entries: Vec<NvmeSubmissionEntry>,
}

impl NvmeSubmissionQueue {
    pub fn new(qid: u16, cq_id: u16, capacity: u16) -> Self {
        let cap = capacity.max(2);
        Self {
            qid,
            cq_id,
            capacity: cap,
            head: 0,
            tail: 0,
            tail_doorbell: 0,
            entries: vec![NvmeSubmissionEntry::default(); cap as usize],
        }
    }

    pub fn submit(&mut self, entry: NvmeSubmissionEntry) -> Result<u16, NvmeError> {
        let next_tail = (self.tail + 1) % self.capacity;
        if next_tail == self.head {
            return Err(NvmeError::QueueFull(self.qid));
        }
        self.entries[self.tail as usize] = entry;
        self.tail = next_tail;
        Ok(self.tail)
    }

    pub fn pop_for_controller(&mut self) -> Option<NvmeSubmissionEntry> {
        if self.head == self.tail_doorbell {
            return None;
        }
        let entry = self.entries[self.head as usize];
        self.head = (self.head + 1) % self.capacity;
        Some(entry)
    }
}

#[derive(Debug, Clone)]
pub struct NvmeCompletionQueue {
    pub qid: u16,
    pub capacity: u16,
    pub head: u16,
    pub tail: u16,
    pub head_doorbell: u16,
    pub producer_phase: bool,
    pub consumer_phase: bool,
    pub wrap_count: u64,
    pub entries: Vec<NvmeCompletionEntry>,
}

impl NvmeCompletionQueue {
    pub fn new(qid: u16, capacity: u16) -> Self {
        let cap = capacity.max(2);
        Self {
            qid,
            capacity: cap,
            head: 0,
            tail: 0,
            head_doorbell: 0,
            producer_phase: true,
            consumer_phase: true,
            wrap_count: 0,
            entries: vec![NvmeCompletionEntry::default(); cap as usize],
        }
    }

    pub fn post(&mut self, sq_head: u16, sq_id: u16, command_id: u16, status_code: u8) {
        let cqe = NvmeCompletionEntry::new(
            sq_head,
            sq_id,
            command_id,
            status_code,
            self.producer_phase,
        );
        self.entries[self.tail as usize] = cqe;
        self.tail += 1;
        if self.tail == self.capacity {
            self.tail = 0;
            self.producer_phase = !self.producer_phase;
            self.wrap_count += 1;
        }
    }

    pub fn poll(&mut self) -> Option<NvmeCompletionEntry> {
        let cqe = self.entries[self.head as usize];
        if cqe.phase_tag() != self.consumer_phase {
            return None;
        }
        self.head += 1;
        if self.head == self.capacity {
            self.head = 0;
            self.consumer_phase = !self.consumer_phase;
        }
        Some(cqe)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NvmeIdentifyController {
    pub vid: u16,
    pub ssvid: u16,
    pub serial_number: String,
    pub model_number: String,
    pub firmware_rev: String,
    pub max_namespaces: u32,
    pub mdts: u8,
}

impl NvmeIdentifyController {
    /// Serializes the standard 4096-byte NVMe Identify Controller data structure.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut buf = vec![0u8; 4096];
        buf[0..2].copy_from_slice(&self.vid.to_le_bytes());
        buf[2..4].copy_from_slice(&self.ssvid.to_le_bytes());
        write_ascii_padded(&mut buf[4..24], &self.serial_number);
        write_ascii_padded(&mut buf[24..64], &self.model_number);
        write_ascii_padded(&mut buf[64..72], &self.firmware_rev);
        buf[77] = self.mdts;
        buf[516..520].copy_from_slice(&self.max_namespaces.to_le_bytes());
        buf
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NvmeIdentifyNamespace {
    pub nsid: u32,
    pub nsze: u64,
    pub ncap: u64,
    pub nuse: u64,
    pub lba_size: u32,
}

impl NvmeIdentifyNamespace {
    /// Serializes the standard 4096-byte NVMe Identify Namespace data structure.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut buf = vec![0u8; 4096];
        buf[0..8].copy_from_slice(&self.nsze.to_le_bytes());
        buf[8..16].copy_from_slice(&self.ncap.to_le_bytes());
        buf[16..24].copy_from_slice(&self.nuse.to_le_bytes());
        // LBAF0 at offset 128: LBADS is log2(lba_size) in byte 2.
        let lbads = self.lba_size.trailing_zeros() as u8;
        buf[130] = lbads;
        buf
    }
}

#[derive(Debug, Clone)]
pub struct NvmeNamespace {
    pub nsid: u32,
    pub block_count: u64,
    pub lba_size: u32,
    pub blocks: BTreeMap<u64, Vec<u8>>,
    pub dirty_blocks: BTreeSet<u64>,
    pub flush_count: u64,
    pub read_ops: u64,
    pub write_ops: u64,
}

impl NvmeNamespace {
    pub fn new(nsid: u32, block_count: u64, lba_size: u32) -> Self {
        Self {
            nsid,
            block_count,
            lba_size: lba_size.max(512),
            blocks: BTreeMap::new(),
            dirty_blocks: BTreeSet::new(),
            flush_count: 0,
            read_ops: 0,
            write_ops: 0,
        }
    }

    pub fn read_lbas(&mut self, start_lba: u64, count: u64) -> Result<Vec<u8>, u8> {
        if start_lba.saturating_add(count) > self.block_count {
            return Err(NVME_SC_LBA_OUT_OF_RANGE);
        }
        let lba_len = self.lba_size as usize;
        let mut out = Vec::with_capacity((count as usize).saturating_mul(lba_len));
        for offset in 0..count {
            let lba = start_lba + offset;
            if let Some(block) = self.blocks.get(&lba) {
                out.extend_from_slice(block);
            } else {
                out.resize(out.len() + lba_len, 0);
            }
        }
        self.read_ops += 1;
        Ok(out)
    }

    pub fn write_lbas(&mut self, start_lba: u64, count: u64, data: &[u8]) -> Result<(), u8> {
        if start_lba.saturating_add(count) > self.block_count {
            return Err(NVME_SC_LBA_OUT_OF_RANGE);
        }
        let lba_len = self.lba_size as usize;
        let expected_len = (count as usize).saturating_mul(lba_len);
        if data.len() < expected_len {
            return Err(NVME_SC_INVALID_FIELD);
        }
        for offset in 0..count {
            let lba = start_lba + offset;
            let start = (offset as usize) * lba_len;
            let end = start + lba_len;
            self.blocks.insert(lba, data[start..end].to_vec());
            self.dirty_blocks.insert(lba);
        }
        self.write_ops += 1;
        Ok(())
    }

    pub fn flush(&mut self) {
        self.dirty_blocks.clear();
        self.flush_count += 1;
    }
}

/// NVMe Controller (`stornvme.sys`).
#[derive(Debug, Clone)]
pub struct NvmeController {
    pub cc_enable: bool,
    pub csts_ready: bool,
    pub identity: NvmeIdentifyController,
    pub admin_sq: NvmeSubmissionQueue,
    pub admin_cq: NvmeCompletionQueue,
    pub io_sqs: BTreeMap<u16, NvmeSubmissionQueue>,
    pub io_cqs: BTreeMap<u16, NvmeCompletionQueue>,
    pub namespaces: BTreeMap<u32, NvmeNamespace>,
    dma_buffers: BTreeMap<u64, Vec<u8>>,
    next_cmd_id: u16,
    next_dma_addr: u64,
}

impl NvmeController {
    pub fn new(serial_number: &str, model_number: &str) -> Self {
        Self {
            cc_enable: false,
            csts_ready: false,
            identity: NvmeIdentifyController {
                vid: 0x1B36,
                ssvid: 0x1AF4,
                serial_number: serial_number.to_string(),
                model_number: model_number.to_string(),
                firmware_rev: "1.0.0".to_string(),
                max_namespaces: 16,
                mdts: 5,
            },
            admin_sq: NvmeSubmissionQueue::new(0, 0, 32),
            admin_cq: NvmeCompletionQueue::new(0, 32),
            io_sqs: BTreeMap::new(),
            io_cqs: BTreeMap::new(),
            namespaces: BTreeMap::new(),
            dma_buffers: BTreeMap::new(),
            next_cmd_id: 1,
            next_dma_addr: DEFAULT_DMA_BASE,
        }
    }

    pub fn enable(&mut self) {
        self.cc_enable = true;
        self.csts_ready = true;
    }

    pub fn disable(&mut self) {
        self.cc_enable = false;
        self.csts_ready = false;
    }

    pub fn attach_namespace(&mut self, nsid: u32, block_count: u64, lba_size: u32) {
        self.namespaces
            .insert(nsid, NvmeNamespace::new(nsid, block_count, lba_size));
    }

    /// Writes the Submission Queue Tail Doorbell register (`SQyTDBL`) and executes queued commands.
    pub fn ring_sq_doorbell(&mut self, qid: u16, new_tail: u16) -> Result<usize, NvmeError> {
        if !self.csts_ready {
            return Err(NvmeError::ControllerDisabled);
        }
        if qid == 0 {
            self.admin_sq.tail_doorbell = new_tail % self.admin_sq.capacity;
            let mut processed = 0usize;
            while let Some(sqe) = self.admin_sq.pop_for_controller() {
                let status = self.exec_admin_command(sqe);
                let sq_head = self.admin_sq.head;
                self.admin_cq.post(sq_head, 0, sqe.command_id, status);
                processed += 1;
            }
            return Ok(processed);
        }

        let (cq_id, sqes, final_head) = {
            let sq = self
                .io_sqs
                .get_mut(&qid)
                .ok_or(NvmeError::QueueNotFound(qid))?;
            sq.tail_doorbell = new_tail % sq.capacity;
            let mut popped = Vec::new();
            while let Some(sqe) = sq.pop_for_controller() {
                popped.push((sqe, sq.head));
            }
            (sq.cq_id, popped, sq.head)
        };
        let _ = final_head;

        let mut processed = 0usize;
        for (sqe, sq_head) in sqes {
            let status = self.exec_io_command(sqe);
            if let Some(cq) = self.io_cqs.get_mut(&cq_id) {
                cq.post(sq_head, qid, sqe.command_id, status);
            }
            processed += 1;
        }
        Ok(processed)
    }

    /// Writes the Completion Queue Head Doorbell register (`CQyHDBL`).
    pub fn ring_cq_doorbell(&mut self, qid: u16, new_head: u16) -> Result<(), NvmeError> {
        if qid == 0 {
            self.admin_cq.head_doorbell = new_head % self.admin_cq.capacity;
            return Ok(());
        }
        let cq = self
            .io_cqs
            .get_mut(&qid)
            .ok_or(NvmeError::QueueNotFound(qid))?;
        cq.head_doorbell = new_head % cq.capacity;
        Ok(())
    }

    /// Creates an I/O Completion Queue and I/O Submission Queue pair via Admin commands.
    pub fn create_io_queue_pair(&mut self, qid: u16, depth: u16) -> Result<(), NvmeError> {
        if qid == 0 {
            return Err(NvmeError::QueueNotFound(0));
        }
        let cap = depth.max(4);
        // 1. Create I/O CQ
        let cq_cmd = NvmeSubmissionEntry {
            opcode: ADMIN_OP_CREATE_IO_CQ,
            command_id: self.alloc_cmd_id(),
            cdw10: ((cap as u32 - 1) << 16) | (qid as u32),
            cdw11: 1, // PC=1 (Physically Contiguous)
            ..Default::default()
        };
        self.submit_admin_and_wait(cq_cmd)?;

        // 2. Create I/O SQ linked to the same CQ ID
        let sq_cmd = NvmeSubmissionEntry {
            opcode: ADMIN_OP_CREATE_IO_SQ,
            command_id: self.alloc_cmd_id(),
            cdw10: ((cap as u32 - 1) << 16) | (qid as u32),
            cdw11: ((qid as u32) << 16) | 1,
            ..Default::default()
        };
        self.submit_admin_and_wait(sq_cmd)?;
        Ok(())
    }

    pub fn identify_controller(&mut self) -> Result<(NvmeIdentifyController, Vec<u8>), NvmeError> {
        let dma_addr = self.alloc_dma_buffer(vec![0u8; 4096]);
        let cmd = NvmeSubmissionEntry {
            opcode: ADMIN_OP_IDENTIFY,
            command_id: self.alloc_cmd_id(),
            prp1: dma_addr,
            cdw10: IDENTIFY_CNS_CONTROLLER,
            ..Default::default()
        };
        self.submit_admin_and_wait(cmd)?;
        let raw = self.dma_buffers.remove(&dma_addr).unwrap_or_default();
        Ok((self.identity.clone(), raw))
    }

    pub fn identify_namespace(
        &mut self,
        nsid: u32,
    ) -> Result<(NvmeIdentifyNamespace, Vec<u8>), NvmeError> {
        let dma_addr = self.alloc_dma_buffer(vec![0u8; 4096]);
        let cmd = NvmeSubmissionEntry {
            opcode: ADMIN_OP_IDENTIFY,
            command_id: self.alloc_cmd_id(),
            nsid,
            prp1: dma_addr,
            cdw10: IDENTIFY_CNS_NAMESPACE,
            ..Default::default()
        };
        self.submit_admin_and_wait(cmd)?;
        let raw = self.dma_buffers.remove(&dma_addr).unwrap_or_default();
        let ns = self
            .namespaces
            .get(&nsid)
            .ok_or(NvmeError::NamespaceNotFound(nsid))?;
        let info = NvmeIdentifyNamespace {
            nsid,
            nsze: ns.block_count,
            ncap: ns.block_count,
            nuse: ns.blocks.len() as u64,
            lba_size: ns.lba_size,
        };
        Ok((info, raw))
    }

    pub fn write_blocks(
        &mut self,
        qid: u16,
        nsid: u32,
        start_lba: u64,
        data: &[u8],
    ) -> Result<(), NvmeError> {
        let lba_size = self
            .namespaces
            .get(&nsid)
            .ok_or(NvmeError::NamespaceNotFound(nsid))?
            .lba_size;
        if data.is_empty() || data.len() % (lba_size as usize) != 0 {
            return Err(NvmeError::InvalidBlockAlignment {
                len: data.len(),
                lba_size,
            });
        }
        let block_count = (data.len() / (lba_size as usize)) as u16;
        let dma_addr = self.alloc_dma_buffer(data.to_vec());
        let cmd = NvmeSubmissionEntry {
            opcode: NVM_OP_WRITE,
            command_id: self.alloc_cmd_id(),
            nsid,
            prp1: dma_addr,
            cdw10: (start_lba & 0xFFFF_FFFF) as u32,
            cdw11: (start_lba >> 32) as u32,
            cdw12: (block_count - 1) as u32, // 0-based NLB
            ..Default::default()
        };
        let res = self.submit_io_and_wait(qid, cmd);
        self.dma_buffers.remove(&dma_addr);
        res
    }

    pub fn read_blocks(
        &mut self,
        qid: u16,
        nsid: u32,
        start_lba: u64,
        block_count: u16,
    ) -> Result<Vec<u8>, NvmeError> {
        let ns = self
            .namespaces
            .get(&nsid)
            .ok_or(NvmeError::NamespaceNotFound(nsid))?;
        if block_count == 0 {
            return Ok(Vec::new());
        }
        let byte_len = (block_count as usize) * (ns.lba_size as usize);
        let dma_addr = self.alloc_dma_buffer(vec![0u8; byte_len]);
        let cmd = NvmeSubmissionEntry {
            opcode: NVM_OP_READ,
            command_id: self.alloc_cmd_id(),
            nsid,
            prp1: dma_addr,
            cdw10: (start_lba & 0xFFFF_FFFF) as u32,
            cdw11: (start_lba >> 32) as u32,
            cdw12: (block_count - 1) as u32,
            ..Default::default()
        };
        let res = self.submit_io_and_wait(qid, cmd);
        let buf = self.dma_buffers.remove(&dma_addr).unwrap_or_default();
        res?;
        Ok(buf)
    }

    pub fn flush(&mut self, qid: u16, nsid: u32) -> Result<(), NvmeError> {
        let cmd = NvmeSubmissionEntry {
            opcode: NVM_OP_FLUSH,
            command_id: self.alloc_cmd_id(),
            nsid,
            ..Default::default()
        };
        self.submit_io_and_wait(qid, cmd)
    }

    fn alloc_cmd_id(&mut self) -> u16 {
        let id = self.next_cmd_id;
        self.next_cmd_id = self.next_cmd_id.wrapping_add(1).max(1);
        id
    }

    fn alloc_dma_buffer(&mut self, data: Vec<u8>) -> u64 {
        let addr = self.next_dma_addr;
        self.next_dma_addr += 0x10000;
        self.dma_buffers.insert(addr, data);
        addr
    }

    fn submit_admin_and_wait(&mut self, cmd: NvmeSubmissionEntry) -> Result<(), NvmeError> {
        let new_tail = self.admin_sq.submit(cmd)?;
        self.ring_sq_doorbell(0, new_tail)?;
        let cqe = self
            .admin_cq
            .poll()
            .ok_or(NvmeError::NoCompletionReady(0))?;
        let new_head = self.admin_cq.head;
        self.ring_cq_doorbell(0, new_head)?;
        if cqe.is_success() {
            Ok(())
        } else {
            Err(NvmeError::CommandFailed {
                command_id: cqe.command_id,
                status_code: cqe.status_code(),
            })
        }
    }

    fn submit_io_and_wait(&mut self, qid: u16, cmd: NvmeSubmissionEntry) -> Result<(), NvmeError> {
        let (new_tail, cq_id) = {
            let sq = self
                .io_sqs
                .get_mut(&qid)
                .ok_or(NvmeError::QueueNotFound(qid))?;
            (sq.submit(cmd)?, sq.cq_id)
        };
        self.ring_sq_doorbell(qid, new_tail)?;
        let (cqe, new_head) = {
            let cq = self
                .io_cqs
                .get_mut(&cq_id)
                .ok_or(NvmeError::QueueNotFound(cq_id))?;
            let cqe = cq.poll().ok_or(NvmeError::NoCompletionReady(cq_id))?;
            (cqe, cq.head)
        };
        self.ring_cq_doorbell(cq_id, new_head)?;
        if cqe.is_success() {
            Ok(())
        } else {
            Err(NvmeError::CommandFailed {
                command_id: cqe.command_id,
                status_code: cqe.status_code(),
            })
        }
    }

    fn exec_admin_command(&mut self, sqe: NvmeSubmissionEntry) -> u8 {
        match sqe.opcode {
            ADMIN_OP_CREATE_IO_CQ => {
                let qid = (sqe.cdw10 & 0xFFFF) as u16;
                let cap = (((sqe.cdw10 >> 16) & 0xFFFF) as u16).saturating_add(1);
                if qid == 0 {
                    return NVME_SC_INVALID_FIELD;
                }
                self.io_cqs.insert(qid, NvmeCompletionQueue::new(qid, cap));
                NVME_SC_SUCCESS
            }
            ADMIN_OP_CREATE_IO_SQ => {
                let qid = (sqe.cdw10 & 0xFFFF) as u16;
                let cap = (((sqe.cdw10 >> 16) & 0xFFFF) as u16).saturating_add(1);
                let cq_id = ((sqe.cdw11 >> 16) & 0xFFFF) as u16;
                if qid == 0 || !self.io_cqs.contains_key(&cq_id) {
                    return NVME_SC_INVALID_FIELD;
                }
                self.io_sqs
                    .insert(qid, NvmeSubmissionQueue::new(qid, cq_id, cap));
                NVME_SC_SUCCESS
            }
            ADMIN_OP_DELETE_IO_SQ => {
                let qid = (sqe.cdw10 & 0xFFFF) as u16;
                if self.io_sqs.remove(&qid).is_some() {
                    NVME_SC_SUCCESS
                } else {
                    NVME_SC_INVALID_FIELD
                }
            }
            ADMIN_OP_DELETE_IO_CQ => {
                let qid = (sqe.cdw10 & 0xFFFF) as u16;
                if self.io_cqs.remove(&qid).is_some() {
                    NVME_SC_SUCCESS
                } else {
                    NVME_SC_INVALID_FIELD
                }
            }
            ADMIN_OP_IDENTIFY => match sqe.cdw10 & 0xFF {
                IDENTIFY_CNS_CONTROLLER => {
                    let bytes = self.identity.to_bytes();
                    self.dma_buffers.insert(sqe.prp1, bytes);
                    NVME_SC_SUCCESS
                }
                IDENTIFY_CNS_NAMESPACE => {
                    let Some(ns) = self.namespaces.get(&sqe.nsid) else {
                        return NVME_SC_INVALID_NS;
                    };
                    let info = NvmeIdentifyNamespace {
                        nsid: ns.nsid,
                        nsze: ns.block_count,
                        ncap: ns.block_count,
                        nuse: ns.blocks.len() as u64,
                        lba_size: ns.lba_size,
                    };
                    self.dma_buffers.insert(sqe.prp1, info.to_bytes());
                    NVME_SC_SUCCESS
                }
                _ => NVME_SC_INVALID_FIELD,
            },
            _ => NVME_SC_INVALID_OPCODE,
        }
    }

    fn exec_io_command(&mut self, sqe: NvmeSubmissionEntry) -> u8 {
        match sqe.opcode {
            NVM_OP_READ => {
                let start_lba = (sqe.cdw10 as u64) | ((sqe.cdw11 as u64) << 32);
                let count = ((sqe.cdw12 & 0xFFFF) as u64) + 1;
                let Some(ns) = self.namespaces.get_mut(&sqe.nsid) else {
                    return NVME_SC_INVALID_NS;
                };
                match ns.read_lbas(start_lba, count) {
                    Ok(bytes) => {
                        self.dma_buffers.insert(sqe.prp1, bytes);
                        NVME_SC_SUCCESS
                    }
                    Err(sc) => sc,
                }
            }
            NVM_OP_WRITE => {
                let start_lba = (sqe.cdw10 as u64) | ((sqe.cdw11 as u64) << 32);
                let count = ((sqe.cdw12 & 0xFFFF) as u64) + 1;
                let Some(data) = self.dma_buffers.get(&sqe.prp1).cloned() else {
                    return NVME_SC_INVALID_FIELD;
                };
                let Some(ns) = self.namespaces.get_mut(&sqe.nsid) else {
                    return NVME_SC_INVALID_NS;
                };
                match ns.write_lbas(start_lba, count, &data) {
                    Ok(()) => NVME_SC_SUCCESS,
                    Err(sc) => sc,
                }
            }
            NVM_OP_FLUSH => {
                let Some(ns) = self.namespaces.get_mut(&sqe.nsid) else {
                    return NVME_SC_INVALID_NS;
                };
                ns.flush();
                NVME_SC_SUCCESS
            }
            _ => NVME_SC_INVALID_OPCODE,
        }
    }
}

fn write_ascii_padded(dst: &mut [u8], text: &str) {
    dst.fill(b' ');
    let bytes = text.as_bytes();
    let len = bytes.len().min(dst.len());
    dst[..len].copy_from_slice(&bytes[..len]);
}
