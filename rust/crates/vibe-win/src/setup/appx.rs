//! UWP/Appx `AppxManifest.xml` parser, `AppPackageManager`, and Windows `PrefixManager`.
//!
//! Includes a lightweight zero-dependency XML parser for `AppxManifest.xml`, package
//! lifecycle and launch entry-point resolution (`AppPackageManager`), and Windows
//! directory layout, environment variable, and drive letter mapping (`PrefixManager`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use super::{SetupError, SetupResult};

// ---------------------------------------------------------------------------
// Lightweight zero-dependency XML parser

/// Minimal XML DOM node produced by [`parse_xml`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlNode {
    pub tag: String,
    pub attributes: Vec<(String, String)>,
    pub text: String,
    pub children: Vec<XmlNode>,
}

impl XmlNode {
    /// Tag name stripped of any namespace prefix (e.g. `uap:VisualElements` -> `VisualElements`).
    pub fn local_name(&self) -> &str {
        self.tag
            .rsplit_once(':')
            .map(|(_, local)| local)
            .unwrap_or(&self.tag)
    }

    /// Namespace prefix if present (e.g. `rescap:Capability` -> `Some("rescap")`).
    pub fn prefix(&self) -> Option<&str> {
        self.tag.split_once(':').map(|(p, _)| p)
    }

    /// Case-insensitive attribute lookup (matches full name or local name).
    pub fn attr(&self, name: &str) -> Option<&str> {
        for (k, v) in &self.attributes {
            let local = k.rsplit_once(':').map(|(_, l)| l).unwrap_or(k);
            if k.eq_ignore_ascii_case(name) || local.eq_ignore_ascii_case(name) {
                return Some(v.as_str());
            }
        }
        None
    }

    /// Find the first direct child whose local name matches `name` (case-insensitive).
    pub fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children
            .iter()
            .find(|c| c.local_name().eq_ignore_ascii_case(name))
    }

    /// Iterate all direct children whose local name matches `name` (case-insensitive).
    pub fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children
            .iter()
            .filter(move |c| c.local_name().eq_ignore_ascii_case(name))
    }

    /// Collect all descendant nodes (including `self`) matching `name` (case-insensitive).
    pub fn descendants_named<'a>(&'a self, name: &str) -> Vec<&'a XmlNode> {
        let mut out = Vec::new();
        let mut stack = vec![self];
        while let Some(node) = stack.pop() {
            if node.local_name().eq_ignore_ascii_case(name) {
                out.push(node);
            }
            for child in node.children.iter().rev() {
                stack.push(child);
            }
        }
        out
    }
}

/// Parse an XML document into its root [`XmlNode`].
pub fn parse_xml(input: &str) -> SetupResult<XmlNode> {
    let trimmed = input.strip_prefix('\u{FEFF}').unwrap_or(input);
    let mut parser = XmlParser::new(trimmed);
    parser.skip_prolog()?;
    parser.parse_element()
}

struct XmlParser<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> XmlParser<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn skip_prolog(&mut self) -> SetupResult<()> {
        loop {
            self.skip_ws();
            if self.rest().starts_with("<?") {
                let end = self.rest().find("?>").ok_or_else(|| {
                    SetupError::InvalidFormat("unterminated XML processing instruction".to_string())
                })?;
                self.pos += end + 2;
            } else if self.rest().starts_with("<!--") {
                let end = self.rest().find("-->").ok_or_else(|| {
                    SetupError::InvalidFormat("unterminated XML comment".to_string())
                })?;
                self.pos += end + 3;
            } else if self.rest().starts_with("<!DOCTYPE") {
                let end = self.rest().find('>').ok_or_else(|| {
                    SetupError::InvalidFormat("unterminated DOCTYPE".to_string())
                })?;
                self.pos += end + 1;
            } else {
                break;
            }
        }
        Ok(())
    }

    fn parse_name(&mut self) -> SetupResult<String> {
        let start = self.pos;
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.' | ':') {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err(SetupError::InvalidFormat(format!(
                "expected XML name at byte {}",
                self.pos
            )));
        }
        Ok(self.src[start..self.pos].to_string())
    }

    fn parse_attr_value(&mut self) -> SetupResult<String> {
        self.skip_ws();
        let quote = self
            .rest()
            .chars()
            .next()
            .filter(|&c| c == '"' || c == '\'')
            .ok_or_else(|| {
                SetupError::InvalidFormat(format!("expected quoted attribute at byte {}", self.pos))
            })?;
        self.pos += 1;
        let start = self.pos;
        let rel_end = self.rest().find(quote).ok_or_else(|| {
            SetupError::InvalidFormat("unterminated XML attribute value".to_string())
        })?;
        let raw = &self.src[start..start + rel_end];
        self.pos += rel_end + 1;
        Ok(decode_xml_entities(raw))
    }

    fn parse_element(&mut self) -> SetupResult<XmlNode> {
        self.skip_ws();
        if !self.rest().starts_with('<') {
            return Err(SetupError::InvalidFormat(format!(
                "expected '<' at byte {}",
                self.pos
            )));
        }
        self.pos += 1;
        let tag = self.parse_name()?;
        let mut attributes = Vec::new();

        loop {
            self.skip_ws();
            if self.rest().starts_with("/>") {
                self.pos += 2;
                return Ok(XmlNode {
                    tag,
                    attributes,
                    text: String::new(),
                    children: Vec::new(),
                });
            }
            if self.rest().starts_with('>') {
                self.pos += 1;
                break;
            }
            let attr_name = self.parse_name()?;
            self.skip_ws();
            if !self.rest().starts_with('=') {
                return Err(SetupError::InvalidFormat(format!(
                    "expected '=' after attribute '{attr_name}'"
                )));
            }
            self.pos += 1;
            let attr_val = self.parse_attr_value()?;
            attributes.push((attr_name, attr_val));
        }

        let mut text = String::new();
        let mut children = Vec::new();

        loop {
            if self.rest().is_empty() {
                return Err(SetupError::InvalidFormat(format!(
                    "unclosed XML element <{tag}>"
                )));
            }
            if self.rest().starts_with("<!--") {
                let end = self.rest().find("-->").ok_or_else(|| {
                    SetupError::InvalidFormat("unterminated XML comment".to_string())
                })?;
                self.pos += end + 3;
                continue;
            }
            if self.rest().starts_with("<![CDATA[") {
                self.pos += 9;
                let end = self.rest().find("]]>").ok_or_else(|| {
                    SetupError::InvalidFormat("unterminated CDATA section".to_string())
                })?;
                text.push_str(&self.rest()[..end]);
                self.pos += end + 3;
                continue;
            }
            if self.rest().starts_with("</") {
                self.pos += 2;
                let close_tag = self.parse_name()?;
                self.skip_ws();
                if !self.rest().starts_with('>') {
                    return Err(SetupError::InvalidFormat(format!(
                        "expected '>' in closing tag </{close_tag}>"
                    )));
                }
                self.pos += 1;
                if close_tag != tag {
                    return Err(SetupError::InvalidFormat(format!(
                        "mismatched closing tag </{close_tag}> for <{tag}>"
                    )));
                }
                break;
            }
            if self.rest().starts_with('<') {
                children.push(self.parse_element()?);
            } else {
                let next_lt = self.rest().find('<').unwrap_or(self.rest().len());
                let raw = &self.rest()[..next_lt];
                text.push_str(&decode_xml_entities(raw));
                self.pos += next_lt;
            }
        }

        Ok(XmlNode {
            tag,
            attributes,
            text: text.trim().to_string(),
            children,
        })
    }
}

