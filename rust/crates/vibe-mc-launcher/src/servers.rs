//! Server addresses, checked before they reach the game's command line, and `servers.dat`, the
//! Multiplayer screen's list, so the launcher can fill it before the game starts.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

pub const JAVA_PORT: u16 = 25565;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Address {
    pub host: String,
    pub port: Option<u16>,
}

impl Address {
    /// `host`, `host:port`, `[v6]` or `[v6]:port`.
    pub fn parse(input: &str) -> Result<Address> {
        let input = input.trim();
        if input.is_empty() {
            bail!("Enter a server address");
        }
        let (host, port) = if let Some(rest) = input.strip_prefix('[') {
            let Some((host, after)) = rest.split_once(']') else {
                bail!("That server address is not valid");
            };
            let port = match after {
                "" => None,
                p => Some(p.strip_prefix(':').unwrap_or("x")),
            };
            (format!("[{host}]"), port)
        } else {
            match input.rsplit_once(':') {
                Some((host, port)) if !host.contains(':') => (host.to_string(), Some(port)),
                Some(_) => bail!("Put an IPv6 address in brackets, like [::1]:25565"),
                None => (input.to_string(), None),
            }
        };
        let plain = host.trim_start_matches('[').trim_end_matches(']');
        // A host starting with `-` could be read as an option by the game.
        if plain.is_empty()
            || plain.starts_with('-')
            || host.len() > 255
            || !plain
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b':'))
        {
            bail!("That server address is not valid");
        }
        let port = match port {
            None => None,
            Some(p) => match p.parse::<u16>() {
                Ok(p) if p > 0 => Some(p),
                _ => bail!("The port must be a number from 1 to 65535"),
            },
        };
        Ok(Address { host, port })
    }

    /// `host` or `host:port`, as the game's address field takes it.
    pub fn java(&self) -> String {
        match self.port {
            Some(port) => format!("{}:{port}", self.host),
            None => self.host.clone(),
        }
    }
}

// --- servers.dat ----------------------------------------------------------------------------

/// One entry of the Multiplayer list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub name: String,
    pub ip: String,
    /// The server's icon, base64 PNG, as the game caches it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Resource packs: `Some(true)` enabled, `Some(false)` disabled, `None` prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accept_textures: Option<bool>,
}

const END: u8 = 0;
const BYTE: u8 = 1;
const STRING: u8 = 8;
const LIST: u8 = 9;
const COMPOUND: u8 = 10;

/// The game's uncompressed NBT: a root compound holding the list `servers`.
pub fn write_servers_dat(servers: &[Server]) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(COMPOUND);
    put_string(&mut out, "");
    out.push(LIST);
    put_string(&mut out, "servers");
    out.push(COMPOUND);
    out.extend_from_slice(&(servers.len() as i32).to_be_bytes());
    for server in servers {
        named(&mut out, STRING, "name");
        put_string(&mut out, &server.name);
        named(&mut out, STRING, "ip");
        put_string(&mut out, &server.ip);
        if let Some(icon) = &server.icon {
            named(&mut out, STRING, "icon");
            put_string(&mut out, icon);
        }
        if let Some(accept) = server.accept_textures {
            named(&mut out, BYTE, "acceptTextures");
            out.push(accept as u8);
        }
        out.push(END);
    }
    out.push(END);
    out
}

fn named(out: &mut Vec<u8>, tag: u8, name: &str) {
    out.push(tag);
    put_string(out, name);
}

/// Java's modified UTF-8, as `DataOutput.writeUTF` writes it.
fn put_string(out: &mut Vec<u8>, text: &str) {
    let mut bytes = Vec::with_capacity(text.len());
    for unit in text.encode_utf16() {
        match unit {
            0x0001..=0x007f => bytes.push(unit as u8),
            0x0000 | 0x0080..=0x07ff => {
                bytes.push(0xc0 | (unit >> 6) as u8);
                bytes.push(0x80 | (unit & 0x3f) as u8);
            }
            _ => {
                bytes.push(0xe0 | (unit >> 12) as u8);
                bytes.push(0x80 | ((unit >> 6) & 0x3f) as u8);
                bytes.push(0x80 | (unit & 0x3f) as u8);
            }
        }
    }
    let len = bytes.len().min(u16::MAX as usize);
    out.extend_from_slice(&(len as u16).to_be_bytes());
    out.extend_from_slice(&bytes[..len]);
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8]> {
        let end = self.pos.checked_add(n).filter(|&e| e <= self.data.len());
        let end = end.context("servers.dat ends early")?;
        let bytes = &self.data[self.pos..end];
        self.pos = end;
        Ok(bytes)
    }

    fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn i32(&mut self) -> Result<i32> {
        Ok(i32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn string(&mut self) -> Result<String> {
        let len = u16::from_be_bytes(self.take(2)?.try_into().unwrap()) as usize;
        let bytes = self.take(len)?;
        let mut units = Vec::with_capacity(len);
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            let (unit, n) = if b < 0x80 {
                (b as u16, 1)
            } else if b & 0xe0 == 0xc0 && i + 1 < bytes.len() {
                ((((b & 0x1f) as u16) << 6) | (bytes[i + 1] & 0x3f) as u16, 2)
            } else if b & 0xf0 == 0xe0 && i + 2 < bytes.len() {
                (
                    (((b & 0x0f) as u16) << 12)
                        | (((bytes[i + 1] & 0x3f) as u16) << 6)
                        | (bytes[i + 2] & 0x3f) as u16,
                    3,
                )
            } else {
                bail!("servers.dat has a bad string");
            };
            units.push(unit);
            i += n;
        }
        Ok(String::from_utf16_lossy(&units))
    }

    /// Skips one payload of type `tag`.
    fn skip(&mut self, tag: u8, depth: u32) -> Result<()> {
        if depth > 64 {
            bail!("servers.dat nests too deep");
        }
        let fixed = match tag {
            1 => 1,
            2 => 2,
            3 | 5 => 4,
            4 | 6 => 8,
            _ => 0,
        };
        if fixed > 0 {
            self.take(fixed)?;
            return Ok(());
        }
        match tag {
            7 => {
                let n = self.i32()?.max(0) as usize;
                self.take(n)?;
            }
            8 => {
                self.string()?;
            }
            9 => {
                let inner = self.u8()?;
                for _ in 0..self.i32()?.max(0) {
                    self.skip(inner, depth + 1)?;
                }
            }
            10 => loop {
                let inner = self.u8()?;
                if inner == END {
                    break;
                }
                self.string()?;
                self.skip(inner, depth + 1)?;
            },
            11 => {
                let n = self.i32()?.max(0) as usize;
                self.take(n.checked_mul(4).context("servers.dat is too big")?)?;
            }
            12 => {
                let n = self.i32()?.max(0) as usize;
                self.take(n.checked_mul(8).context("servers.dat is too big")?)?;
            }
            _ => bail!("servers.dat has an unknown tag {tag}"),
        }
        Ok(())
    }
}

