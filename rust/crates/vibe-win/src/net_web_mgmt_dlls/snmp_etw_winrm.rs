//! ETW Trace Data Helper (`tdh.dll`), Performance Logs and Alerts (`pla.dll`),
//! SNMP ASN.1 OID/VarBind utilities (`snmpapi.dll`), and WinRM SOAP/WS-Management
//! envelope parser and shell service (`wsmsvc.dll`).

use std::collections::BTreeMap;

use super::http_websocket_net::{
    ERROR_ALREADY_EXISTS, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_NOT_FOUND,
    ERROR_SUCCESS,
};

// ---------------------------------------------------------------------------
// 1. tdh.dll + pla.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TdhInType {
    UnicodeString,
    AnsiString,
    Int8,
    UInt8,
    Int16,
    UInt16,
    Int32,
    UInt32,
    Int64,
    UInt64,
    Boolean,
    Guid,
    HexInt32,
    HexInt64,
    Binary,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdhEventPropertyInfo {
    pub name: String,
    pub in_type: TdhInType,
    /// Fixed byte length for `Binary`; ignored for variable-length strings and fixed primitives.
    pub length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdhTraceEventInfo {
    pub provider_guid: String,
    pub event_id: u16,
    pub version: u8,
    pub level: u8,
    pub opcode: u8,
    pub task_name: String,
    pub opcode_name: String,
    pub event_message: String,
    pub properties: Vec<TdhEventPropertyInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdhEventRecord {
    pub provider_guid: String,
    pub event_id: u16,
    pub version: u8,
    pub level: u8,
    pub opcode: u8,
    pub pid: u32,
    pub tid: u32,
    pub timestamp: u64,
    pub user_data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaDataCollectorType {
    PerformanceCounter,
    Trace,
    Configuration,
    ApiTrace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaDataCollectorSetStatus {
    Stopped,
    Running,
    Compiling,
    Pending,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaDataCollectorSet {
    pub name: String,
    pub collector_type: PlaDataCollectorType,
    pub status: PlaDataCollectorSetStatus,
    pub output_location: String,
    pub sample_interval_sec: u32,
    pub counters: Vec<String>,
}

/// Combined state for `tdh.dll` (ETW metadata/formatting) and `pla.dll` (Performance Logs and Alerts).
#[derive(Debug, Clone, Default)]
pub struct TdhPlaEtw {
    manifests: BTreeMap<(String, u16, u8), TdhTraceEventInfo>,
    collector_sets: BTreeMap<String, PlaDataCollectorSet>,
}

impl TdhPlaEtw {
    pub fn new() -> Self {
        Self {
            manifests: BTreeMap::new(),
            collector_sets: BTreeMap::new(),
        }
    }

    // --- tdh.dll ---

    pub fn tdh_register_manifest_event(&mut self, info: TdhTraceEventInfo) {
        let key = (
            info.provider_guid.to_ascii_uppercase(),
            info.event_id,
            info.version,
        );
        self.manifests.insert(key, info);
    }

    pub fn tdh_get_event_information(
        &self,
        record: &TdhEventRecord,
    ) -> Result<TdhTraceEventInfo, u32> {
        let key = (
            record.provider_guid.to_ascii_uppercase(),
            record.event_id,
            record.version,
        );
        self.manifests.get(&key).cloned().ok_or(ERROR_NOT_FOUND)
    }

    /// Formats a single property from raw little-endian ETW `user_data`, returning
    /// `(formatted_value, bytes_consumed)`.
    pub fn tdh_format_property(
        &self,
        event_info: &TdhTraceEventInfo,
        property_index: usize,
        user_data: &[u8],
    ) -> Result<(String, usize), u32> {
        let prop = event_info
            .properties
            .get(property_index)
            .ok_or(ERROR_INVALID_PARAMETER)?;

        match prop.in_type {
            TdhInType::Int8 => {
                if user_data.is_empty() {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                Ok(((user_data[0] as i8).to_string(), 1))
            }
            TdhInType::UInt8 => {
                if user_data.is_empty() {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                Ok((user_data[0].to_string(), 1))
            }
            TdhInType::Int16 => {
                if user_data.len() < 2 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = i16::from_le_bytes([user_data[0], user_data[1]]);
                Ok((v.to_string(), 2))
            }
            TdhInType::UInt16 => {
                if user_data.len() < 2 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u16::from_le_bytes([user_data[0], user_data[1]]);
                Ok((v.to_string(), 2))
            }
            TdhInType::Int32 => {
                if user_data.len() < 4 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = i32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
                Ok((v.to_string(), 4))
            }
            TdhInType::UInt32 => {
                if user_data.len() < 4 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
                Ok((v.to_string(), 4))
            }
            TdhInType::Int64 => {
                if user_data.len() < 8 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = i64::from_le_bytes([
                    user_data[0],
                    user_data[1],
                    user_data[2],
                    user_data[3],
                    user_data[4],
                    user_data[5],
                    user_data[6],
                    user_data[7],
                ]);
                Ok((v.to_string(), 8))
            }
            TdhInType::UInt64 => {
                if user_data.len() < 8 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u64::from_le_bytes([
                    user_data[0],
                    user_data[1],
                    user_data[2],
                    user_data[3],
                    user_data[4],
                    user_data[5],
                    user_data[6],
                    user_data[7],
                ]);
                Ok((v.to_string(), 8))
            }
            TdhInType::HexInt32 => {
                if user_data.len() < 4 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
                Ok((format!("0x{v:X}"), 4))
            }
            TdhInType::HexInt64 => {
                if user_data.len() < 8 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u64::from_le_bytes([
                    user_data[0],
                    user_data[1],
                    user_data[2],
                    user_data[3],
                    user_data[4],
                    user_data[5],
                    user_data[6],
                    user_data[7],
                ]);
                Ok((format!("0x{v:X}"), 8))
            }
            TdhInType::Boolean => {
                if user_data.len() < 4 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let v = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
                Ok((if v != 0 { "true" } else { "false" }.to_string(), 4))
            }
            TdhInType::Guid => {
                if user_data.len() < 16 {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let d1 = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
                let d2 = u16::from_le_bytes([user_data[4], user_data[5]]);
                let d3 = u16::from_le_bytes([user_data[6], user_data[7]]);
                let formatted = format!(
                    "{{{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
                    d1,
                    d2,
                    d3,
                    user_data[8],
                    user_data[9],
                    user_data[10],
                    user_data[11],
                    user_data[12],
                    user_data[13],
                    user_data[14],
                    user_data[15]
                );
                Ok((formatted, 16))
            }
            TdhInType::AnsiString => {
                let nul = user_data
                    .iter()
                    .position(|&b| b == 0)
                    .ok_or(ERROR_INVALID_PARAMETER)?;
                let s = String::from_utf8_lossy(&user_data[..nul]).into_owned();
                Ok((s, nul + 1))
            }
            TdhInType::UnicodeString => {
                let mut units = Vec::new();
                let mut pos = 0;
                while pos + 1 < user_data.len() {
                    let u = u16::from_le_bytes([user_data[pos], user_data[pos + 1]]);
                    pos += 2;
                    if u == 0 {
                        let s = String::from_utf16_lossy(&units);
                        return Ok((s, pos));
                    }
                    units.push(u);
                }
                Err(ERROR_INVALID_PARAMETER)
            }
            TdhInType::Binary => {
                if user_data.len() < prop.length {
                    return Err(ERROR_INVALID_PARAMETER);
                }
                let mut hex = String::with_capacity(prop.length * 2);
                for &b in &user_data[..prop.length] {
                    hex.push_str(&format!("{b:02X}"));
                }
                Ok((hex, prop.length))
            }
        }
    }

    pub fn tdh_format_event(
        &self,
        record: &TdhEventRecord,
    ) -> Result<Vec<(String, String)>, u32> {
        let info = self.tdh_get_event_information(record)?;
        let mut out = Vec::with_capacity(info.properties.len());
        let mut offset = 0usize;
        for idx in 0..info.properties.len() {
            let (val, consumed) =
                self.tdh_format_property(&info, idx, &record.user_data[offset..])?;
            out.push((info.properties[idx].name.clone(), val));
            offset += consumed;
        }
        Ok(out)
    }

    // --- pla.dll ---

    pub fn pla_create_collector_set(
        &mut self,
        name: &str,
        collector_type: PlaDataCollectorType,
        output_location: &str,
        sample_interval_sec: u32,
    ) -> u32 {
        if name.is_empty() || sample_interval_sec == 0 {
            return ERROR_INVALID_PARAMETER;
        }
        if self.collector_sets.contains_key(name) {
            return ERROR_ALREADY_EXISTS;
        }
        self.collector_sets.insert(
            name.to_string(),
            PlaDataCollectorSet {
                name: name.to_string(),
                collector_type,
                status: PlaDataCollectorSetStatus::Stopped,
                output_location: output_location.to_string(),
                sample_interval_sec,
                counters: Vec::new(),
            },
        );
        ERROR_SUCCESS
    }

    pub fn pla_add_counter(&mut self, set_name: &str, counter_path: &str) -> u32 {
        let Some(set) = self.collector_sets.get_mut(set_name) else {
            return ERROR_NOT_FOUND;
        };
        if counter_path.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        set.counters.push(counter_path.to_string());
        ERROR_SUCCESS
    }

    pub fn pla_start_collector_set(&mut self, set_name: &str) -> u32 {
        let Some(set) = self.collector_sets.get_mut(set_name) else {
            return ERROR_NOT_FOUND;
        };
        set.status = PlaDataCollectorSetStatus::Running;
        ERROR_SUCCESS
    }

    pub fn pla_stop_collector_set(&mut self, set_name: &str) -> u32 {
        let Some(set) = self.collector_sets.get_mut(set_name) else {
            return ERROR_NOT_FOUND;
        };
        set.status = PlaDataCollectorSetStatus::Stopped;
        ERROR_SUCCESS
    }

    pub fn pla_query_collector_set(&self, set_name: &str) -> Result<&PlaDataCollectorSet, u32> {
        self.collector_sets.get(set_name).ok_or(ERROR_NOT_FOUND)
    }

    pub fn pla_delete_collector_set(&mut self, set_name: &str) -> u32 {
        if self.collector_sets.remove(set_name).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_NOT_FOUND
        }
    }
}

// ---------------------------------------------------------------------------
// 2. snmpapi.dll + wsmsvc.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AsnObjectIdentifier {
    pub ids: Vec<u32>,
}

impl AsnObjectIdentifier {
    pub fn new(ids: Vec<u32>) -> Self {
        Self { ids }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AsnAny {
    Integer32(i32),
    Unsigned32(u32),
    Counter32(u32),
    Gauge32(u32),
    TimeTicks(u32),
    Counter64(u64),
    OctetString(Vec<u8>),
    ObjectIdentifier(AsnObjectIdentifier),
    IpAddress([u8; 4]),
    Null,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnmpVarBind {
    pub name: AsnObjectIdentifier,
    pub value: AsnAny,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsManEnvelope {
    pub action: String,
    pub to: String,
    pub message_id: String,
    pub resource_uri: String,
    pub max_envelope_size: u32,
    pub selectors: BTreeMap<String, String>,
    pub body_xml: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsManShell {
    pub shell_id: String,
    pub resource_uri: String,
    pub commands_run: Vec<String>,
    pub closed: bool,
}

/// Combined state for `snmpapi.dll` (ASN.1 OID/VarBind) and `wsmsvc.dll` (WinRM SOAP/WS-Man).
#[derive(Debug, Clone, Default)]
pub struct SnmpWinRm {
    next_shell_seq: u32,
    shells: BTreeMap<String, WsManShell>,
}

impl SnmpWinRm {
    pub fn new() -> Self {
        Self {
            next_shell_seq: 1,
            shells: BTreeMap::new(),
        }
    }

    // --- snmpapi.dll ---

    pub fn snmp_util_oid_cpy(src: &AsnObjectIdentifier) -> AsnObjectIdentifier {
        AsnObjectIdentifier {
            ids: src.ids.clone(),
        }
    }

    pub fn snmp_util_oid_ncmp(
        a: &AsnObjectIdentifier,
        b: &AsnObjectIdentifier,
        sub_ids: usize,
    ) -> i32 {
        let len_a = a.ids.len().min(sub_ids);
        let len_b = b.ids.len().min(sub_ids);
        let common = len_a.min(len_b);
        for i in 0..common {
            if a.ids[i] < b.ids[i] {
                return -1;
            }
            if a.ids[i] > b.ids[i] {
                return 1;
            }
        }
        if len_a < len_b {
            -1
        } else if len_a > len_b {
            1
        } else {
            0
        }
    }

    pub fn snmp_util_oid_cmp(a: &AsnObjectIdentifier, b: &AsnObjectIdentifier) -> i32 {
        let max_len = a.ids.len().max(b.ids.len());
        Self::snmp_util_oid_ncmp(a, b, max_len)
    }

    pub fn snmp_util_oid_append(dst: &mut AsnObjectIdentifier, src: &AsnObjectIdentifier) {
        dst.ids.extend_from_slice(&src.ids);
    }

    pub fn snmp_util_oid_to_a(oid: &AsnObjectIdentifier) -> String {
        oid.ids
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(".")
    }

    pub fn snmp_util_a_to_oid(s: &str) -> Result<AsnObjectIdentifier, u32> {
        let trimmed = s.trim().trim_start_matches('.');
        if trimmed.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let mut ids = Vec::new();
        for part in trimmed.split('.') {
            let val = part.parse::<u32>().map_err(|_| ERROR_INVALID_PARAMETER)?;
            ids.push(val);
        }
        Ok(AsnObjectIdentifier { ids })
    }

    pub fn snmp_util_var_bind_cpy(vb: &SnmpVarBind) -> SnmpVarBind {
        vb.clone()
    }

    pub fn snmp_util_var_bind_list_cpy(list: &[SnmpVarBind]) -> Vec<SnmpVarBind> {
        list.to_vec()
    }

    /// Encodes an OID into ASN.1 BER TLV (tag 0x06, length, value).
    pub fn ber_encode_oid(oid: &AsnObjectIdentifier) -> Result<Vec<u8>, u32> {
        if oid.ids.len() < 2 || oid.ids[0] > 2 || (oid.ids[0] < 2 && oid.ids[1] >= 40) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let mut body = Vec::new();
        let first = oid.ids[0]
            .checked_mul(40)
            .and_then(|v| v.checked_add(oid.ids[1]))
            .ok_or(ERROR_INVALID_PARAMETER)?;
        Self::encode_base128(first, &mut body);
        for &arc in &oid.ids[2..] {
            Self::encode_base128(arc, &mut body);
        }
        let mut out = Vec::with_capacity(2 + body.len());
        out.push(0x06); // UNIVERSAL OBJECT IDENTIFIER
        if body.len() < 128 {
            out.push(body.len() as u8);
        } else {
            let len_bytes = (body.len() as u32).to_be_bytes();
            let first_nz = len_bytes.iter().position(|&b| b != 0).unwrap_or(3);
            let count = 4 - first_nz;
            out.push(0x80 | (count as u8));
            out.extend_from_slice(&len_bytes[first_nz..]);
        }
        out.extend_from_slice(&body);
        Ok(out)
    }

    /// Decodes an ASN.1 BER TLV OID (tag 0x06).
    pub fn ber_decode_oid(bytes: &[u8]) -> Result<AsnObjectIdentifier, u32> {
        if bytes.len() < 3 || bytes[0] != 0x06 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let (len, mut pos) = if bytes[1] & 0x80 == 0 {
            (bytes[1] as usize, 2usize)
        } else {
            let count = (bytes[1] & 0x7F) as usize;
            if count == 0 || count > 4 || bytes.len() < 2 + count {
                return Err(ERROR_INVALID_PARAMETER);
            }
            let mut l = 0usize;
            for &b in &bytes[2..2 + count] {
                l = (l << 8) | (b as usize);
            }
            (l, 2 + count)
        };
        if bytes.len() < pos + len || len == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let end = pos + len;
        let first = Self::decode_base128(bytes, &mut pos, end)?;
        let (arc0, arc1) = if first < 40 {
            (0, first)
        } else if first < 80 {
            (1, first - 40)
        } else {
            (2, first - 80)
        };
        let mut ids = vec![arc0, arc1];
        while pos < end {
            ids.push(Self::decode_base128(bytes, &mut pos, end)?);
        }
        Ok(AsnObjectIdentifier { ids })
    }

    fn encode_base128(mut value: u32, out: &mut Vec<u8>) {
        let mut buf = [0u8; 5];
        let mut idx = 4usize;
        buf[idx] = (value & 0x7F) as u8;
        value >>= 7;
        while value > 0 {
            idx -= 1;
            buf[idx] = ((value & 0x7F) as u8) | 0x80;
            value >>= 7;
        }
        out.extend_from_slice(&buf[idx..]);
    }

    fn decode_base128(bytes: &[u8], pos: &mut usize, end: usize) -> Result<u32, u32> {
        let mut acc = 0u32;
        let mut seen = 0usize;
        while *pos < end {
            let b = bytes[*pos];
            *pos += 1;
            seen += 1;
            if seen > 5 {
                return Err(ERROR_INVALID_PARAMETER);
            }
            acc = acc
                .checked_shl(7)
                .ok_or(ERROR_INVALID_PARAMETER)?
                | ((b & 0x7F) as u32);
            if b & 0x80 == 0 {
                return Ok(acc);
            }
        }
        Err(ERROR_INVALID_PARAMETER)
    }

    // --- wsmsvc.dll (WinRM SOAP / WS-Management) ---

    /// Parses a WinRM SOAP / WS-Management XML envelope without external XML crates.
    pub fn wsman_parse_envelope(xml: &str) -> Result<WsManEnvelope, u32> {
        if !xml.contains("Envelope") {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let action = Self::extract_xml_element(xml, "Action").ok_or(ERROR_INVALID_PARAMETER)?;
        let to = Self::extract_xml_element(xml, "To").unwrap_or_default();
        let message_id = Self::extract_xml_element(xml, "MessageID").unwrap_or_default();
        let resource_uri = Self::extract_xml_element(xml, "ResourceURI").unwrap_or_default();
        let max_envelope_size = Self::extract_xml_element(xml, "MaxEnvelopeSize")
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(153_600);
        let body_xml = Self::extract_xml_element(xml, "Body").unwrap_or_default();
        let selectors = Self::extract_selectors(xml);

        Ok(WsManEnvelope {
            action: action.trim().to_string(),
            to: to.trim().to_string(),
            message_id: message_id.trim().to_string(),
            resource_uri: resource_uri.trim().to_string(),
            max_envelope_size,
            selectors,
            body_xml: body_xml.trim().to_string(),
        })
    }

    pub fn wsman_build_response_envelope(
        request: &WsManEnvelope,
        response_action: &str,
        body_xml: &str,
    ) -> String {
        format!(
            "<s:Envelope xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" xmlns:a=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" xmlns:w=\"http://schemas.dmtf.org/wbem/wsman/1/wsman.xsd\">\
<s:Header>\
<a:Action>{response_action}</a:Action>\
<a:RelatesTo>{}</a:RelatesTo>\
<a:To>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:To>\
</s:Header>\
<s:Body>{body_xml}</s:Body>\
</s:Envelope>",
            request.message_id
        )
    }

    pub fn wsman_create_shell(&mut self, resource_uri: &str) -> String {
        let shell_id = format!("SHELL-{:08X}", self.next_shell_seq);
        self.next_shell_seq += 1;
        self.shells.insert(
            shell_id.clone(),
            WsManShell {
                shell_id: shell_id.clone(),
                resource_uri: resource_uri.to_string(),
                commands_run: Vec::new(),
                closed: false,
            },
        );
        shell_id
    }

    pub fn wsman_run_command(&mut self, shell_id: &str, command: &str) -> Result<String, u32> {
        let Some(shell) = self.shells.get_mut(shell_id) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        if shell.closed || command.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        shell.commands_run.push(command.to_string());
        Ok(format!("CMD-{:04}", shell.commands_run.len()))
    }

    pub fn wsman_close_shell(&mut self, shell_id: &str) -> u32 {
        let Some(shell) = self.shells.get_mut(shell_id) else {
            return ERROR_INVALID_HANDLE;
        };
        shell.closed = true;
        ERROR_SUCCESS
    }

    fn extract_xml_element(xml: &str, local_name: &str) -> Option<String> {
        let bytes = xml.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'<' && i + 1 < bytes.len() && bytes[i + 1] != b'/' {
                let tag_start = i + 1;
                let tag_end = xml[tag_start..].find('>')? + tag_start;
                let tag_inner = &xml[tag_start..tag_end];
                let tag_name = tag_inner
                    .split(|c: char| c.is_ascii_whitespace() || c == '/')
                    .next()
                    .unwrap_or("");
                let local = tag_name.rsplit(':').next().unwrap_or(tag_name);
                if local == local_name {
                    if tag_inner.ends_with('/') {
                        return Some(String::new());
                    }
                    let content_start = tag_end + 1;
                    let close_exact = format!("</{tag_name}>");
                    if let Some(rel_end) = xml[content_start..].find(&close_exact) {
                        return Some(xml[content_start..content_start + rel_end].to_string());
                    }
                    let close_local = format!("</{local_name}>");
                    if let Some(rel_end) = xml[content_start..].find(&close_local) {
                        return Some(xml[content_start..content_start + rel_end].to_string());
                    }
                }
                i = tag_end + 1;
            } else {
                i += 1;
            }
        }
        None
    }

    fn extract_selectors(xml: &str) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        let mut cursor = 0;
        while let Some(rel) = xml[cursor..].find("Selector") {
            let pos = cursor + rel;
            let open_lt = xml[..pos].rfind('<');
            let Some(lt) = open_lt else {
                cursor = pos + 8;
                continue;
            };
            if xml.as_bytes().get(lt + 1) == Some(&b'/') {
                cursor = pos + 8;
                continue;
            }
            let Some(gt_rel) = xml[lt..].find('>') else {
                break;
            };
            let gt = lt + gt_rel;
            let header = &xml[lt + 1..gt];
            let tag_name = header.split_ascii_whitespace().next().unwrap_or("");
            if tag_name.rsplit(':').next() != Some("Selector") {
                cursor = gt + 1;
                continue;
            }
            if let Some(name_idx) = header.find("Name=\"") {
                let val_start = name_idx + 6;
                if let Some(val_end_rel) = header[val_start..].find('"') {
                    let sel_name = header[val_start..val_start + val_end_rel].to_string();
                    let close_tag = format!("</{tag_name}>");
                    if let Some(body_end_rel) = xml[gt + 1..].find(&close_tag) {
                        let sel_val = xml[gt + 1..gt + 1 + body_end_rel].trim().to_string();
                        out.insert(sel_name, sel_val);
                        cursor = gt + 1 + body_end_rel + close_tag.len();
                        continue;
                    }
                }
            }
            cursor = gt + 1;
        }
        out
    }
}