fn decode_xml_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            match entity {
                "amp" => out.push('&'),
                "lt" => out.push('<'),
                "gt" => out.push('>'),
                "quot" => out.push('"'),
                "apos" => out.push('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    if let Some(ch) = u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                    {
                        out.push(ch);
                    }
                }
                _ if entity.starts_with('#') => {
                    if let Some(ch) = entity[1..].parse::<u32>().ok().and_then(char::from_u32) {
                        out.push(ch);
                    }
                }
                _ => {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

// ---------------------------------------------------------------------------
// UWP / Appx Manifest

/// Four-part Appx package version (`Major.Minor.Build.Revision`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct PackageVersion {
    pub major: u16,
    pub minor: u16,
    pub build: u16,
    pub revision: u16,
}

impl PackageVersion {
    pub const fn new(major: u16, minor: u16, build: u16, revision: u16) -> Self {
        Self {
            major,
            minor,
            build,
            revision,
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        let mut parts = s.trim().split('.');
        let major = parts.next()?.parse::<u16>().ok()?;
        let minor = parts.next()?.parse::<u16>().ok()?;
        let build = parts.next().unwrap_or("0").parse::<u16>().ok()?;
        let revision = parts.next().unwrap_or("0").parse::<u16>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            build,
            revision,
        })
    }
}

impl fmt::Display for PackageVersion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}.{}.{}.{}",
            self.major, self.minor, self.build, self.revision
        )
    }
}

/// `<Identity>` element from `AppxManifest.xml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppxIdentity {
    pub name: String,
    pub publisher: String,
    pub version: PackageVersion,
    pub processor_architecture: String,
    pub resource_id: Option<String>,
    pub publisher_id: String,
}

impl AppxIdentity {
    /// `<Name>_<PublisherId>`
    pub fn family_name(&self) -> String {
        format!("{}_{}", self.name, self.publisher_id)
    }

    /// `<Name>_<Version>_<Arch>_<ResourceId>_<PublisherId>`
    pub fn full_name(&self) -> String {
        let res = self.resource_id.as_deref().unwrap_or("");
        format!(
            "{}_{}_{}_{}_{}",
            self.name, self.version, self.processor_architecture, res, self.publisher_id
        )
    }
}

/// `<Properties>` element from `AppxManifest.xml`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AppxProperties {
    pub display_name: String,
    pub publisher_display_name: String,
    pub logo: String,
    pub description: Option<String>,
    pub framework: bool,
}

/// Visual metadata inside `<Application>`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AppxVisualElements {
    pub display_name: String,
    pub description: Option<String>,
    pub square_150x150_logo: Option<String>,
    pub square_44x44_logo: Option<String>,
    pub background_color: Option<String>,
}

/// `<Application>` entry inside `<Applications>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppxApplication {
    pub id: String,
    pub executable: Option<String>,
    pub entry_point: Option<String>,
    pub visual_elements: Option<AppxVisualElements>,
    pub protocols: Vec<String>,
    pub file_type_associations: Vec<String>,
}

/// Kind of capability declared in `<Capabilities>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CapabilityKind {
    Standard,
    Restricted,
    Device,
}

/// Capability entry declared in `<Capabilities>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppxCapability {
    pub kind: CapabilityKind,
    pub name: String,
}

/// Package dependency entry declared in `<Dependencies>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppxDependency {
    pub name: String,
    pub publisher: Option<String>,
    pub min_version: Option<PackageVersion>,
}

/// Parsed UWP / MSIX `AppxManifest.xml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppxManifest {
    pub identity: AppxIdentity,
    pub properties: AppxProperties,
    pub applications: Vec<AppxApplication>,
    pub capabilities: Vec<AppxCapability>,
    pub dependencies: Vec<AppxDependency>,
}

