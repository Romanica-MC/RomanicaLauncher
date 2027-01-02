//! The Helios-format distribution index.
//!
//! [docs/distribution-index.md](../../../docs/distribution-index.md) documents
//! what Romanica's live index must contain. Parsing here is deliberately
//! lenient so the upstream sample ([docs/sample_distribution.json]) and an index
//! that predates a field still load; `validate_romanica` checks the rules the
//! live index must meet.

use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum DistributionError {
    #[error("could not read distribution index {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("invalid distribution index JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("the distribution index is not valid for Romanica: {0:?}")]
    Validation(Vec<String>),
}

/// The module kinds Helios defines (helios-distribution-types `Type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum ModuleType {
    Library,
    ForgeHosted,
    Forge,
    Fabric,
    LiteLoader,
    ForgeMod,
    FabricMod,
    LiteMod,
    File,
    VersionManifest,
    #[serde(other)]
    Unknown,
}

impl ModuleType {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModuleType::Library => "Library",
            ModuleType::ForgeHosted => "ForgeHosted",
            ModuleType::Forge => "Forge",
            ModuleType::Fabric => "Fabric",
            ModuleType::LiteLoader => "LiteLoader",
            ModuleType::ForgeMod => "ForgeMod",
            ModuleType::FabricMod => "FabricMod",
            ModuleType::LiteMod => "LiteMod",
            ModuleType::File => "File",
            ModuleType::VersionManifest => "VersionManifest",
            ModuleType::Unknown => "Unknown",
        }
    }
}

impl fmt::Display for ModuleType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Artifact {
    pub size: u64,
    #[serde(rename = "MD5", default)]
    pub md5: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    pub url: String,
    #[serde(default)]
    pub path: Option<String>,
}

/// Which checksum the launcher verifies an artifact with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashAlgorithm {
    Sha256,
    Md5,
}

impl Artifact {
    /// The strongest declared checksum: sha256 when present, MD5 only when not.
    pub fn expected_hash(&self) -> Option<(HashAlgorithm, &str)> {
        match non_empty(&self.sha256) {
            Some(hash) => Some((HashAlgorithm::Sha256, hash)),
            None => non_empty(&self.md5).map(|hash| (HashAlgorithm::Md5, hash)),
        }
    }
}

