//! URL cracking, creation, combination, canonicalization, and percent-encoding.
//!
//! Implements the WinINet/WinHTTP URL helpers:
//! - `internet_crack_url` (`InternetCrackUrl` / `WinHttpCrackUrl`)
//! - `internet_create_url` (`InternetCreateUrl` / `WinHttpCreateUrl`)
//! - `internet_combine_url` (`InternetCombineUrl`)
//! - `internet_canonicalize_url` (`InternetCanonicalizeUrl`)

use super::{
    ICU_DECODE, ICU_ENCODE_SPACES_ONLY, ICU_ESCAPE, ICU_NO_ENCODE, ICU_NO_META, InternetScheme,
    WinInetError, WinInetResult,
};

/// Cracked URL components, mirroring WinINet/WinHTTP `URL_COMPONENTS`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlComponents {
    pub scheme: String,
    pub scheme_id: InternetScheme,
    pub host: String,
    pub port: u16,
    pub explicit_port: bool,
    pub user: String,
    pub password: String,
    pub path: String,
    pub query: String,
    pub fragment: String,
}

impl Default for UrlComponents {
    fn default() -> Self {
        Self {
            scheme: String::new(),
            scheme_id: InternetScheme::Unknown,
            host: String::new(),
            port: 0,
            explicit_port: false,
            user: String::new(),
            password: String::new(),
            path: "/".to_string(),
            query: String::new(),
            fragment: String::new(),
        }
    }
}

impl UrlComponents {
    /// Returns the combined query and fragment string (`?query#fragment`),
    /// matching Windows `URL_COMPONENTS.lpszExtraInfo`.
    pub fn extra_info(&self) -> String {
        let mut out = String::new();
        if !self.query.is_empty() {
            out.push('?');
            out.push_str(&self.query);
        }
        if !self.fragment.is_empty() {
            out.push('#');
            out.push_str(&self.fragment);
        }
        out
    }

    /// Returns the path plus optional query string (`path?query`) suitable for an HTTP request target.
    pub fn request_target(&self) -> String {
        let mut out = if self.path.is_empty() {
            "/".to_string()
        } else {
            self.path.clone()
        };
        if !self.query.is_empty() {
            out.push('?');
            out.push_str(&self.query);
        }
        out
    }
}

/// Percent-encode a string. Unreserved RFC 3986 characters (`A-Z`, `a-z`, `0-9`, `-`, `_`, `.`, `~`)
/// are kept verbatim. When `encode_slash` is false, `/` is also preserved.
pub fn percent_encode(input: &str, encode_slash: bool) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let keep = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~')
            || (!encode_slash && b == b'/');
        if keep {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

/// Encode unsafe URL characters (spaces, control chars, non-ASCII, `<`, `>`, `"`, `{`, `}`, `|`, `\`, `^`, `` ` ``).
fn encode_unsafe_url_chars(input: &str, spaces_only: bool) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let should_encode = if spaces_only {
            b == b' '
        } else {
            b <= 0x20
                || b >= 0x7f
                || matches!(b, b'"' | b'<' | b'>' | b'{' | b'}' | b'|' | b'\\' | b'^' | b'`')
        };
        if should_encode {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        } else {
            out.push(b as char);
        }
    }
    out
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Strict percent-decoding. Returns an error on malformed `%XX` sequences or invalid UTF-8.
pub fn percent_decode(input: &str) -> WinInetResult<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(WinInetError::InvalidUrl(
                    "truncated percent-escape sequence".to_string(),
                ));
            }
            let hi = hex_val(bytes[i + 1]).ok_or_else(|| {
                WinInetError::InvalidUrl("invalid hex digit in percent-escape".to_string())
            })?;
            let lo = hex_val(bytes[i + 2]).ok_or_else(|| {
                WinInetError::InvalidUrl("invalid hex digit in percent-escape".to_string())
            })?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out)
        .map_err(|_| WinInetError::InvalidUrl("percent-decoded bytes are not valid UTF-8".to_string()))
}