impl AppxManifest {
    /// Parse an `AppxManifest.xml` string.
    pub fn parse(xml: &str) -> SetupResult<Self> {
        let root = parse_xml(xml)?;
        if !root.local_name().eq_ignore_ascii_case("Package") {
            return Err(SetupError::InvalidFormat(format!(
                "expected <Package> root element, got <{}>",
                root.tag
            )));
        }

        let id_node = root
            .child("Identity")
            .ok_or_else(|| SetupError::InvalidFormat("missing <Identity> element".to_string()))?;
        let name = id_node
            .attr("Name")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| SetupError::InvalidFormat("missing Identity Name".to_string()))?
            .to_string();
        let publisher = id_node
            .attr("Publisher")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| SetupError::InvalidFormat("missing Identity Publisher".to_string()))?
            .to_string();
        let version_str = id_node.attr("Version").unwrap_or("1.0.0.0");
        let version = PackageVersion::parse(version_str).ok_or_else(|| {
            SetupError::InvalidFormat(format!("invalid Identity Version '{version_str}'"))
        })?;
        let processor_architecture = id_node
            .attr("ProcessorArchitecture")
            .unwrap_or("neutral")
            .to_string();
        let resource_id = id_node
            .attr("ResourceId")
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let publisher_id = id_node
            .attr("PublisherId")
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| compute_publisher_id(&publisher));

        let identity = AppxIdentity {
            name,
            publisher,
            version,
            processor_architecture,
            resource_id,
            publisher_id,
        };

        let properties = if let Some(props) = root.child("Properties") {
            AppxProperties {
                display_name: props
                    .child("DisplayName")
                    .map(|n| n.text.clone())
                    .unwrap_or_default(),
                publisher_display_name: props
                    .child("PublisherDisplayName")
                    .map(|n| n.text.clone())
                    .unwrap_or_default(),
                logo: props
                    .child("Logo")
                    .map(|n| n.text.clone())
                    .unwrap_or_default(),
                description: props
                    .child("Description")
                    .map(|n| n.text.clone())
                    .filter(|s| !s.is_empty()),
                framework: props
                    .child("Framework")
                    .is_some_and(|n| n.text.eq_ignore_ascii_case("true")),
            }
        } else {
            AppxProperties::default()
        };

        let mut applications = Vec::new();
        if let Some(apps_node) = root.child("Applications") {
            for app_node in apps_node.children_named("Application") {
                let id = app_node.attr("Id").unwrap_or("App").to_string();
                let executable = app_node.attr("Executable").map(ToString::to_string);
                let entry_point = app_node.attr("EntryPoint").map(ToString::to_string);
                let visual_elements = app_node.child("VisualElements").map(|ve| AppxVisualElements {
                    display_name: ve.attr("DisplayName").unwrap_or("").to_string(),
                    description: ve.attr("Description").map(ToString::to_string),
                    square_150x150_logo: ve.attr("Square150x150Logo").map(ToString::to_string),
                    square_44x44_logo: ve.attr("Square44x44Logo").map(ToString::to_string),
                    background_color: ve.attr("BackgroundColor").map(ToString::to_string),
                });
                let mut protocols = Vec::new();
                for proto in app_node.descendants_named("Protocol") {
                    if let Some(scheme) = proto.attr("Name") {
                        protocols.push(scheme.to_ascii_lowercase());
                    }
                }
                let mut file_type_associations = Vec::new();
                for ft in app_node.descendants_named("FileType") {
                    if !ft.text.is_empty() {
                        file_type_associations.push(ft.text.to_ascii_lowercase());
                    }
                }
                applications.push(AppxApplication {
                    id,
                    executable,
                    entry_point,
                    visual_elements,
                    protocols,
                    file_type_associations,
                });
            }
        }

        let mut capabilities = Vec::new();
        if let Some(caps_node) = root.child("Capabilities") {
            for cap in &caps_node.children {
                let Some(cap_name) = cap.attr("Name") else {
                    continue;
                };
                let local = cap.local_name();
                let kind = if local.eq_ignore_ascii_case("DeviceCapability") {
                    CapabilityKind::Device
                } else if cap
                    .prefix()
                    .is_some_and(|p| p.eq_ignore_ascii_case("rescap"))
                {
                    CapabilityKind::Restricted
                } else {
                    CapabilityKind::Standard
                };
                capabilities.push(AppxCapability {
                    kind,
                    name: cap_name.to_string(),
                });
            }
        }

        let mut dependencies = Vec::new();
        if let Some(deps_node) = root.child("Dependencies") {
            for dep in deps_node.children_named("PackageDependency") {
                if let Some(dep_name) = dep.attr("Name") {
                    dependencies.push(AppxDependency {
                        name: dep_name.to_string(),
                        publisher: dep.attr("Publisher").map(ToString::to_string),
                        min_version: dep.attr("MinVersion").and_then(PackageVersion::parse),
                    });
                }
            }
        }

        Ok(Self {
            identity,
            properties,
            applications,
            capabilities,
            dependencies,
        })
    }
}

/// Compute a deterministic 13-character lowercase base32 publisher ID from a publisher DN.
fn compute_publisher_id(publisher: &str) -> String {
    // FNV-1a 64-bit hash encoded into Crockford-like 13-char Appx publisher alphabet.
    const ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for unit in publisher.encode_utf16() {
        for b in unit.to_le_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    let mut out = String::with_capacity(13);
    let mut v = hash;
    for _ in 0..13 {
        out.push(ALPHABET[(v & 0x1F) as usize] as char);
        v = v.rotate_right(5) ^ 0x9e37_79b9_7f4a_7c15;
    }
    out
}

// ---------------------------------------------------------------------------
// AppPackageManager

/// Installed Appx/UWP package record tracked by [`AppPackageManager`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledPackage {
    pub manifest: AppxManifest,
    pub install_location: String,
    pub app_data_root: String,
    pub registered_aumids: Vec<String>,
}

