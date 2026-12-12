//! Win32 Named Pipes (`\\.\pipe\*`), Anonymous Pipes, Mailslots
//! (`\\.\mailslot\*`), and Overlapped I/O tracking.

use std::collections::{BTreeMap, VecDeque};

use super::{Handle, WinError};

// CreateNamedPipe dwOpenMode flags.
pub const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
pub const PIPE_ACCESS_OUTBOUND: u32 = 0x0000_0002;
pub const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
pub const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
pub const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
pub const FILE_FLAG_WRITE_THROUGH: u32 = 0x8000_0000;

// Pipe mode / state flags.
pub const PIPE_WAIT: u32 = 0x0000_0000;
pub const PIPE_NOWAIT: u32 = 0x0000_0001;
pub const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
pub const PIPE_READMODE_MESSAGE: u32 = 0x0000_0002;
pub const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
pub const PIPE_TYPE_MESSAGE: u32 = 0x0000_0004;
pub const PIPE_CLIENT_END: u32 = 0x0000_0000;
pub const PIPE_SERVER_END: u32 = 0x0000_0001;
pub const PIPE_UNLIMITED_INSTANCES: u32 = 255;

pub const MAILSLOT_NO_MESSAGE: u32 = 0xFFFF_FFFF;
pub const MAILSLOT_WAIT_FOREVER: u32 = 0xFFFF_FFFF;

/// Parsed result of `PeekNamedPipe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeekPipeResult {
    pub data: Vec<u8>,
    pub total_bytes_avail: usize,
    pub bytes_left_this_message: usize,
}

/// Information returned by `GetNamedPipeInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamedPipeInfo {
    pub flags: u32,
    pub out_buffer_size: usize,
    pub in_buffer_size: usize,
    pub max_instances: u32,
}

/// Information returned by `GetMailslotInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailslotInfo {
    pub max_message_size: usize,
    pub next_size: u32,
    pub message_count: usize,
    pub read_timeout_ms: u32,
}

/// Overlapped I/O operation state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverlappedStatus {
    Pending {
        handle: Handle,
    },
    Completed {
        handle: Handle,
        bytes_transferred: usize,
        status: WinError,
    },
    Cancelled {
        handle: Handle,
    },
}

/// Internal FIFO channel supporting both byte-stream and message-framed modes.
#[derive(Debug, Clone, Default)]
struct PipeChannel {
    message_mode: bool,
    byte_buf: VecDeque<u8>,
    messages: VecDeque<Vec<u8>>,
}

impl PipeChannel {
    fn new(message_mode: bool) -> Self {
        Self {
            message_mode,
            byte_buf: VecDeque::new(),
            messages: VecDeque::new(),
        }
    }

    fn write(&mut self, data: &[u8]) {
        if self.message_mode {
            self.messages.push_back(data.to_vec());
        } else {
            self.byte_buf.extend(data.iter().copied());
        }
    }

    fn total_bytes(&self) -> usize {
        if self.message_mode {
            self.messages.iter().map(|m| m.len()).sum()
        } else {
            self.byte_buf.len()
        }
    }

    fn is_empty(&self) -> bool {
        if self.message_mode {
            self.messages.is_empty()
        } else {
            self.byte_buf.is_empty()
        }
    }

    fn clear(&mut self) {
        self.byte_buf.clear();
        self.messages.clear();
    }

    fn peek(&self, max_bytes: usize, read_message_mode: bool) -> PeekPipeResult {
        if self.message_mode {
            let total = self.total_bytes();
            let Some(front) = self.messages.front() else {
                return PeekPipeResult {
                    data: Vec::new(),
                    total_bytes_avail: 0,
                    bytes_left_this_message: 0,
                };
            };
            if read_message_mode {
                let take = front.len().min(max_bytes);
                return PeekPipeResult {
                    data: front[..take].to_vec(),
                    total_bytes_avail: total,
                    bytes_left_this_message: front.len(),
                };
            }
            let mut out = Vec::with_capacity(total.min(max_bytes));
            for msg in &self.messages {
                if out.len() >= max_bytes {
                    break;
                }
                let need = max_bytes - out.len();
                out.extend_from_slice(&msg[..msg.len().min(need)]);
            }
            PeekPipeResult {
                data: out,
                total_bytes_avail: total,
                bytes_left_this_message: front.len(),
            }
        } else {
            let total = self.byte_buf.len();
            let take = total.min(max_bytes);
            let data: Vec<u8> = self.byte_buf.iter().take(take).copied().collect();
            PeekPipeResult {
                data,
                total_bytes_avail: total,
                bytes_left_this_message: total,
            }
        }
    }