/// Lossy percent-decoding that leaves malformed `%` escapes untouched.
pub fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_valid_scheme(scheme: &str) -> bool {
    let mut chars = scheme.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

/// Crack a URL string into its `UrlComponents`, mirroring `InternetCrackUrl` / `WinHttpCrackUrl`.
pub fn internet_crack_url(url: &str, flags: u32) -> WinInetResult<UrlComponents> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(WinInetError::InvalidUrl("empty URL".to_string()));
    }

    let Some(scheme_end) = trimmed.find("://") else {
        return Err(WinInetError::InvalidUrl(
            "missing scheme separator '://'".to_string(),
        ));
    };

    let raw_scheme = &trimmed[..scheme_end];
    if !is_valid_scheme(raw_scheme) {
        return Err(WinInetError::UnrecognizedScheme(raw_scheme.to_string()));
    }
    let scheme = raw_scheme.to_ascii_lowercase();
    let scheme_id = InternetScheme::from_name(&scheme);

    let after_scheme = &trimmed[scheme_end + 3..];

    // Split off fragment first (#...)
    let (before_frag, raw_fragment) = match after_scheme.find('#') {
        Some(idx) => (&after_scheme[..idx], &after_scheme[idx + 1..]),
        None => (after_scheme, ""),
    };

    // Split off query (?...)
    let (before_query, raw_query) = match before_frag.find('?') {
        Some(idx) => (&before_frag[..idx], &before_frag[idx + 1..]),
        None => (before_frag, ""),
    };

    // Split authority from path at first '/'
    let (authority, raw_path) = match before_query.find('/') {
        Some(idx) => (&before_query[..idx], &before_query[idx..]),
        None => (before_query, "/"),
    };

    // Parse optional userinfo@hostport
    let (raw_userinfo, hostport) = match authority.rfind('@') {
        Some(idx) => (&authority[..idx], &authority[idx + 1..]),
        None => ("", authority),
    };

    let (raw_user, raw_password) = match raw_userinfo.find(':') {
        Some(idx) => (&raw_userinfo[..idx], &raw_userinfo[idx + 1..]),
        None => (raw_userinfo, ""),
    };

    // Parse host and optional port, handling bracketed IPv6 literals ([::1]:8080)
    let (host, port, explicit_port) = if hostport.starts_with('[') {
        let Some(close_bracket) = hostport.find(']') else {
            return Err(WinInetError::InvalidUrl(
                "unclosed IPv6 host bracket".to_string(),
            ));
        };
        let ipv6_host = &hostport[1..close_bracket];
        let rest = &hostport[close_bracket + 1..];
        if rest.is_empty() {
            (ipv6_host.to_ascii_lowercase(), scheme_id.default_port(), false)
        } else if let Some(port_str) = rest.strip_prefix(':') {
            if port_str.is_empty() {
                (ipv6_host.to_ascii_lowercase(), scheme_id.default_port(), false)
            } else {
                let p = port_str.parse::<u16>().map_err(|_| {
                    WinInetError::InvalidUrl(format!("invalid port '{port_str}'"))
                })?;
                (ipv6_host.to_ascii_lowercase(), p, true)
            }
        } else {
            return Err(WinInetError::InvalidUrl(
                "unexpected characters after IPv6 host".to_string(),
            ));
        }
    } else {
        match hostport.rfind(':') {
            Some(idx) => {
                let h = &hostport[..idx];
                let port_str = &hostport[idx + 1..];
                if port_str.is_empty() {
                    (h.to_ascii_lowercase(), scheme_id.default_port(), false)
                } else {
                    let p = port_str.parse::<u16>().map_err(|_| {
                        WinInetError::InvalidUrl(format!("invalid port '{port_str}'"))
                    })?;
                    (h.to_ascii_lowercase(), p, true)
                }
            }
            None => (hostport.to_ascii_lowercase(), scheme_id.default_port(), false),
        }
    };

    if host.is_empty() && !matches!(scheme_id, InternetScheme::File) {
        return Err(WinInetError::InvalidUrl("empty host name".to_string()));
    }

    let decode = (flags & ICU_DECODE) != 0;
    let escape = (flags & ICU_ESCAPE) != 0;

    let user = if decode {
        percent_decode_lossy(raw_user)
    } else {
        raw_user.to_string()
    };
    let password = if decode {
        percent_decode_lossy(raw_password)
    } else {
        raw_password.to_string()
    };
    let path = if decode {
        percent_decode_lossy(raw_path)
    } else if escape {
        encode_unsafe_url_chars(raw_path, false)
    } else {
        raw_path.to_string()
    };
    let query = if decode {
        percent_decode_lossy(raw_query)
    } else if escape {
        encode_unsafe_url_chars(raw_query, false)
    } else {
        raw_query.to_string()
    };
    let fragment = if decode {
        percent_decode_lossy(raw_fragment)
    } else if escape {
        encode_unsafe_url_chars(raw_fragment, false)
    } else {
        raw_fragment.to_string()
    };

    Ok(UrlComponents {
        scheme,
        scheme_id,
        host,
        port,
        explicit_port,
        user,
        password,
        path,
        query,
        fragment,
    })
}