/// Resolved launch target for an installed package application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchEntryPoint {
    pub package_full_name: String,
    pub package_family_name: String,
    pub app_id: String,
    pub aumid: String,
    pub executable_path: String,
    pub entry_point: Option<String>,
    pub working_dir: String,
}

/// Manages installed UWP/Appx packages, queries, and launch entry-point resolution.
#[derive(Debug, Clone)]
pub struct AppPackageManager {
    windows_apps_root: String,
    packages_data_root: String,
    packages: BTreeMap<String, InstalledPackage>,
}

impl Default for AppPackageManager {
    fn default() -> Self {
        Self::new("C:\\Program Files\\WindowsApps", "C:\\Users\\vibeOS\\AppData\\Local\\Packages")
    }
}

impl AppPackageManager {
    pub fn new(
        windows_apps_root: impl Into<String>,
        packages_data_root: impl Into<String>,
    ) -> Self {
        Self {
            windows_apps_root: windows_apps_root.into(),
            packages_data_root: packages_data_root.into(),
            packages: BTreeMap::new(),
        }
    }

    /// Parse `AppxManifest.xml` and install the package.
    pub fn install_from_manifest(
        &mut self,
        xml: &str,
        install_root: Option<&str>,
    ) -> SetupResult<&InstalledPackage> {
        let manifest = AppxManifest::parse(xml)?;
        self.install_package(manifest, install_root)
    }

    /// Install a parsed [`AppxManifest`].
    pub fn install_package(
        &mut self,
        manifest: AppxManifest,
        install_root: Option<&str>,
    ) -> SetupResult<&InstalledPackage> {
        let full_name = manifest.identity.full_name();
        let key = full_name.to_ascii_lowercase();
        if self.packages.contains_key(&key) {
            return Err(SetupError::PackageAlreadyInstalled(full_name));
        }
        let family_name = manifest.identity.family_name();
        let install_location = install_root
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("{}\\{}", self.windows_apps_root, full_name));
        let app_data_root = format!("{}\\{}", self.packages_data_root, family_name);
        let registered_aumids = manifest
            .applications
            .iter()
            .map(|a| format!("{family_name}!{}", a.id))
            .collect();

        self.packages.insert(
            key.clone(),
            InstalledPackage {
                manifest,
                install_location,
                app_data_root,
                registered_aumids,
            },
        );
        Ok(self.packages.get(&key).unwrap())
    }

    /// Uninstall a package by full name, family name, or identity name (case-insensitive).
    pub fn uninstall(&mut self, name_or_full_name: &str) -> SetupResult<InstalledPackage> {
        let key = self
            .find_key(name_or_full_name)
            .ok_or_else(|| SetupError::PackageNotFound(name_or_full_name.to_string()))?;
        Ok(self.packages.remove(&key).unwrap())
    }

    /// Query an installed package by full name, family name, or identity name (case-insensitive).
    pub fn query_by_name(&self, name: &str) -> Option<&InstalledPackage> {
        let key = self.find_key(name)?;
        self.packages.get(&key)
    }

    /// List all installed packages.
    pub fn list_packages(&self) -> Vec<&InstalledPackage> {
        self.packages.values().collect()
    }

    /// Resolve a launch entry point from an AUMID (`FamilyName!AppId`), full name,
    /// family name, or package identity name.
    pub fn resolve_launch_entry_point(&self, target: &str) -> SetupResult<LaunchEntryPoint> {
        let (pkg_query, app_id_filter) = match target.split_once('!') {
            Some((fam, app_id)) => (fam, Some(app_id)),
            None => (target, None),
        };
        let pkg = self
            .query_by_name(pkg_query)
            .ok_or_else(|| SetupError::PackageNotFound(target.to_string()))?;
        let app = if let Some(wanted_id) = app_id_filter {
            pkg.manifest
                .applications
                .iter()
                .find(|a| a.id.eq_ignore_ascii_case(wanted_id))
                .ok_or_else(|| SetupError::PackageNotFound(target.to_string()))?
        } else {
            pkg.manifest
                .applications
                .first()
                .ok_or_else(|| SetupError::InvalidFormat("package has no applications".to_string()))?
        };
        Ok(build_launch_entry(pkg, app))
    }

    /// Find all launch entry points registered for a URI protocol scheme (e.g. `"ms-calculator"`).
    pub fn find_by_protocol(&self, scheme: &str) -> Vec<LaunchEntryPoint> {
        let target = scheme.trim().trim_end_matches(':').to_ascii_lowercase();
        let mut out = Vec::new();
        for pkg in self.packages.values() {
            for app in &pkg.manifest.applications {
                if app.protocols.iter().any(|p| p == &target) {
                    out.push(build_launch_entry(pkg, app));
                }
            }
        }
        out
    }

    /// Find all launch entry points registered for a file extension (e.g. `".txt"` or `"txt"`).
    pub fn find_by_file_extension(&self, ext: &str) -> Vec<LaunchEntryPoint> {
        let trimmed = ext.trim().to_ascii_lowercase();
        let dotted = if trimmed.starts_with('.') {
            trimmed
        } else {
            format!(".{trimmed}")
        };
        let mut out = Vec::new();
        for pkg in self.packages.values() {
            for app in &pkg.manifest.applications {
                if app.file_type_associations.iter().any(|f| f == &dotted) {
                    out.push(build_launch_entry(pkg, app));
                }
            }
        }
        out
    }

    fn find_key(&self, query: &str) -> Option<String> {
        let q = query.trim().to_ascii_lowercase();
        if self.packages.contains_key(&q) {
            return Some(q);
        }
        for (k, pkg) in &self.packages {
            if pkg.manifest.identity.family_name().eq_ignore_ascii_case(&q)
                || pkg.manifest.identity.name.eq_ignore_ascii_case(&q)
            {
                return Some(k.clone());
            }
        }
        None
    }
}