    /// Returns `(bytes, more_data)` where `more_data` is true if a message was truncated.
    fn read(&mut self, max_bytes: usize, read_message_mode: bool) -> (Vec<u8>, bool) {
        if self.message_mode {
            if read_message_mode {
                let Some(mut msg) = self.messages.pop_front() else {
                    return (Vec::new(), false);
                };
                if msg.len() > max_bytes {
                    let tail = msg.split_off(max_bytes);
                    self.messages.push_front(tail);
                    return (msg, true);
                }
                return (msg, false);
            }
            let mut out = Vec::new();
            while out.len() < max_bytes {
                let Some(mut msg) = self.messages.pop_front() else {
                    break;
                };
                let need = max_bytes - out.len();
                if msg.len() > need {
                    let tail = msg.split_off(need);
                    out.extend_from_slice(&msg);
                    self.messages.push_front(tail);
                } else {
                    out.extend_from_slice(&msg);
                }
            }
            (out, false)
        } else {
            let take = self.byte_buf.len().min(max_bytes);
            let mut out = Vec::with_capacity(take);
            for _ in 0..take {
                if let Some(b) = self.byte_buf.pop_front() {
                    out.push(b);
                }
            }
            (out, false)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PipeInstanceState {
    Listening,
    Connected,
    Disconnected,
}

#[derive(Debug, Clone)]
struct NamedPipeInstance {
    id: u64,
    name: String,
    open_mode: u32,
    type_mode: u32,
    max_instances: u32,
    out_buffer_size: usize,
    in_buffer_size: usize,
    default_timeout_ms: u32,
    state: PipeInstanceState,
    server_handle: Option<Handle>,
    client_handle: Option<Handle>,
    server_read_mode: u32,
    server_wait_mode: u32,
    client_read_mode: u32,
    client_wait_mode: u32,
    server_to_client: PipeChannel,
    client_to_server: PipeChannel,
    pending_connect_overlapped: Option<u64>,
}

#[derive(Debug, Clone)]
struct AnonPipe {
    id: u64,
    buffer_size: usize,
    channel: PipeChannel,
    reader_open: bool,
    writer_open: bool,
}

#[derive(Debug, Clone)]
struct MailslotServer {
    id: u64,
    name: String,
    max_message_size: usize,
    read_timeout_ms: u32,
    messages: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone)]
enum PipeHandleKind {
    NamedServer(u64),
    NamedClient(u64),
    AnonRead(u64),
    AnonWrite(u64),
    MailslotServer(u64),
    MailslotClient { name: String },
}

/// Normalize `\\.\pipe\<name>` or `\\<server>\pipe\<name>` into lowercase `<name>`.
pub fn parse_pipe_name(path: &str) -> Option<String> {
    let norm = path.replace('/', "\\");
    let stripped = norm.strip_prefix("\\\\")?;
    let mut parts = stripped.splitn(3, '\\');
    let _server = parts.next()?;
    let kind = parts.next()?;
    let rest = parts.next()?;
    if kind.eq_ignore_ascii_case("pipe") && !rest.is_empty() {
        Some(rest.to_ascii_lowercase())
    } else {
        None
    }
}

/// Normalize `\\.\mailslot\<name>` or `\\<server>\mailslot\<name>` into lowercase `<name>`.
pub fn parse_mailslot_name(path: &str) -> Option<String> {
    let norm = path.replace('/', "\\");
    let stripped = norm.strip_prefix("\\\\")?;
    let mut parts = stripped.splitn(3, '\\');
    let _server = parts.next()?;
    let kind = parts.next()?;
    let rest = parts.next()?;
    if kind.eq_ignore_ascii_case("mailslot") && !rest.is_empty() {
        Some(rest.to_ascii_lowercase())
    } else {
        None
    }
}

/// Manager for Win32 named pipes, anonymous pipes, mailslots, and overlapped I/O.
pub struct PipeManager {
    next_handle: u64,
    next_id: u64,
    handles: BTreeMap<Handle, PipeHandleKind>,
    named_instances: BTreeMap<u64, NamedPipeInstance>,
    anon_pipes: BTreeMap<u64, AnonPipe>,
    mailslots: BTreeMap<u64, MailslotServer>,
    overlapped: BTreeMap<u64, OverlappedStatus>,
}

impl Default for PipeManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PipeManager {
    pub fn new() -> Self {
        Self {
            next_handle: 0x0008_0010,
            next_id: 1,
            handles: BTreeMap::new(),
            named_instances: BTreeMap::new(),
            anon_pipes: BTreeMap::new(),
            mailslots: BTreeMap::new(),
            overlapped: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> Handle {
        let h = Handle(self.next_handle);
        self.next_handle += 4;
        h
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    // --- Anonymous pipes ---

    /// `CreatePipe`: create an anonymous byte-stream pipe returning `(read_handle, write_handle)`.
    pub fn create_pipe(&mut self, buffer_size: usize) -> Result<(Handle, Handle), WinError> {
        let id = self.alloc_id();
        let read_h = self.alloc_handle();
        let write_h = self.alloc_handle();
        self.anon_pipes.insert(
            id,
            AnonPipe {
                id,
                buffer_size: if buffer_size == 0 { 4096 } else { buffer_size },
                channel: PipeChannel::new(false),
                reader_open: true,
                writer_open: true,
            },
        );
        self.handles.insert(read_h, PipeHandleKind::AnonRead(id));
        self.handles.insert(write_h, PipeHandleKind::AnonWrite(id));
        Ok((read_h, write_h))
    }

    // --- Named pipes ---

    /// `CreateNamedPipe`: create a server instance of `\\.\pipe\<name>`.
    #[allow(clippy::too_many_arguments)]
    pub fn create_named_pipe(
        &mut self,
        path: &str,
        open_mode: u32,
        pipe_mode: u32,
        max_instances: u32,
        out_buffer_size: usize,
        in_buffer_size: usize,
        default_timeout_ms: u32,
    ) -> Result<Handle, WinError> {
        let name = parse_pipe_name(path).ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        if max_instances == 0 || max_instances > PIPE_UNLIMITED_INSTANCES {
            return Err(WinError::ERROR_INVALID_PARAMETER);
        }

        let existing: Vec<&NamedPipeInstance> = self
            .named_instances
            .values()
            .filter(|i| i.name == name)
            .collect();
        if !existing.is_empty() {
            if (open_mode & FILE_FLAG_FIRST_PIPE_INSTANCE) != 0 {
                return Err(WinError::ERROR_ACCESS_DENIED);
            }
            let cap = existing[0].max_instances;
            if cap != PIPE_UNLIMITED_INSTANCES && (existing.len() as u32) >= cap {
                return Err(WinError::ERROR_PIPE_BUSY);
            }
        }

        let message_type = (pipe_mode & PIPE_TYPE_MESSAGE) != 0;
        let read_mode = if (pipe_mode & PIPE_READMODE_MESSAGE) != 0 {
            PIPE_READMODE_MESSAGE
        } else {
            PIPE_READMODE_BYTE
        };
        let wait_mode = if (pipe_mode & PIPE_NOWAIT) != 0 {
            PIPE_NOWAIT
        } else {
            PIPE_WAIT
        };

        let id = self.alloc_id();
        let server_h = self.alloc_handle();
        let inst = NamedPipeInstance {
            id,
            name,
            open_mode,
            type_mode: if message_type {
                PIPE_TYPE_MESSAGE
            } else {
                PIPE_TYPE_BYTE
            },
            max_instances,
            out_buffer_size: if out_buffer_size == 0 { 4096 } else { out_buffer_size },
            in_buffer_size: if in_buffer_size == 0 { 4096 } else { in_buffer_size },
            default_timeout_ms,
            state: PipeInstanceState::Listening,
            server_handle: Some(server_h),
            client_handle: None,
            server_read_mode: read_mode,
            server_wait_mode: wait_mode,
            client_read_mode: PIPE_READMODE_BYTE,
            client_wait_mode: PIPE_WAIT,
            server_to_client: PipeChannel::new(message_type),
            client_to_server: PipeChannel::new(message_type),
            pending_connect_overlapped: None,
        };
        self.named_instances.insert(id, inst);
        self.handles
            .insert(server_h, PipeHandleKind::NamedServer(id));
        Ok(server_h)
    }

    /// `ConnectNamedPipe`: transition server instance to listen or acknowledge a client.
    pub fn connect_named_pipe(
        &mut self,
        server_handle: Handle,
        overlapped_id: Option<u64>,
    ) -> Result<(), WinError> {
        let PipeHandleKind::NamedServer(id) = self
            .handles
            .get(&server_handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone()
        else {
            return Err(WinError::ERROR_INVALID_HANDLE);
        };
        let inst = self
            .named_instances
            .get_mut(&id)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        match inst.state {
            PipeInstanceState::Connected => Err(WinError::ERROR_PIPE_CONNECTED),
            PipeInstanceState::Disconnected => {
                inst.state = PipeInstanceState::Listening;
                if let Some(ov_id) = overlapped_id {
                    inst.pending_connect_overlapped = Some(ov_id);
                    self.overlapped.insert(
                        ov_id,
                        OverlappedStatus::Pending {
                            handle: server_handle,
                        },
                    );
                    Err(WinError::ERROR_IO_PENDING)
                } else {
                    Err(WinError::ERROR_PIPE_LISTENING)
                }
            }
            PipeInstanceState::Listening => {
                if let Some(ov_id) = overlapped_id {
                    inst.pending_connect_overlapped = Some(ov_id);
                    self.overlapped.insert(
                        ov_id,
                        OverlappedStatus::Pending {
                            handle: server_handle,
                        },
                    );
                    Err(WinError::ERROR_IO_PENDING)
                } else {
                    Err(WinError::ERROR_PIPE_LISTENING)
                }
            }
        }
    }

    /// `DisconnectNamedPipe`: disconnect the client end and clear pending buffers.
    pub fn disconnect_named_pipe(&mut self, server_handle: Handle) -> Result<(), WinError> {
        let PipeHandleKind::NamedServer(id) = self
            .handles
            .get(&server_handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone()
        else {
            return Err(WinError::ERROR_INVALID_HANDLE);
        };
        let inst = self
            .named_instances
            .get_mut(&id)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        inst.state = PipeInstanceState::Disconnected;
        inst.client_handle = None;
        inst.server_to_client.clear();
        inst.client_to_server.clear();
        Ok(())
    }

    /// Connect a client handle (analogous to `CreateFile("\\\\.\\pipe\\name")`).
    pub fn open_named_pipe_client(&mut self, path: &str) -> Result<Handle, WinError> {
        let name = parse_pipe_name(path).ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        let mut found_any = false;
        let mut target_id = None;
        for (&id, inst) in &self.named_instances {
            if inst.name == name {
                found_any = true;
                if inst.state == PipeInstanceState::Listening && inst.client_handle.is_none() {
                    target_id = Some(id);
                    break;
                }
            }
        }
        if !found_any {
            return Err(WinError::ERROR_FILE_NOT_FOUND);
        }
        let id = target_id.ok_or(WinError::ERROR_PIPE_BUSY)?;
        let client_h = self.alloc_handle();
        let pending_ov = {
            let inst = self.named_instances.get_mut(&id).unwrap();
            inst.state = PipeInstanceState::Connected;
            inst.client_handle = Some(client_h);
            inst.pending_connect_overlapped.take()
        };
        if let Some(ov_id) = pending_ov {
            if let Some(inst) = self.named_instances.get(&id) {
                if let Some(sh) = inst.server_handle {
                    self.overlapped.insert(
                        ov_id,
                        OverlappedStatus::Completed {
                            handle: sh,
                            bytes_transferred: 0,
                            status: WinError::ERROR_SUCCESS,
                        },
                    );
                }
            }
        }
        self.handles
            .insert(client_h, PipeHandleKind::NamedClient(id));
        Ok(client_h)
    }

    /// `WaitNamedPipe`: check whether a listening server instance is available.
    pub fn wait_named_pipe(&self, path: &str, _timeout_ms: u32) -> Result<(), WinError> {
        let name = parse_pipe_name(path).ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        let mut found_any = false;
        for inst in self.named_instances.values() {
            if inst.name == name {
                found_any = true;
                if inst.state == PipeInstanceState::Listening {
                    return Ok(());
                }
            }
        }
        if found_any {
            Err(WinError::ERROR_SEM_TIMEOUT)
        } else {
            Err(WinError::ERROR_FILE_NOT_FOUND)
        }
    }

    /// `SetNamedPipeHandleState`: update read mode and/or wait mode on a handle.
    pub fn set_named_pipe_handle_state(
        &mut self,
        handle: Handle,
        read_mode: Option<u32>,
        wait_mode: Option<u32>,
    ) -> Result<(), WinError> {
        let kind = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone();
        match kind {
            PipeHandleKind::NamedServer(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if let Some(rm) = read_mode {
                    if rm == PIPE_READMODE_MESSAGE && inst.type_mode != PIPE_TYPE_MESSAGE {
                        return Err(WinError::ERROR_INVALID_PARAMETER);
                    }
                    inst.server_read_mode = rm;
                }
                if let Some(wm) = wait_mode {
                    inst.server_wait_mode = wm;
                }
                Ok(())
            }
            PipeHandleKind::NamedClient(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if let Some(rm) = read_mode {
                    if rm == PIPE_READMODE_MESSAGE && inst.type_mode != PIPE_TYPE_MESSAGE {
                        return Err(WinError::ERROR_INVALID_PARAMETER);
                    }
                    inst.client_read_mode = rm;
                }
                if let Some(wm) = wait_mode {
                    inst.client_wait_mode = wm;
                }
                Ok(())
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    /// `GetNamedPipeInfo`: query endpoint flags, buffer sizes, and max instances.
    pub fn get_named_pipe_info(&self, handle: Handle) -> Result<NamedPipeInfo, WinError> {
        let kind = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        let (id, end_flag) = match *kind {
            PipeHandleKind::NamedServer(id) => (id, PIPE_SERVER_END),
            PipeHandleKind::NamedClient(id) => (id, PIPE_CLIENT_END),
            _ => return Err(WinError::ERROR_INVALID_HANDLE),
        };
        let inst = self
            .named_instances
            .get(&id)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        Ok(NamedPipeInfo {
            flags: end_flag | inst.type_mode,
            out_buffer_size: inst.out_buffer_size,
            in_buffer_size: inst.in_buffer_size,
            max_instances: inst.max_instances,
        })
    }

    /// `PeekNamedPipe`: preview unread bytes without removing them from the channel.
    pub fn peek_named_pipe(
        &self,
        handle: Handle,
        max_bytes: usize,
    ) -> Result<PeekPipeResult, WinError> {
        let kind = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        match *kind {
            PipeHandleKind::NamedServer(id) => {
                let inst = self
                    .named_instances
                    .get(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                Ok(inst
                    .client_to_server
                    .peek(max_bytes, inst.server_read_mode == PIPE_READMODE_MESSAGE))
            }
            PipeHandleKind::NamedClient(id) => {
                let inst = self
                    .named_instances
                    .get(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                Ok(inst
                    .server_to_client
                    .peek(max_bytes, inst.client_read_mode == PIPE_READMODE_MESSAGE))
            }
            PipeHandleKind::AnonRead(id) => {
                let pipe = self
                    .anon_pipes
                    .get(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                Ok(pipe.channel.peek(max_bytes, false))
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    /// Write bytes to a named or anonymous pipe.
    pub fn write_pipe(&mut self, handle: Handle, data: &[u8]) -> Result<usize, WinError> {
        let kind = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone();
        match kind {
            PipeHandleKind::NamedServer(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if (inst.open_mode & PIPE_ACCESS_OUTBOUND) == 0 {
                    return Err(WinError::ERROR_ACCESS_DENIED);
                }
                if inst.state != PipeInstanceState::Connected {
                    return Err(WinError::ERROR_PIPE_NOT_CONNECTED);
                }
                if inst.client_handle.is_none() {
                    return Err(WinError::ERROR_BROKEN_PIPE);
                }
                inst.server_to_client.write(data);
                Ok(data.len())
            }
            PipeHandleKind::NamedClient(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if (inst.open_mode & PIPE_ACCESS_INBOUND) == 0 {
                    return Err(WinError::ERROR_ACCESS_DENIED);
                }
                if inst.state != PipeInstanceState::Connected || inst.server_handle.is_none() {
                    return Err(WinError::ERROR_BROKEN_PIPE);
                }
                inst.client_to_server.write(data);
                Ok(data.len())
            }
            PipeHandleKind::AnonWrite(id) => {
                let pipe = self
                    .anon_pipes
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if !pipe.reader_open {
                    return Err(WinError::ERROR_BROKEN_PIPE);
                }
                pipe.channel.write(data);
                Ok(data.len())
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    /// Read bytes from a named or anonymous pipe.
    /// Returns `Ok((data, more_data))` where `more_data == true` indicates `ERROR_MORE_DATA`.
    pub fn read_pipe(
        &mut self,
        handle: Handle,
        max_bytes: usize,
    ) -> Result<(Vec<u8>, bool), WinError> {
        let kind = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone();
        match kind {
            PipeHandleKind::NamedServer(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if (inst.open_mode & PIPE_ACCESS_INBOUND) == 0 {
                    return Err(WinError::ERROR_ACCESS_DENIED);
                }
                if inst.client_to_server.is_empty() {
                    if inst.client_handle.is_none() || inst.state == PipeInstanceState::Disconnected
                    {
                        return Err(WinError::ERROR_BROKEN_PIPE);
                    }
                    return Err(WinError::ERROR_NO_DATA);
                }
                let msg_mode = inst.server_read_mode == PIPE_READMODE_MESSAGE;
                Ok(inst.client_to_server.read(max_bytes, msg_mode))
            }
            PipeHandleKind::NamedClient(id) => {
                let inst = self
                    .named_instances
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if (inst.open_mode & PIPE_ACCESS_OUTBOUND) == 0 {
                    return Err(WinError::ERROR_ACCESS_DENIED);
                }
                if inst.server_to_client.is_empty() {
                    if inst.server_handle.is_none() || inst.state == PipeInstanceState::Disconnected
                    {
                        return Err(WinError::ERROR_BROKEN_PIPE);
                    }
                    return Err(WinError::ERROR_NO_DATA);
                }
                let msg_mode = inst.client_read_mode == PIPE_READMODE_MESSAGE;
                Ok(inst.server_to_client.read(max_bytes, msg_mode))
            }
            PipeHandleKind::AnonRead(id) => {
                let pipe = self
                    .anon_pipes
                    .get_mut(&id)
                    .ok_or(WinError::ERROR_INVALID_HANDLE)?;
                if pipe.channel.is_empty() {
                    if !pipe.writer_open {
                        return Err(WinError::ERROR_BROKEN_PIPE);
                    }
                    return Err(WinError::ERROR_NO_DATA);
                }
                Ok(pipe.channel.read(max_bytes, false))
            }
            _ => Err(WinError::ERROR_INVALID_HANDLE),
        }
    }

    /// `TransactNamedPipe`: write a message and read the reply in one call.
    pub fn transact_named_pipe(
        &mut self,
        handle: Handle,
        write_data: &[u8],
        max_read: usize,
    ) -> Result<(Vec<u8>, bool), WinError> {
        self.write_pipe(handle, write_data)?;
        self.read_pipe(handle, max_read)
    }

    // --- Mailslots ---

    /// `CreateMailslot`: create a server mailslot at `\\.\mailslot\<name>`.
    pub fn create_mailslot(
        &mut self,
        path: &str,
        max_message_size: usize,
        read_timeout_ms: u32,
    ) -> Result<Handle, WinError> {
        let name = parse_mailslot_name(path).ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        let id = self.alloc_id();
        let h = self.alloc_handle();
        self.mailslots.insert(
            id,
            MailslotServer {
                id,
                name,
                max_message_size,
                read_timeout_ms,
                messages: VecDeque::new(),
            },
        );
        self.handles.insert(h, PipeHandleKind::MailslotServer(id));
        Ok(h)
    }

    /// Open a client handle to write to `\\.\mailslot\<name>`.
    pub fn open_mailslot_client(&mut self, path: &str) -> Result<Handle, WinError> {
        let name = parse_mailslot_name(path).ok_or(WinError::ERROR_INVALID_PARAMETER)?;
        let exists = self.mailslots.values().any(|m| m.name == name);
        if !exists {
            return Err(WinError::ERROR_FILE_NOT_FOUND);
        }
        let h = self.alloc_handle();
        self.handles
            .insert(h, PipeHandleKind::MailslotClient { name });
        Ok(h)
    }

    /// `GetMailslotInfo`: query queue depth and next message size.
    pub fn get_mailslot_info(&self, handle: Handle) -> Result<MailslotInfo, WinError> {
        let PipeHandleKind::MailslotServer(id) = self
            .handles
            .get(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
        else {
            return Err(WinError::ERROR_INVALID_HANDLE);
        };
        let ms = self
            .mailslots
            .get(id)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        let next_size = ms
            .messages
            .front()
            .map_or(MAILSLOT_NO_MESSAGE, |m| m.len() as u32);
        Ok(MailslotInfo {
            max_message_size: ms.max_message_size,
            next_size,
            message_count: ms.messages.len(),
            read_timeout_ms: ms.read_timeout_ms,
        })
    }

    /// Write a datagram to all open mailslot servers matching the client's mailslot name.
    pub fn write_mailslot(&mut self, client_handle: Handle, data: &[u8]) -> Result<usize, WinError> {
        let PipeHandleKind::MailslotClient { name } = self
            .handles
            .get(&client_handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
            .clone()
        else {
            return Err(WinError::ERROR_INVALID_HANDLE);
        };
        let mut delivered = 0usize;
        for ms in self.mailslots.values_mut() {
            if ms.name == name {
                if ms.max_message_size > 0 && data.len() > ms.max_message_size {
                    return Err(WinError::ERROR_INVALID_PARAMETER);
                }
                ms.messages.push_back(data.to_vec());
                delivered += 1;
            }
        }
        if delivered == 0 {
            return Err(WinError::ERROR_FILE_NOT_FOUND);
        }
        Ok(data.len())
    }

    /// Read the next datagram from a mailslot server.
    pub fn read_mailslot(&mut self, server_handle: Handle) -> Result<Vec<u8>, WinError> {
        let PipeHandleKind::MailslotServer(id) = self
            .handles
            .get(&server_handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?
        else {
            return Err(WinError::ERROR_INVALID_HANDLE);
        };
        let ms = self
            .mailslots
            .get_mut(id)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        ms.messages.pop_front().ok_or(WinError::ERROR_SEM_TIMEOUT)
    }

    // --- Overlapped I/O Tracking ---

    pub fn submit_overlapped(&mut self, id: u64, handle: Handle) {
        self.overlapped
            .insert(id, OverlappedStatus::Pending { handle });
    }

    pub fn complete_overlapped(&mut self, id: u64, bytes_transferred: usize, status: WinError) {
        if let Some(entry) = self.overlapped.get_mut(&id) {
            let handle = match *entry {
                OverlappedStatus::Pending { handle }
                | OverlappedStatus::Completed { handle, .. }
                | OverlappedStatus::Cancelled { handle } => handle,
            };
            *entry = OverlappedStatus::Completed {
                handle,
                bytes_transferred,
                status,
            };
        }
    }

    pub fn get_overlapped_result(&self, id: u64) -> Option<&OverlappedStatus> {
        self.overlapped.get(&id)
    }

    pub fn cancel_io(&mut self, handle: Handle) -> usize {
        let mut cancelled = 0usize;
        for status in self.overlapped.values_mut() {
            if let OverlappedStatus::Pending { handle: h } = *status {
                if h == handle {
                    *status = OverlappedStatus::Cancelled { handle: h };
                    cancelled += 1;
                }
            }
        }
        cancelled
    }

    /// Close any pipe or mailslot handle.
    pub fn close_handle(&mut self, handle: Handle) -> Result<(), WinError> {
        let kind = self
            .handles
            .remove(&handle)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        match kind {
            PipeHandleKind::NamedServer(id) => {
                if let Some(inst) = self.named_instances.get_mut(&id) {
                    inst.server_handle = None;
                    if inst.client_handle.is_none() {
                        self.named_instances.remove(&id);
                    }
                }
            }
            PipeHandleKind::NamedClient(id) => {
                if let Some(inst) = self.named_instances.get_mut(&id) {
                    inst.client_handle = None;
                    if inst.server_handle.is_none() {
                        self.named_instances.remove(&id);
                    }
                }
            }
            PipeHandleKind::AnonRead(id) => {
                if let Some(p) = self.anon_pipes.get_mut(&id) {
                    p.reader_open = false;
                    if !p.writer_open {
                        self.anon_pipes.remove(&id);
                    }
                }
            }
            PipeHandleKind::AnonWrite(id) => {
                if let Some(p) = self.anon_pipes.get_mut(&id) {
                    p.writer_open = false;
                    if !p.reader_open {
                        self.anon_pipes.remove(&id);
                    }
                }
            }
            PipeHandleKind::MailslotServer(id) => {
                self.mailslots.remove(&id);
            }
            PipeHandleKind::MailslotClient { .. } => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anonymous_pipe_read_write_and_broken_pipe() {
        let mut pm = PipeManager::new();
        let (r, w) = pm.create_pipe(4096).unwrap();
        assert_eq!(pm.write_pipe(w, b"hello anon").unwrap(), 10);
        let peek = pm.peek_named_pipe(r, 5).unwrap();
        assert_eq!(peek.data, b"hello");
        assert_eq!(peek.total_bytes_avail, 10);

        let (data, more) = pm.read_pipe(r, 16).unwrap();
        assert_eq!(data, b"hello anon");
        assert!(!more);

        pm.close_handle(w).unwrap();
        assert_eq!(pm.read_pipe(r, 8), Err(WinError::ERROR_BROKEN_PIPE));
        pm.close_handle(r).unwrap();
    }

    #[test]
    fn named_pipe_message_mode_multi_instance_and_overlapped() {
        let mut pm = PipeManager::new();
        let s1 = pm
            .create_named_pipe(
                r"\\.\pipe\vibe_ipc",
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
                2,
                4096,
                4096,
                5000,
            )
            .unwrap();
        let s2 = pm
            .create_named_pipe(
                r"\\.\pipe\vibe_ipc",
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
                2,
                4096,
                4096,
                5000,
            )
            .unwrap();
        // Third instance exceeds max_instances = 2.
        assert_eq!(
            pm.create_named_pipe(
                r"\\.\pipe\vibe_ipc",
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_MESSAGE,
                2,
                4096,
                4096,
                5000
            ),
            Err(WinError::ERROR_PIPE_BUSY)
        );

        // Overlapped ConnectNamedPipe completes when client connects.
        assert_eq!(
            pm.connect_named_pipe(s1, Some(101)),
            Err(WinError::ERROR_IO_PENDING)
        );
        assert!(pm.wait_named_pipe(r"\\.\pipe\vibe_ipc", 0).is_ok());

        let c1 = pm.open_named_pipe_client(r"\\.\pipe\vibe_ipc").unwrap();
        assert_eq!(
            pm.get_overlapped_result(101),
            Some(&OverlappedStatus::Completed {
                handle: s1,
                bytes_transferred: 0,
                status: WinError::ERROR_SUCCESS
            })
        );

        pm.set_named_pipe_handle_state(c1, Some(PIPE_READMODE_MESSAGE), None)
            .unwrap();
        pm.write_pipe(c1, b"ping-message").unwrap();
        // Partial message read triggers more_data = true.
        let (part1, more1) = pm.read_pipe(s1, 4).unwrap();
        assert_eq!(part1, b"ping");
        assert!(more1);
        let (part2, more2) = pm.read_pipe(s1, 32).unwrap();
        assert_eq!(part2, b"-message");
        assert!(!more2);

        // Server replies, then client uses TransactNamedPipe.
        pm.write_pipe(s1, b"pong").unwrap();
        let (reply, _) = pm.transact_named_pipe(c1, b"next", 16).unwrap();
        assert_eq!(reply, b"pong");

        let info = pm.get_named_pipe_info(s1).unwrap();
        assert_eq!(info.max_instances, 2);
        assert_eq!(info.flags, PIPE_SERVER_END | PIPE_TYPE_MESSAGE);

        pm.disconnect_named_pipe(s1).unwrap();
        assert_eq!(pm.read_pipe(c1, 8), Err(WinError::ERROR_BROKEN_PIPE));
        pm.close_handle(c1).unwrap();
        pm.close_handle(s1).unwrap();
        pm.close_handle(s2).unwrap();
    }

    #[test]
    fn mailslot_datagram_delivery_and_max_size() {
        let mut pm = PipeManager::new();
        let ms = pm
            .create_mailslot(r"\\.\mailslot\vibe_alerts", 32, MAILSLOT_WAIT_FOREVER)
            .unwrap();
        let cli = pm.open_mailslot_client(r"\\.\mailslot\vibe_alerts").unwrap();

        assert_eq!(pm.get_mailslot_info(ms).unwrap().next_size, MAILSLOT_NO_MESSAGE);
        pm.write_mailslot(cli, b"alert-1").unwrap();
        pm.write_mailslot(cli, b"alert-22").unwrap();
        assert_eq!(
            pm.write_mailslot(cli, &[0u8; 64]),
            Err(WinError::ERROR_INVALID_PARAMETER)
        );

        let info = pm.get_mailslot_info(ms).unwrap();
        assert_eq!(info.message_count, 2);
        assert_eq!(info.next_size, 7);
        assert_eq!(pm.read_mailslot(ms).unwrap(), b"alert-1");
        assert_eq!(pm.read_mailslot(ms).unwrap(), b"alert-22");
        assert_eq!(pm.read_mailslot(ms), Err(WinError::ERROR_SEM_TIMEOUT));
    }
}