/// Construct a URL string from `UrlComponents`, mirroring `InternetCreateUrl` / `WinHttpCreateUrl`.
pub fn internet_create_url(components: &UrlComponents, flags: u32) -> WinInetResult<String> {
    let scheme_name = if !components.scheme.is_empty() {
        components.scheme.to_ascii_lowercase()
    } else if components.scheme_id != InternetScheme::Unknown {
        components.scheme_id.as_str().to_string()
    } else {
        return Err(WinInetError::InvalidUrl("missing scheme".to_string()));
    };

    if !is_valid_scheme(&scheme_name) {
        return Err(WinInetError::UnrecognizedScheme(scheme_name));
    }
    let scheme_id = InternetScheme::from_name(&scheme_name);

    if components.host.is_empty() && !matches!(scheme_id, InternetScheme::File) {
        return Err(WinInetError::InvalidUrl("missing host".to_string()));
    }

    let mut out = String::new();
    out.push_str(&scheme_name);
    out.push_str("://");

    if !components.user.is_empty() || !components.password.is_empty() {
        let user = if (flags & ICU_ESCAPE) != 0 {
            percent_encode(&components.user, true)
        } else {
            components.user.clone()
        };
        out.push_str(&user);
        if !components.password.is_empty() {
            out.push(':');
            let pass = if (flags & ICU_ESCAPE) != 0 {
                percent_encode(&components.password, true)
            } else {
                components.password.clone()
            };
            out.push_str(&pass);
        }
        out.push('@');
    }

    // Wrap IPv6 literal in brackets if needed
    if components.host.contains(':') && !components.host.starts_with('[') {
        out.push('[');
        out.push_str(&components.host);
        out.push(']');
    } else {
        out.push_str(&components.host);
    }

    let default_port = scheme_id.default_port();
    if components.port != 0 && (components.explicit_port || components.port != default_port) {
        out.push(':');
        out.push_str(&components.port.to_string());
    }

    let path = if components.path.is_empty() {
        "/".to_string()
    } else if components.path.starts_with('/') {
        components.path.clone()
    } else {
        format!("/{}", components.path)
    };

    if (flags & ICU_ESCAPE) != 0 {
        out.push_str(&encode_unsafe_url_chars(&path, false));
    } else {
        out.push_str(&path);
    }

    if !components.query.is_empty() {
        out.push('?');
        if (flags & ICU_ESCAPE) != 0 {
            out.push_str(&encode_unsafe_url_chars(&components.query, false));
        } else {
            out.push_str(&components.query);
        }
    }

    if !components.fragment.is_empty() {
        out.push('#');
        if (flags & ICU_ESCAPE) != 0 {
            out.push_str(&encode_unsafe_url_chars(&components.fragment, false));
        } else {
            out.push_str(&components.fragment);
        }
    }

    Ok(out)
}

/// RFC 3986 section 5.2.4 `remove_dot_segments`.
pub fn remove_dot_segments(path: &str) -> String {
    let mut stack: Vec<&str> = Vec::new();
    let trailing_slash = path.ends_with('/') || path.ends_with("/.") || path.ends_with("/..");

    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }

    let mut result = String::from("/");
    result.push_str(&stack.join("/"));
    if trailing_slash && !result.ends_with('/') {
        result.push('/');
    }
    result
}