fn build_launch_entry(pkg: &InstalledPackage, app: &AppxApplication) -> LaunchEntryPoint {
    let full_name = pkg.manifest.identity.full_name();
    let family_name = pkg.manifest.identity.family_name();
    let aumid = format!("{family_name}!{}", app.id);
    let exe_rel = app
        .executable
        .as_deref()
        .unwrap_or("App.exe")
        .replace('/', "\\");
    let executable_path = format!(
        "{}\\{}",
        pkg.install_location.trim_end_matches('\\'),
        exe_rel.trim_start_matches('\\')
    );
    LaunchEntryPoint {
        package_full_name: full_name,
        package_family_name: family_name,
        app_id: app.id.clone(),
        aumid,
        executable_path,
        entry_point: app.entry_point.clone(),
        working_dir: pkg.install_location.clone(),
    }
}

// ---------------------------------------------------------------------------
// PrefixManager (Windows directory layout, environment & drive letter mapping)

/// OS family determining the provisioned Windows directory skeleton and environment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrefixOsFamily {
    Dos,
    Win16,
    Win9x,
    WinNt,
}

impl PrefixOsFamily {
    pub fn from_os_id(os_id: &str) -> Self {
        match os_id.trim().to_ascii_lowercase().as_str() {
            "msdos" | "drdos9" | "freedos" | "dos" => Self::Dos,
            "win2" | "win30" | "win31" | "win311" => Self::Win16,
            "win95" | "win98" | "winme" => Self::Win9x,
            _ => Self::WinNt,
        }
    }
}

/// Manages a Windows prefix directory layout (`C:\Windows\System32`, `Program Files`, `Users`),
/// environment variables, and DOS drive letter to POSIX path mappings.
#[derive(Debug, Clone)]
pub struct PrefixManager {
    os_id: String,
    family: PrefixOsFamily,
    prefix_root: String,
    username: String,
    drives: BTreeMap<char, String>,
    env: BTreeMap<String, String>,
    directories: BTreeSet<String>,
}

impl PrefixManager {
    /// Provision a new Windows prefix for `os_id` rooted at `prefix_root`.
    pub fn new(os_id: impl Into<String>, prefix_root: impl Into<String>) -> Self {
        Self::with_username(os_id, prefix_root, "vibeOS")
    }

    /// Provision a new Windows prefix with a custom user profile name.
    pub fn with_username(
        os_id: impl Into<String>,
        prefix_root: impl Into<String>,
        username: impl Into<String>,
    ) -> Self {
        let os_id = sanitize_os_id(&os_id.into());
        let family = PrefixOsFamily::from_os_id(&os_id);
        let prefix_root = normalize_posix(&prefix_root.into());
        let username = username.into();

        let mut mgr = Self {
            os_id,
            family,
            prefix_root: prefix_root.clone(),
            username,
            drives: BTreeMap::new(),
            env: BTreeMap::new(),
            directories: BTreeSet::new(),
        };

        let drive_c = format!("{prefix_root}/drive_c");
        mgr.drives.insert('C', drive_c);
        mgr.drives.insert('Z', "/".to_string());

        mgr.seed_skeleton_directories();
        mgr.seed_default_env();
        mgr
    }

    pub fn os_id(&self) -> &str {
        &self.os_id
    }

    pub const fn family(&self) -> PrefixOsFamily {
        self.family
    }

    pub fn prefix_root(&self) -> &str {
        &self.prefix_root
    }

    pub fn username(&self) -> &str {
        &self.username
    }

    /// Mount or remap a drive letter (A-Z) to a POSIX root directory.
    pub fn mount_drive(&mut self, letter: char, posix_root: &str) -> SetupResult<()> {
        let upper = letter.to_ascii_uppercase();
        if !upper.is_ascii_uppercase() {
            return Err(SetupError::InvalidParameter(format!(
                "invalid drive letter '{letter}'"
            )));
        }
        self.drives.insert(upper, normalize_posix(posix_root));
        Ok(())
    }

    /// Unmount a drive letter. Returns `true` if the drive existed.
    pub fn unmount_drive(&mut self, letter: char) -> bool {
        self.drives.remove(&letter.to_ascii_uppercase()).is_some()
    }

    /// Inspect all configured drive letter mappings.
    pub fn drives(&self) -> &BTreeMap<char, String> {
        &self.drives
    }

    /// Translate a Windows path (e.g. `C:\Windows\System32\cmd.exe`) into a POSIX path
    /// using the mounted drive map.
    pub fn windows_to_posix(&self, win_path: &str) -> Option<String> {
        let trimmed = win_path.trim();
        let bytes = trimmed.as_bytes();
        if bytes.len() < 2 || bytes[1] != b':' {
            return None;
        }
        let letter = (bytes[0] as char).to_ascii_uppercase();
        let root = self.drives.get(&letter)?;
        let rest = &trimmed[2..];
        let joined = if rest.is_empty() || rest == "\\" || rest == "/" {
            root.clone()
        } else {
            let rel = rest.replace('\\', "/");
            format!("{}/{}", root.trim_end_matches('/'), rel.trim_start_matches('/'))
        };
        Some(normalize_posix(&joined))
    }