fn non_empty(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Required {
    #[serde(default)]
    pub value: bool,
    #[serde(rename = "def", default)]
    pub default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Module {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub module_type: ModuleType,
    #[serde(default)]
    pub classpath: Option<bool>,
    #[serde(default)]
    pub required: Option<Required>,
    #[serde(default)]
    pub artifact: Option<Artifact>,
    #[serde(default, rename = "subModules")]
    pub sub_modules: Vec<Module>,
}

impl Module {
    /// Walk this module and every submodule beneath it, depth first.
    pub fn walk(&self) -> Vec<&Module> {
        let mut out = Vec::new();
        collect_modules(std::slice::from_ref(self), &mut out);
        out
    }

    /// Every artifact in this module's subtree.
    pub fn artifacts(&self) -> Vec<&Artifact> {
        self.walk()
            .into_iter()
            .filter_map(|module| module.artifact.as_ref())
            .collect()
    }

    /// Only mods and files can be switched off by the player; an omitted
    /// `required` block means required (helios-distribution-types).
    pub fn is_switchable(&self) -> bool {
        matches!(self.required, Some(Required { value: false, .. }))
    }
}

fn collect_modules<'a>(modules: &'a [Module], out: &mut Vec<&'a Module>) {
    for module in modules {
        out.push(module);
        collect_modules(&module.sub_modules, out);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RamOptions {
    #[serde(default)]
    pub recommended: Option<u32>,
    #[serde(default)]
    pub minimum: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JavaOptions {
    #[serde(default)]
    pub supported: Option<String>,
    #[serde(default, rename = "suggestedMajor")]
    pub suggested_major: Option<u32>,
    #[serde(default)]
    pub distribution: Option<String>,
    #[serde(default)]
    pub ram: Option<RamOptions>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerDiscord {
    #[serde(default, rename = "shortId")]
    pub short_id: Option<String>,
    #[serde(default, rename = "largeImageText")]
    pub large_image_text: Option<String>,
    #[serde(default, rename = "largeImageKey")]
    pub large_image_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub address: String,
    #[serde(default, rename = "minecraftVersion")]
    pub minecraft_version: String,
    #[serde(default)]
    pub discord: Option<ServerDiscord>,
    #[serde(default, rename = "mainServer")]
    pub main_server: bool,
    #[serde(default)]
    pub autoconnect: bool,
    #[serde(default, rename = "javaOptions")]
    pub java_options: Option<JavaOptions>,
    #[serde(default)]
    pub modules: Vec<Module>,
}

impl Server {
    /// Every module in this server, with submodules flattened depth first.
    pub fn all_modules(&self) -> Vec<&Module> {
        let mut out = Vec::new();
        collect_modules(&self.modules, &mut out);
        out
    }

    pub fn fabric_loader(&self) -> Option<&Module> {
        self.modules
            .iter()
            .find(|module| module.module_type == ModuleType::Fabric)
    }

    pub fn version_manifest(&self) -> Option<&Module> {
        self.all_modules()
            .into_iter()
            .find(|module| module.module_type == ModuleType::VersionManifest)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlobalDiscord {
    #[serde(default, rename = "clientId")]
    pub client_id: Option<String>,
    #[serde(default, rename = "smallImageText")]
    pub small_image_text: Option<String>,
    #[serde(default, rename = "smallImageKey")]
    pub small_image_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JavaRuntime {
    #[serde(default)]
    pub oracle: Option<String>,
    #[serde(flatten, default)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DistroIndex {
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub rss: Option<String>,
    #[serde(default)]
    pub discord: Option<GlobalDiscord>,
    #[serde(default)]
    pub java: Option<JavaRuntime>,
    #[serde(default)]
    pub servers: Vec<Server>,
}

/// A Romanica module ID must be a full `group:artifact:version[@ext]`
/// coordinate, otherwise helios-core renders the file name as `undefined`
/// (issue #14). `File` modules use a plain path instead.
pub fn is_full_maven_id(id: &str) -> bool {
    let without_extension = id.split('@').next().unwrap_or(id);
    let parts: Vec<&str> = without_extension.split(':').collect();
    parts.len() == 3 && parts.iter().all(|part| !part.trim().is_empty())
}

fn is_hex(value: &str, expected_len: usize) -> bool {
    value.len() == expected_len && value.chars().all(|c| c.is_ascii_hexdigit())
}

impl DistroIndex {
    pub fn from_json(json: &str) -> Result<Self, DistributionError> {
        Ok(serde_json::from_str(json)?)
    }

    pub fn from_path(path: &Path) -> Result<Self, DistributionError> {
        let json = fs::read_to_string(path).map_err(|source| DistributionError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        Self::from_json(&json)
    }

    /// The first server marked `mainServer`, falling back to the first server
    /// (helios-distribution-types: "If this field is not defined by any
    /// server, the first server will be selected as the default").
    pub fn main_server(&self) -> Option<&Server> {
        self.servers
            .iter()
            .find(|server| server.main_server)
            .or_else(|| self.servers.first())
    }

    pub fn server(&self, id: &str) -> Option<&Server> {
        self.servers.iter().find(|server| server.id == id)
    }

    /// Every module of the main server, submodules flattened.
    pub fn main_server_modules(&self) -> Vec<&Module> {
        self.main_server()
            .map(Server::all_modules)
            .unwrap_or_default()
    }

    /// Check the rules in docs/distribution-index.md. Returns every problem
    /// found rather than stopping at the first.
    pub fn validate_romanica(&self) -> Result<(), Vec<String>> {
        let mut problems = Vec::new();

        if self.version.trim().is_empty() {
            problems.push("index version is empty".to_string());
        }
        if self.servers.is_empty() {
            problems.push("index has no servers".to_string());
        }
        let main_count = self
            .servers
            .iter()
            .filter(|server| server.main_server)
            .count();
        if main_count > 1 {
            problems.push(format!(
                "index marks {main_count} servers as mainServer; at most one may be"
            ));
        }

        for server in &self.servers {
            let sid = if server.id.is_empty() {
                "<unnamed>"
            } else {
                &server.id
            };
            for (field, value) in [
                ("id", &server.id),
                ("name", &server.name),
                ("version", &server.version),
                ("address", &server.address),
                ("minecraftVersion", &server.minecraft_version),
            ] {
                if value.trim().is_empty() {
                    problems.push(format!("server {sid}: {field} is empty"));
                }
            }

            if let Some(options) = &server.java_options {
                if options.supported.is_some() && options.suggested_major.is_none() {
                    problems.push(format!(
                        "server {sid}: javaOptions.supported is set without suggestedMajor"
                    ));
                }
            }

            let mut fabric_count = 0;
            for module in server.all_modules() {
                if module.module_type == ModuleType::Fabric {
                    fabric_count += 1;
                }
                validate_module(sid, module, &mut problems);
            }
            if fabric_count != 1 {
                problems.push(format!(
                    "server {sid}: expected exactly one Fabric module, found {fabric_count}"
                ));
            }
            if server.version_manifest().is_none() {
                problems.push(format!(
                    "server {sid}: the Fabric module has no VersionManifest submodule"
                ));
            }
        }

        if problems.is_empty() {
            Ok(())
        } else {
            Err(problems)
        }
    }
}

fn validate_module(server_id: &str, module: &Module, problems: &mut Vec<String>) {
    let label = format!("server {server_id} module {}", module.id);

    // File modules carry an explicit path and the VersionManifest submodule
    // is named after the loader profile (`fabric-loader-<v>-<mc>`), not Maven.
    if !matches!(
        module.module_type,
        ModuleType::File | ModuleType::VersionManifest
    ) && !is_full_maven_id(&module.id)
    {
        problems.push(format!(
            "{label}: id is not a full group:artifact:version Maven coordinate"
        ));
    }
    if module.module_type == ModuleType::Unknown {
        problems.push(format!("{label}: unknown module type"));
    }

    match &module.artifact {
        None => problems.push(format!("{label}: no artifact declared")),
        Some(artifact) => {
            if artifact.url.trim().is_empty() {
                problems.push(format!("{label}: artifact has no url"));
            } else if !artifact.url.starts_with("https://") {
                problems.push(format!(
                    "{label}: artifact url is not https: {}",
                    artifact.url
                ));
            }
            match non_empty(&artifact.md5) {
                None => problems.push(format!("{label}: artifact has no MD5")),
                Some(md5) if !is_hex(md5, 32) => {
                    problems.push(format!("{label}: artifact MD5 is not 32 hex characters"))
                }
                _ => {}
            }
            match non_empty(&artifact.sha256) {
                None => problems.push(format!("{label}: artifact has no sha256")),
                Some(sha256) if !is_hex(sha256, 64) => {
                    problems.push(format!("{label}: artifact sha256 is not 64 hex characters"))
                }
                _ => {}
            }
            if module.module_type == ModuleType::File && non_empty(&artifact.path).is_none() {
                problems.push(format!("{label}: File artifact has no path"));
            }
        }
    }
}