/// Combine a base URL with a relative (or absolute) reference per RFC 3986,
/// mirroring `InternetCombineUrl`.
pub fn internet_combine_url(base: &str, relative: &str, flags: u32) -> WinInetResult<String> {
    let base_parts = internet_crack_url(base, 0)?;
    let rel = relative.trim();

    if rel.is_empty() {
        return internet_canonicalize_url(base, flags);
    }

    // Check if relative URL has its own scheme (e.g. "https://...")
    if let Some(pos) = rel.find("://") {
        if is_valid_scheme(&rel[..pos]) {
            return internet_canonicalize_url(rel, flags);
        }
    }

    // Protocol-relative URL ("//host/path")
    if let Some(after_slashes) = rel.strip_prefix("//") {
        let full = format!("{}://{after_slashes}", base_parts.scheme);
        return internet_canonicalize_url(&full, flags);
    }

    // Split fragment and query from relative reference
    let (before_frag, rel_frag) = match rel.find('#') {
        Some(idx) => (&rel[..idx], Some(&rel[idx + 1..])),
        None => (rel, None),
    };
    let (rel_path, rel_query) = match before_frag.find('?') {
        Some(idx) => (&before_frag[..idx], Some(&before_frag[idx + 1..])),
        None => (before_frag, None),
    };

    let mut out = base_parts;
    if rel_path.is_empty() {
        if let Some(q) = rel_query {
            out.query = q.to_string();
            out.fragment = rel_frag.unwrap_or("").to_string();
        } else if let Some(f) = rel_frag {
            out.fragment = f.to_string();
        }
    } else {
        let merged = if rel_path.starts_with('/') {
            rel_path.to_string()
        } else {
            // Merge relative path with base directory
            let dir = match out.path.rfind('/') {
                Some(idx) => &out.path[..=idx],
                None => "/",
            };
            format!("{dir}{rel_path}")
        };
        out.path = if (flags & ICU_NO_META) != 0 {
            merged
        } else {
            remove_dot_segments(&merged)
        };
        out.query = rel_query.unwrap_or("").to_string();
        out.fragment = rel_frag.unwrap_or("").to_string();
    }

    let combined = internet_create_url(&out, 0)?;
    internet_canonicalize_url(&combined, flags)
}