    /// Translate a POSIX path into a Windows drive path, choosing the longest matching drive root.
    pub fn posix_to_windows(&self, posix_path: &str) -> Option<String> {
        let norm = normalize_posix(posix_path);
        let mut best: Option<(char, usize, String)> = None;

        for (&letter, root) in &self.drives {
            let root_norm = normalize_posix(root);
            if norm == root_norm {
                let candidate = format!("{letter}:\\");
                if best.as_ref().is_none_or(|b| root_norm.len() > b.1) {
                    best = Some((letter, root_norm.len(), candidate));
                }
            } else if root_norm == "/" {
                let rel = norm.trim_start_matches('/').replace('/', "\\");
                let candidate = format!("{letter}:\\{rel}");
                if best.as_ref().is_none_or(|b| root_norm.len() > b.1) {
                    best = Some((letter, root_norm.len(), candidate));
                }
            } else if let Some(suffix) = norm.strip_prefix(&format!("{root_norm}/")) {
                let rel = suffix.replace('/', "\\");
                let candidate = format!("{letter}:\\{rel}");
                if best.as_ref().is_none_or(|b| root_norm.len() > b.1) {
                    best = Some((letter, root_norm.len(), candidate));
                }
            }
        }
        best.map(|(_, _, path)| path)
    }

    /// Set an environment variable (case-insensitive key replacement).
    pub fn set_env(&mut self, key: impl Into<String>, value: impl Into<String>) {
        let key_str = key.into();
        if let Some(existing) = self
            .env
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&key_str))
            .cloned()
        {
            self.env.remove(&existing);
        }
        self.env.insert(key_str, value.into());
    }

    /// Read an environment variable (case-insensitive).
    pub fn get_env(&self, key: &str) -> Option<&str> {
        self.env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    /// Remove an environment variable (case-insensitive).
    pub fn remove_env(&mut self, key: &str) -> bool {
        if let Some(existing) = self
            .env
            .keys()
            .find(|k| k.eq_ignore_ascii_case(key))
            .cloned()
        {
            self.env.remove(&existing);
            true
        } else {
            false
        }
    }

    /// Expand `%VAR%` references using this prefix's environment (case-insensitive).
    pub fn expand_env(&self, input: &str) -> String {
        if !input.contains('%') {
            return input.to_string();
        }
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let var = &input[i + 1..i + 1 + rel_end];
                    if var.is_empty() {
                        out.push('%');
                    } else if let Some(val) = self.get_env(var) {
                        out.push_str(val);
                    } else {
                        out.push('%');
                        out.push_str(var);
                        out.push('%');
                    }
                    i += rel_end + 2;
                    continue;
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    /// Ensure a directory (and all parent directories) exists in the prefix layout.
    pub fn ensure_directory(&mut self, path: &str) {
        let posix = self
            .windows_to_posix(path)
            .unwrap_or_else(|| normalize_posix(path));
        let mut cur = String::new();
        for seg in posix.split('/').filter(|s| !s.is_empty()) {
            cur.push('/');
            cur.push_str(seg);
            self.directories.insert(cur.clone());
        }
    }

    /// Check whether a directory exists in the provisioned layout (case-insensitive).
    pub fn has_directory(&self, path: &str) -> bool {
        let posix = self
            .windows_to_posix(path)
            .unwrap_or_else(|| normalize_posix(path));
        self.directories
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&posix))
    }

    /// All provisioned directory paths (POSIX form).
    pub fn directories(&self) -> &BTreeSet<String> {
        &self.directories
    }

    pub fn windows_dir(&self) -> String {
        self.get_env("WINDIR")
            .unwrap_or("C:\\Windows")
            .to_string()
    }

    pub fn system_dir(&self) -> String {
        match self.family {
            PrefixOsFamily::Dos => "C:\\DOS".to_string(),
            PrefixOsFamily::Win16 | PrefixOsFamily::Win9x => "C:\\WINDOWS\\SYSTEM".to_string(),
            PrefixOsFamily::WinNt => "C:\\Windows\\System32".to_string(),
        }
    }

    pub fn program_files_dir(&self) -> String {
        self.get_env("ProgramFiles")
            .unwrap_or("C:\\Program Files")
            .to_string()
    }

    pub fn user_profile_dir(&self) -> String {
        self.get_env("USERPROFILE")
            .unwrap_or("C:\\Users\\vibeOS")
            .to_string()
    }

    fn seed_skeleton_directories(&mut self) {
        let rel_dirs: Vec<String> = match self.family {
            PrefixOsFamily::Dos => vec![
                "drive_c",
                "drive_c/DOS",
                "drive_c/FDOS",
                "drive_c/FDOS/BIN",
                "drive_c/TEMP",
                "drive_c/GAMES",
                "drive_c/UTILS",
                "hives",
                "dosdevices",
            ]
            .into_iter()
            .map(ToString::to_string)
            .collect(),
            PrefixOsFamily::Win16 => vec![
                "drive_c",
                "drive_c/WINDOWS",
                "drive_c/WINDOWS/SYSTEM",
                "drive_c/DOS",
                "drive_c/TEMP",
                "hives",
                "dosdevices",
            ]
            .into_iter()
            .map(ToString::to_string)
            .collect(),
            PrefixOsFamily::Win9x => vec![
                "drive_c",
                "drive_c/WINDOWS",
                "drive_c/WINDOWS/SYSTEM",
                "drive_c/WINDOWS/SYSTEM32",
                "drive_c/WINDOWS/FONTS",
                "drive_c/WINDOWS/TEMP",
                "drive_c/Program Files",
                "hives",
                "dosdevices",
            ]
            .into_iter()
            .map(ToString::to_string)
            .collect(),
            PrefixOsFamily::WinNt => {
                let u = self.username.clone();
                vec![
                    "drive_c".to_string(),
                    "drive_c/Windows".to_string(),
                    "drive_c/Windows/System32".to_string(),
                    "drive_c/Windows/SysWOW64".to_string(),
                    "drive_c/Windows/Fonts".to_string(),
                    "drive_c/Windows/Temp".to_string(),
                    "drive_c/Program Files".to_string(),
                    "drive_c/Program Files (x86)".to_string(),
                    "drive_c/ProgramData".to_string(),
                    "drive_c/Users".to_string(),
                    format!("drive_c/Users/{u}"),
                    format!("drive_c/Users/{u}/Desktop"),
                    format!("drive_c/Users/{u}/Documents"),
                    format!("drive_c/Users/{u}/Downloads"),
                    format!("drive_c/Users/{u}/AppData"),
                    format!("drive_c/Users/{u}/AppData/Local"),
                    format!("drive_c/Users/{u}/AppData/Local/Temp"),
                    format!("drive_c/Users/{u}/AppData/Roaming"),
                    "hives".to_string(),
                    "dosdevices".to_string(),
                ]
            }
        };

        for rel in rel_dirs {
            let full = format!("{}/{}", self.prefix_root, rel);
            self.ensure_directory(&full);
        }
    }

    fn seed_default_env(&mut self) {
        self.set_env("SystemDrive", "C:");
        self.set_env("USERNAME", self.username.clone());
        self.set_env("COMPUTERNAME", "VIBEOS");

        match self.family {
            PrefixOsFamily::Dos => {
                self.set_env("COMSPEC", "C:\\DOS\\COMMAND.COM");
                self.set_env("PATH", "C:\\DOS;C:\\FDOS\\BIN;C:\\UTILS");
                self.set_env("TEMP", "C:\\TEMP");
                self.set_env("TMP", "C:\\TEMP");
            }
            PrefixOsFamily::Win16 | PrefixOsFamily::Win9x => {
                self.set_env("WINDIR", "C:\\WINDOWS");
                self.set_env("SystemRoot", "C:\\WINDOWS");
                self.set_env("COMSPEC", "C:\\WINDOWS\\COMMAND.COM");
                self.set_env("PATH", "C:\\WINDOWS;C:\\WINDOWS\\SYSTEM;C:\\DOS");
                self.set_env("TEMP", "C:\\WINDOWS\\TEMP");
                self.set_env("TMP", "C:\\WINDOWS\\TEMP");
                if self.family == PrefixOsFamily::Win9x {
                    self.set_env("ProgramFiles", "C:\\Program Files");
                }
            }
            PrefixOsFamily::WinNt => {
                let profile = format!("C:\\Users\\{}", self.username);
                self.set_env("OS", "Windows_NT");
                self.set_env("WINDIR", "C:\\Windows");
                self.set_env("SystemRoot", "C:\\Windows");
                self.set_env("COMSPEC", "C:\\Windows\\System32\\cmd.exe");
                self.set_env("ProgramFiles", "C:\\Program Files");
                self.set_env("ProgramFiles(x86)", "C:\\Program Files (x86)");
                self.set_env("ProgramData", "C:\\ProgramData");
                self.set_env("USERPROFILE", profile.clone());
                self.set_env("APPDATA", format!("{profile}\\AppData\\Roaming"));
                self.set_env("LOCALAPPDATA", format!("{profile}\\AppData\\Local"));
                self.set_env("TEMP", format!("{profile}\\AppData\\Local\\Temp"));
                self.set_env("TMP", format!("{profile}\\AppData\\Local\\Temp"));
                self.set_env(
                    "PATH",
                    "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem",
                );
            }
        }
    }
}