pub fn read_servers_dat(data: &[u8]) -> Result<Vec<Server>> {
    let mut r = Reader { data, pos: 0 };
    if r.u8()? != COMPOUND {
        bail!("servers.dat is not NBT");
    }
    r.string()?;
    let mut servers = Vec::new();
    loop {
        let tag = r.u8()?;
        if tag == END {
            break;
        }
        let name = r.string()?;
        if tag != LIST || name != "servers" {
            r.skip(tag, 0)?;
            continue;
        }
        let inner = r.u8()?;
        let count = r.i32()?;
        if inner != COMPOUND && count > 0 {
            bail!("servers.dat lists something other than servers");
        }
        for _ in 0..count.max(0) {
            let mut server = Server {
                name: String::new(),
                ip: String::new(),
                icon: None,
                accept_textures: None,
            };
            loop {
                let tag = r.u8()?;
                if tag == END {
                    break;
                }
                let key = r.string()?;
                match (tag, key.as_str()) {
                    (STRING, "name") => server.name = r.string()?,
                    (STRING, "ip") => server.ip = r.string()?,
                    (STRING, "icon") => server.icon = Some(r.string()?),
                    (BYTE, "acceptTextures") => server.accept_textures = Some(r.u8()? != 0),
                    _ => r.skip(tag, 1)?,
                }
            }
            servers.push(server);
        }
    }
    Ok(servers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_addresses() {
        let a = Address::parse(" play.example.net ").unwrap();
        assert_eq!(a.java(), "play.example.net");
        assert_eq!(a.port, None);
        let b = Address::parse("1.2.3.4:25570").unwrap();
        assert_eq!(b.java(), "1.2.3.4:25570");
        let v6 = Address::parse("[::1]:25566").unwrap();
        assert_eq!(v6.java(), "[::1]:25566");
        assert_eq!(Address::parse("[::1]").unwrap().java(), "[::1]");
    }

    #[test]
    fn refuses_bad_addresses() {
        for bad in [
            "", "a b", "host:0", "host:99999", "host:x", "::1", "--fullscreen;rm", "--fullscreen",
            "-host:25565", "[::1",
        ] {
            assert!(Address::parse(bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn servers_dat_bytes() {
        let dat = write_servers_dat(&[Server {
            name: "A".into(),
            ip: "b".into(),
            icon: None,
            accept_textures: Some(true),
        }]);
        let expected: &[u8] = &[
            10, 0, 0, // root compound, empty name
            9, 0, 7, b's', b'e', b'r', b'v', b'e', b'r', b's', 10, 0, 0, 0, 1, // list of 1 compound
            8, 0, 4, b'n', b'a', b'm', b'e', 0, 1, b'A', // name
            8, 0, 2, b'i', b'p', 0, 1, b'b', // ip
            1, 0, 14, b'a', b'c', b'c', b'e', b'p', b't', b'T', b'e', b'x', b't', b'u', b'r', b'e', b's', 1,
            0, // end of server
            0, // end of root
        ];
        assert_eq!(dat, expected);
    }

    #[test]
    fn servers_dat_round_trips() {
        let servers = vec![
            Server {
                name: "vibeOS world \u{e9}\u{1f600}".into(),
                ip: "localhost:25565".into(),
                icon: Some("iVBORw0KGgo=".into()),
                accept_textures: None,
            },
            Server {
                name: "Hypixel".into(),
                ip: "mc.hypixel.net".into(),
                icon: None,
                accept_textures: Some(false),
            },
        ];
        assert_eq!(read_servers_dat(&write_servers_dat(&servers)).unwrap(), servers);
        assert!(read_servers_dat(&write_servers_dat(&[])).unwrap().is_empty());
        assert!(read_servers_dat(&[10, 0]).is_err());
    }

    #[test]
    fn skips_unknown_tags() {
        // root { int "x" = 5, list "servers" [ { string "ip" = "h", long "t" = 0 } ] }
        let mut dat = vec![10, 0, 0, 3, 0, 1, b'x', 0, 0, 0, 5];
        dat.extend([9, 0, 7]);
        dat.extend(b"servers");
        dat.extend([10, 0, 0, 0, 1, 8, 0, 2, b'i', b'p', 0, 1, b'h', 4, 0, 1, b't']);
        dat.extend([0u8; 8]);
        dat.extend([0, 0]);
        let servers = read_servers_dat(&dat).unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].ip, "h");
    }
}