/// Canonicalize a URL string: lowercase scheme and host, remove dot segments unless
/// `ICU_NO_META`, omit default port, and percent-encode unsafe characters unless `ICU_NO_ENCODE`.
pub fn internet_canonicalize_url(url: &str, flags: u32) -> WinInetResult<String> {
    let mut parts = internet_crack_url(url, 0)?;
    parts.scheme = parts.scheme.to_ascii_lowercase();
    parts.host = parts.host.to_ascii_lowercase();

    if (flags & ICU_NO_META) == 0 {
        parts.path = remove_dot_segments(&parts.path);
    }

    if parts.port == parts.scheme_id.default_port() {
        parts.explicit_port = false;
    }

    if (flags & ICU_DECODE) != 0 {
        parts.path = percent_decode_lossy(&parts.path);
        parts.query = percent_decode_lossy(&parts.query);
        parts.fragment = percent_decode_lossy(&parts.fragment);
    } else if (flags & ICU_NO_ENCODE) == 0 {
        let spaces_only = (flags & ICU_ENCODE_SPACES_ONLY) != 0;
        parts.path = encode_unsafe_url_chars(&parts.path, spaces_only);
        parts.query = encode_unsafe_url_chars(&parts.query, spaces_only);
        parts.fragment = encode_unsafe_url_chars(&parts.fragment, spaces_only);
    }

    internet_create_url(&parts, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crack_full_http_url() {
        let c = internet_crack_url(
            "HTTPS://Alice:s3cr3t@Example.COM:8443/api/v1/items?page=2&sort=asc#top",
            0,
        )
        .unwrap();
        assert_eq!(c.scheme, "https");
        assert_eq!(c.scheme_id, InternetScheme::Https);
        assert_eq!(c.user, "Alice");
        assert_eq!(c.password, "s3cr3t");
        assert_eq!(c.host, "example.com");
        assert_eq!(c.port, 8443);
        assert!(c.explicit_port);
        assert_eq!(c.path, "/api/v1/items");
        assert_eq!(c.query, "page=2&sort=asc");
        assert_eq!(c.fragment, "top");
        assert_eq!(c.extra_info(), "?page=2&sort=asc#top");
        assert_eq!(c.request_target(), "/api/v1/items?page=2&sort=asc");
    }

    #[test]
    fn crack_default_ports_and_ipv6() {
        let http = internet_crack_url("http://example.org", 0).unwrap();
        assert_eq!(http.port, 80);
        assert!(!http.explicit_port);
        assert_eq!(http.path, "/");

        let ipv6 = internet_crack_url("http://[::1]:8080/status", 0).unwrap();
        assert_eq!(ipv6.host, "::1");
        assert_eq!(ipv6.port, 8080);
        assert_eq!(ipv6.path, "/status");

        let rebuilt = internet_create_url(&ipv6, 0).unwrap();
        assert_eq!(rebuilt, "http://[::1]:8080/status");
    }

    #[test]
    fn create_url_roundtrip_and_default_port_elision() {
        let mut c = internet_crack_url("https://wisp.baby/relay?v=2", 0).unwrap();
        assert_eq!(internet_create_url(&c, 0).unwrap(), "https://wisp.baby/relay?v=2");

        c.port = 8443;
        c.explicit_port = true;
        assert_eq!(
            internet_create_url(&c, 0).unwrap(),
            "https://wisp.baby:8443/relay?v=2"
        );
    }

    #[test]
    fn combine_url_relative_paths_and_dot_segments() {
        let base = "https://example.com/a/b/c/page.html?old=1#h";
        assert_eq!(
            internet_combine_url(base, "../d/./file.txt", 0).unwrap(),
            "https://example.com/a/b/d/file.txt"
        );
        assert_eq!(
            internet_combine_url(base, "../../d/./file.txt", 0).unwrap(),
            "https://example.com/a/d/file.txt"
        );
        assert_eq!(
            internet_combine_url(base, "/root/only", 0).unwrap(),
            "https://example.com/root/only"
        );
        assert_eq!(
            internet_combine_url(base, "//cdn.example.net/app.js", 0).unwrap(),
            "https://cdn.example.net/app.js"
        );
        assert_eq!(
            internet_combine_url(base, "?new=2", 0).unwrap(),
            "https://example.com/a/b/c/page.html?new=2"
        );
        assert_eq!(
            internet_combine_url(base, "#section2", 0).unwrap(),
            "https://example.com/a/b/c/page.html?old=1#section2"
        );
        assert_eq!(
            internet_combine_url(base, "http://other.test/x", 0).unwrap(),
            "http://other.test/x"
        );
    }

    #[test]
    fn canonicalize_and_percent_encoding() {
        let canon = internet_canonicalize_url("HTTP://HOST.Example:80/a/b/../c/hello world", 0)
            .unwrap();
        assert_eq!(canon, "http://host.example/a/c/hello%20world");

        let no_enc = internet_canonicalize_url("http://host/a b", ICU_NO_ENCODE).unwrap();
        assert_eq!(no_enc, "http://host/a b");

        let enc = percent_encode("a/b c+d?", true);
        assert_eq!(enc, "a%2Fb%20c%2Bd%3F");
        assert_eq!(percent_decode(&enc).unwrap(), "a/b c+d?");
        assert!(percent_decode("bad%2").is_err());
    }

    #[test]
    fn invalid_urls_return_errors() {
        assert!(internet_crack_url("", 0).is_err());
        assert!(internet_crack_url("not-a-url", 0).is_err());
        assert!(internet_crack_url("http://:80/path", 0).is_err());
        assert!(internet_crack_url("http://example.com:99999/", 0).is_err());
        assert!(internet_crack_url("http://[::1/path", 0).is_err());
    }
}