fn sanitize_os_id(os_id: &str) -> String {
    let cleaned: String = os_id
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if cleaned.is_empty() {
        "win11".to_string()
    } else {
        cleaned
    }
}

fn normalize_posix(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let replaced = path.replace('\\', "/");
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    format!("/{}", parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_MANIFEST: &str = r##"<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities">
  <!-- Sample UWP Calculator manifest -->
  <Identity Name="Microsoft.WindowsCalculator"
            Publisher="CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US"
            Version="10.2103.8.0"
            ProcessorArchitecture="x64"
            PublisherId="8wekyb3d8bbwe" />
  <Properties>
    <DisplayName>Windows Calculator &amp; Converter</DisplayName>
    <PublisherDisplayName>Microsoft Corporation</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
    <Framework>false</Framework>
  </Properties>
  <Dependencies>
    <PackageDependency Name="Microsoft.VCLibs.140.00"
                       MinVersion="14.0.29231.0"
                       Publisher="CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" />
  </Dependencies>
  <Applications>
    <Application Id="App" Executable="Calculator.exe" EntryPoint="CalculatorApp.App">
      <uap:VisualElements DisplayName="Calculator"
                          Description="Modern Calculator"
                          Square150x150Logo="Assets\Square150x150Logo.png"
                          Square44x44Logo="Assets\Square44x44Logo.png"
                          BackgroundColor="#0078D7" />
      <Extensions>
        <uap:Extension Category="windows.protocol">
          <uap:Protocol Name="ms-calculator" />
        </uap:Extension>
        <uap:Extension Category="windows.fileTypeAssociation">
          <uap:FileTypeAssociation Name="calc">
            <uap:SupportedFileTypes>
              <uap:FileType>.calc</uap:FileType>
            </uap:SupportedFileTypes>
          </uap:FileTypeAssociation>
        </uap:Extension>
      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="broadFileSystemAccess" />
    <DeviceCapability Name="microphone" />
  </Capabilities>
</Package>
"##;

    #[test]
    fn parse_appx_manifest_all_sections() {
        let m = AppxManifest::parse(SAMPLE_MANIFEST).unwrap();
        assert_eq!(m.identity.name, "Microsoft.WindowsCalculator");
        assert_eq!(m.identity.version, PackageVersion::new(10, 2103, 8, 0));
        assert_eq!(
            m.identity.family_name(),
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe"
        );
        assert_eq!(
            m.identity.full_name(),
            "Microsoft.WindowsCalculator_10.2103.8.0_x64__8wekyb3d8bbwe"
        );

        assert_eq!(m.properties.display_name, "Windows Calculator & Converter");
        assert_eq!(m.properties.publisher_display_name, "Microsoft Corporation");
        assert!(!m.properties.framework);

        assert_eq!(m.dependencies.len(), 1);
        assert_eq!(m.dependencies[0].name, "Microsoft.VCLibs.140.00");
        assert_eq!(
            m.dependencies[0].min_version,
            Some(PackageVersion::new(14, 0, 29231, 0))
        );

        assert_eq!(m.applications.len(), 1);
        let app = &m.applications[0];
        assert_eq!(app.id, "App");
        assert_eq!(app.executable.as_deref(), Some("Calculator.exe"));
        assert_eq!(app.protocols, vec!["ms-calculator".to_string()]);
        assert_eq!(app.file_type_associations, vec![".calc".to_string()]);
        assert_eq!(
            app.visual_elements.as_ref().unwrap().display_name,
            "Calculator"
        );

        assert_eq!(m.capabilities.len(), 3);
        assert_eq!(m.capabilities[0].kind, CapabilityKind::Standard);
        assert_eq!(m.capabilities[1].kind, CapabilityKind::Restricted);
        assert_eq!(m.capabilities[2].kind, CapabilityKind::Device);
    }

    #[test]
    fn app_package_manager_install_query_launch_and_uninstall() {
        let mut mgr = AppPackageManager::default();
        let installed = mgr.install_from_manifest(SAMPLE_MANIFEST, None).unwrap();
        assert_eq!(
            installed.registered_aumids,
            vec!["Microsoft.WindowsCalculator_8wekyb3d8bbwe!App".to_string()]
        );

        // Duplicate install is rejected.
        assert!(matches!(
            mgr.install_from_manifest(SAMPLE_MANIFEST, None),
            Err(SetupError::PackageAlreadyInstalled(_))
        ));

        assert!(mgr.query_by_name("microsoft.windowscalculator").is_some());
        assert_eq!(mgr.list_packages().len(), 1);

        let launch = mgr
            .resolve_launch_entry_point("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")
            .unwrap();
        assert_eq!(
            launch.executable_path,
            "C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_10.2103.8.0_x64__8wekyb3d8bbwe\\Calculator.exe"
        );
        assert_eq!(launch.entry_point.as_deref(), Some("CalculatorApp.App"));

        assert_eq!(mgr.find_by_protocol("ms-calculator").len(), 1);
        assert_eq!(mgr.find_by_file_extension("calc").len(), 1);

        let removed = mgr.uninstall("Microsoft.WindowsCalculator").unwrap();
        assert_eq!(removed.manifest.identity.name, "Microsoft.WindowsCalculator");
        assert!(mgr.list_packages().is_empty());
    }

    #[test]
    fn prefix_manager_layout_drives_and_env_expansion() {
        let mut prefix = PrefixManager::new("win11", "/home/user/.vibedos/prefixes/win11");
        assert_eq!(prefix.family(), PrefixOsFamily::WinNt);
        assert!(prefix.has_directory("C:\\Windows\\System32"));
        assert!(prefix.has_directory("C:\\Program Files"));
        assert!(prefix.has_directory("C:\\Users\\vibeOS\\AppData\\Local\\Temp"));

        assert_eq!(
            prefix.windows_to_posix("C:\\Windows\\System32\\notepad.exe").as_deref(),
            Some("/home/user/.vibedos/prefixes/win11/drive_c/Windows/System32/notepad.exe")
        );
        assert_eq!(
            prefix
                .posix_to_windows("/home/user/.vibedos/prefixes/win11/drive_c/Program Files/app.exe")
                .as_deref(),
            Some("C:\\Program Files\\app.exe")
        );

        prefix.mount_drive('d', "/mnt/cdrom").unwrap();
        assert_eq!(
            prefix.windows_to_posix("D:\\SETUP.EXE").as_deref(),
            Some("/mnt/cdrom/SETUP.EXE")
        );
        assert_eq!(
            prefix.posix_to_windows("/mnt/cdrom/DATA/FILE.BIN").as_deref(),
            Some("D:\\DATA\\FILE.BIN")
        );

        assert_eq!(
            prefix.expand_env("%SystemRoot%\\System32\\cmd.exe"),
            "C:\\Windows\\System32\\cmd.exe"
        );
        assert_eq!(
            prefix.expand_env("%localappdata%\\Temp"),
            "C:\\Users\\vibeOS\\AppData\\Local\\Temp"
        );
        assert!(prefix.unmount_drive('D'));
        assert!(prefix.windows_to_posix("D:\\SETUP.EXE").is_none());
    }

    #[test]
    fn prefix_manager_dos_and_win9x_families() {
        let dos = PrefixManager::new("msdos", "/home/user/.vibedos/prefixes/msdos");
        assert_eq!(dos.family(), PrefixOsFamily::Dos);
        assert!(dos.has_directory("C:\\DOS"));
        assert_eq!(dos.get_env("COMSPEC"), Some("C:\\DOS\\COMMAND.COM"));

        let w98 = PrefixManager::new("win98", "/home/user/.vibedos/prefixes/win98");
        assert_eq!(w98.family(), PrefixOsFamily::Win9x);
        assert!(w98.has_directory("C:\\WINDOWS\\SYSTEM"));
        assert_eq!(w98.system_dir(), "C:\\WINDOWS\\SYSTEM");
    }
}
