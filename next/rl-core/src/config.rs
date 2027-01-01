//! The launcher's `config.json`.
//!
//! Mirrors the behaviour of `app/assets/js/configmanager.js`: the
//! `DEFAULT_CONFIG` template, the recursive default filling of
//! `validateKeySet`, the corrupt-file recovery with `salvageKey`, the legacy
//! config move and the write-then-rename save.
//!
//! The document is held as a JSON object so every field this module does not
//! know about (top-level or nested) survives a load/save round trip. The
//! typed [`GameSettings`] and [`LauncherSettings`] views read the known
//! settings leniently (a value of the wrong type falls back to its default)
//! and write them back with the camelCase names the JS launcher uses.
//!
//! Token sealing (Electron safeStorage / DPAPI) is not done here:
//! `authenticationDatabase` is carried through unchanged so rl-auth can own
//! sealing later.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::ser::{PrettyFormatter, Serializer};
use serde_json::{json, Map, Value};

/// Top-level keys whose contents are free-form and never merged with defaults.
const FREEFORM_KEYS: [&str; 2] = ["authenticationDatabase", "javaConfig"];

/// `DEFAULT_CONFIG.settings.game`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GameSettings {
    pub res_width: u32,
    pub res_height: u32,
    pub fullscreen: bool,
    pub auto_connect: bool,
    /// Set after an early crash: the next launch skips auto-connect once.
    pub skip_auto_connect_once: bool,
    pub launch_detached: bool,
    pub high_detail_textures: bool,
    pub effects_pack_managed: bool,
    pub pack_option_writes_enabled: bool,
    /// Unknown keys found under `settings.game`, kept for round-tripping.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for GameSettings {
    fn default() -> Self {
        Self {
            res_width: 1280,
            res_height: 720,
            fullscreen: false,
            auto_connect: true,
            skip_auto_connect_once: false,
            launch_detached: true,
            high_detail_textures: false,
            effects_pack_managed: false,
            pack_option_writes_enabled: false,
            extra: Map::new(),
        }
    }
}

impl GameSettings {
    /// Read `settings.game` from a JSON value, keeping the default for any
    /// missing or wrongly typed field and collecting unknown keys in `extra`.
    fn read(value: &Value) -> Self {
        let mut settings = Self::default();
        let Some(object) = value.as_object() else {
            return settings;
        };
        for (key, value) in object {
            match key.as_str() {
                "resWidth" => {
                    if let Some(n) = as_u32(value) {
                        settings.res_width = n;
                    }
                }
                "resHeight" => {
                    if let Some(n) = as_u32(value) {
                        settings.res_height = n;
                    }
                }
                "fullscreen" => read_bool(value, &mut settings.fullscreen),
                "autoConnect" => read_bool(value, &mut settings.auto_connect),
                "skipAutoConnectOnce" => read_bool(value, &mut settings.skip_auto_connect_once),
                "launchDetached" => read_bool(value, &mut settings.launch_detached),
                "highDetailTextures" => read_bool(value, &mut settings.high_detail_textures),
                "effectsPackManaged" => read_bool(value, &mut settings.effects_pack_managed),
                "packOptionWritesEnabled" => {
                    read_bool(value, &mut settings.pack_option_writes_enabled)
                }
                _ => {
                    settings.extra.insert(key.clone(), value.clone());
                }
            }
        }
        settings
    }

    fn to_json_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// `DEFAULT_CONFIG.settings.launcher`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LauncherSettings {
    pub allow_prerelease: bool,
    pub data_directory: PathBuf,
    /// Unknown keys found under `settings.launcher`, kept for round-tripping.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for LauncherSettings {
    fn default() -> Self {
        Self {
            allow_prerelease: false,
            data_directory: PathBuf::new(),
            extra: Map::new(),
        }
    }
}

impl LauncherSettings {
    /// Read `settings.launcher`, falling back to `default_data_directory` when
    /// `dataDirectory` is missing or not a string.
    fn read(value: &Value, default_data_directory: &Path) -> Self {
        let mut settings = Self {
            data_directory: default_data_directory.to_path_buf(),
            ..Self::default()
        };
        let Some(object) = value.as_object() else {
            return settings;
        };
        for (key, value) in object {
            match key.as_str() {
                "allowPrerelease" => read_bool(value, &mut settings.allow_prerelease),
                "dataDirectory" => {
                    if let Some(dir) = value.as_str() {
                        settings.data_directory = PathBuf::from(dir);
                    }
                }
                _ => {
                    settings.extra.insert(key.clone(), value.clone());
                }
            }
        }
        settings
    }

    fn to_json_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// What [`load`] had to do with the file on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoadOutcome {
    /// No config file existed: a default config was written.
    Created,
    /// The legacy config moved to the launcher directory and was loaded.
    MigratedFromLegacy,
    /// An existing config was loaded, default-filled and saved back.
    Loaded,
    /// The file was not valid config JSON: it was moved aside (best effort,
    /// the path when that worked) and a default config was written, carrying
    /// over the values `salvageKey` could still read.
    Recovered { backup: Option<PathBuf> },
}

/// The result of [`load`].
#[derive(Debug, Clone, PartialEq)]
pub struct LoadedConfig {
    pub config: LauncherConfig,
    pub outcome: LoadOutcome,
}

impl LoadedConfig {
    pub fn into_config(self) -> LauncherConfig {
        self.config
    }
}

/// Errors from [`load`] and [`save`].
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("unable to access {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

/// The launcher configuration document.
#[derive(Debug, Clone, PartialEq)]
pub struct LauncherConfig {
    root: Map<String, Value>,
    /// The data directory the template defaults to
    /// (`DEFAULT_CONFIG.settings.launcher.dataDirectory`).
    data_dir: PathBuf,
}

impl LauncherConfig {
    /// A config holding `DEFAULT_CONFIG`, with `dataDirectory` set to
    /// `data_dir`.
    pub fn defaults(data_dir: &Path) -> Self {
        Self {
            root: default_config_template(data_dir),
            data_dir: data_dir.to_path_buf(),
        }
    }

    /// Build a config from a parsed JSON document, filling every missing key
    /// with its default (recursively, like `validateKeySet`) while keeping
    /// all unknown keys and never touching the free-form
    /// `authenticationDatabase` / `javaConfig` values. A non-object document
    /// yields the defaults.
    pub fn from_value(value: Value, data_dir: &Path) -> Self {
        let mut root = default_config_template(data_dir);
        if let Value::Object(mut loaded) = value {
            fill_defaults(&mut loaded, &root);
            root = loaded;
        }
        Self {
            root,
            data_dir: data_dir.to_path_buf(),
        }
    }

    /// The document as a pretty-printed JSON string: 4-space indentation like
    /// `JSON.stringify(config, null, 4)`, no trailing newline.
    pub fn to_json(&self) -> String {
        let formatter = PrettyFormatter::with_indent(b"    ");
        let mut out = Vec::new();
        let mut serializer = Serializer::with_formatter(&mut out, formatter);
        if self.root.serialize(&mut serializer).is_err() {
            return "{}".to_owned();
        }
        String::from_utf8(out).unwrap_or_else(|_| "{}".to_owned())
    }

    /// Atomically save this config to `path` (see [`save`]).
    pub fn save(&self, path: &Path) -> Result<(), ConfigError> {
        save(path, self)
    }

    /// The whole document.
    pub fn value(&self) -> Value {
        Value::Object(self.root.clone())
    }

    /// One top-level value.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.root.get(key)
    }

    /// Set one top-level value.
    pub fn set(&mut self, key: &str, value: Value) {
        self.root.insert(key.to_owned(), value);
    }

    /// `settings.game` with defaults for missing or wrongly typed fields.
    pub fn game_settings(&self) -> GameSettings {
        let game = self
            .root
            .get("settings")
            .and_then(Value::as_object)
            .and_then(|settings| settings.get("game"));
        GameSettings::read(game.unwrap_or(&Value::Null))
    }

    /// Write `settings.game`.
    pub fn set_game_settings(&mut self, settings: &GameSettings) {
        nested_object_mut(&mut self.root, "settings")
            .insert("game".to_owned(), settings.to_json_value());
    }

    /// `settings.launcher` with defaults for missing or wrongly typed fields;
    /// `dataDirectory` falls back to the data directory this config was
    /// created with.
    pub fn launcher_settings(&self) -> LauncherSettings {
        let launcher = self
            .root
            .get("settings")
            .and_then(Value::as_object)
            .and_then(|settings| settings.get("launcher"));
        LauncherSettings::read(launcher.unwrap_or(&Value::Null), &self.data_dir)
    }

    /// Write `settings.launcher`.
    pub fn set_launcher_settings(&mut self, settings: &LauncherSettings) {
        nested_object_mut(&mut self.root, "settings")
            .insert("launcher".to_owned(), settings.to_json_value());
    }

    /// `settings.launcher.dataDirectory` (`configmanager.getDataDirectory`).
    pub fn data_directory(&self) -> PathBuf {
        self.launcher_settings().data_directory
    }

    /// Set `settings.launcher.dataDirectory`.
    pub fn set_data_directory(&mut self, directory: impl AsRef<Path>) {
        let mut launcher = self.launcher_settings();
        launcher.data_directory = directory.as_ref().to_path_buf();
        self.set_launcher_settings(&launcher);
    }

    /// The default data directory the config was created with
    /// (`getDataDirectory(true)` in the JS).
    pub fn default_data_directory(&self) -> &Path {
        &self.data_dir
    }

    /// `clientToken`, which is null until assigned.
    pub fn client_token(&self) -> Option<&str> {
        self.root.get("clientToken").and_then(Value::as_str)
    }

    pub fn set_client_token(&mut self, token: Option<&str>) {
        self.set(
            "clientToken",
            token.map_or(Value::Null, |t| Value::String(t.to_owned())),
        );
    }

    /// The id of the selected server pack.
    pub fn selected_server(&self) -> Option<&str> {
        self.root.get("selectedServer").and_then(Value::as_str)
    }

    pub fn set_selected_server(&mut self, server_id: Option<&str>) {
        self.set(
            "selectedServer",
            server_id.map_or(Value::Null, |s| Value::String(s.to_owned())),
        );
    }

    /// The uuid of the selected account.
    pub fn selected_account(&self) -> Option<&str> {
        self.root.get("selectedAccount").and_then(Value::as_str)
    }

    pub fn set_selected_account(&mut self, uuid: Option<&str>) {
        self.set(
            "selectedAccount",
            uuid.map_or(Value::Null, |u| Value::String(u.to_owned())),
        );
    }

    /// The stored accounts, as raw JSON. Sealing and unsealing the sign-in
    /// tokens is rl-auth's job; the values are carried through unchanged.
    pub fn authentication_database(&self) -> Option<&Map<String, Value>> {
        self.root
            .get("authenticationDatabase")
            .and_then(Value::as_object)
    }

    /// Replace `authenticationDatabase`.
    pub fn set_authentication_database(&mut self, accounts: Map<String, Value>) {
        self.set("authenticationDatabase", Value::Object(accounts));
    }

    /// The per-server Java configurations, as raw JSON.
    pub fn java_config(&self) -> Option<&Map<String, Value>> {
        self.root.get("javaConfig").and_then(Value::as_object)
    }

    /// Replace `javaConfig`.
    pub fn set_java_config(&mut self, java_config: Map<String, Value>) {
        self.set("javaConfig", Value::Object(java_config));
    }

    /// The stored mod configurations, as raw JSON.
    pub fn mod_configurations(&self) -> &[Value] {
        self.root
            .get("modConfigurations")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice)
    }

    pub fn set_mod_configurations(&mut self, configurations: Vec<Value>) {
        self.set("modConfigurations", Value::Array(configurations));
    }

    /// Carry over the values that still parse out of a corrupt file
    /// (`recoverCorruptConfig` / `SALVAGE_KEYS`).
    fn salvage(&mut self, raw: &str) {
        for key in ["clientToken", "selectedAccount"] {
            if let Some(value) = salvage_key(raw, key) {
                if value.is_null() || value.is_string() {
                    self.set(key, value);
                }
            }
        }
        for key in FREEFORM_KEYS {
            if let Some(value) = salvage_key(raw, key) {
                if value.is_object() {
                    self.set(key, value);
                }
            }
        }
    }
}

/// Save `config` to `path` the way `configmanager.save` does: write
/// `path.tmp` and rename it over the file so a crash mid-write cannot truncate
/// the only copy; when the rename fails (Windows refuses it while another
/// process holds the file open) write in place and drop the temp file.
pub fn save(path: &Path, config: &LauncherConfig) -> Result<(), ConfigError> {
    ensure_parent_dir(path)?;
    let data = config.to_json();

    let tmp = with_suffix(path, ".tmp");
    fs::write(&tmp, data.as_bytes()).map_err(|source| ConfigError::Io {
        path: tmp.clone(),
        source,
    })?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::write(path, data.as_bytes()).map_err(|source| ConfigError::Io {
                path: path.to_path_buf(),
                source,
            })?;
            let _ = fs::remove_file(&tmp);
            Ok(())
        }
    }
}

/// Load the config at `path` (`configmanager.load`).
///
/// * `path` missing: create its parent directories and move `legacy` there if
///   it exists; otherwise write defaults and return [`LoadOutcome::Created`].
/// * `path` present and valid JSON object: fill missing keys with defaults
///   (using `data_dir` as the default `dataDirectory`), save the normalized
///   config and return it.
/// * `path` present but unreadable, not JSON, or not a JSON object: move it
///   aside to `<path>.corrupt-<unix_millis>` (best effort), start from
///   defaults, carry over whatever [`salvage_key`] can still read, save and
///   return [`LoadOutcome::Recovered`].
///
/// The normalized config is always written back, as in the JS.
pub fn load(path: &Path, legacy: &Path, data_dir: &Path) -> Result<LoadedConfig, ConfigError> {
    let mut migrated = false;
    if !path.exists() {
        ensure_parent_dir(path)?;
        if legacy.exists() {
            move_file(legacy, path)?;
            migrated = true;
        } else {
            let config = LauncherConfig::defaults(data_dir);
            save(path, &config)?;
            return Ok(LoadedConfig {
                config,
                outcome: LoadOutcome::Created,
            });
        }
    }

    let raw = fs::read_to_string(path).ok();
    let parsed = raw
        .as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .filter(Value::is_object);

    match parsed {
        Some(value) => {
            let config = LauncherConfig::from_value(value, data_dir);
            save(path, &config)?;
            let outcome = if migrated {
                LoadOutcome::MigratedFromLegacy
            } else {
                LoadOutcome::Loaded
            };
            Ok(LoadedConfig { config, outcome })
        }
        None => {
            let backup = move_aside_corrupt(path);
            let mut config = LauncherConfig::defaults(data_dir);
            if let Some(raw) = raw.as_deref() {
                config.salvage(raw);
            }
            save(path, &config)?;
            Ok(LoadedConfig {
                config,
                outcome: LoadOutcome::Recovered { backup },
            })
        }
    }
}

/// `DEFAULT_CONFIG` with `dataDirectory` set to `data_dir`.
fn default_config_template(data_dir: &Path) -> Map<String, Value> {
    let launcher = LauncherSettings {
        allow_prerelease: false,
        data_directory: data_dir.to_path_buf(),
        extra: Map::new(),
    };
    let mut root = Map::new();
    root.insert(
        "settings".to_owned(),
        json!({
            "game": GameSettings::default().to_json_value(),
            "launcher": launcher.to_json_value(),
        }),
    );
    root.insert(
        "newsCache".to_owned(),
        json!({ "date": null, "content": null, "dismissed": false }),
    );
    root.insert("clientToken".to_owned(), Value::Null);
    root.insert("selectedServer".to_owned(), Value::Null);
    root.insert("selectedAccount".to_owned(), Value::Null);
    root.insert("authenticationDatabase".to_owned(), json!({}));
    root.insert("modConfigurations".to_owned(), json!([]));
    root.insert("javaConfig".to_owned(), json!({}));
    root
}

/// Fill every key of `template` that `dest` lacks (recursively for nested
/// objects, `validateKeySet` in the JS). Existing values are kept as they are
/// and keys only `dest` has are left alone; the free-form keys are inserted
/// when missing but never merged.
fn fill_defaults(dest: &mut Map<String, Value>, template: &Map<String, Value>) {
    for (key, default_value) in template {
        match dest.get_mut(key) {
            None => {
                dest.insert(key.clone(), default_value.clone());
            }
            Some(current) => {
                if FREEFORM_KEYS.contains(&key.as_str()) {
                    continue;
                }
                if let (Value::Object(current_object), Value::Object(default_object)) =
                    (current, default_value)
                {
                    fill_defaults(current_object, default_object);
                }
            }
        }
    }
}

/// `salvageKey` from the JS: read one top-level value out of a config file
/// that no longer parses as a whole. `save` writes 4-space indented JSON, so
/// top-level keys sit at exactly that indent.
fn salvage_key(text: &str, key: &str) -> Option<Value> {
    let marker = format!("    \"{key}\": ");
    let bytes = text.as_bytes();
    let start = find_marker(bytes, marker.as_bytes())? + marker.len();

    let rest = bytes.get(start..)?;
    let mut depth: i64 = 0;
    let mut in_string = false;
    let mut end = None;
    let mut i = 0;
    while i < rest.len() {
        let c = rest[i];
        if in_string {
            if c == b'\\' {
                i += 2;
                continue;
            } else if c == b'"' {
                in_string = false;
            }
        } else if c == b'"' {
            in_string = true;
        } else if c == b'{' || c == b'[' {
            depth += 1;
        } else if c == b'}' || c == b']' {
            depth -= 1;
            if depth == 0 {
                end = Some(i + 1);
                break;
            }
        } else if depth == 0 && (c == b',' || c == b'\n') {
            end = Some(i);
            break;
        }
        i += 1;
    }

    serde_json::from_slice(rest.get(..end?)?).ok()
}

/// Index of `marker` in `bytes` at the start of the text or on its own line
/// (the JS regex `(?:^|\n) {4}"key": `).
fn find_marker(bytes: &[u8], marker: &[u8]) -> Option<usize> {
    let mut from = 0;
    while let Some(offset) = bytes
        .get(from..)?
        .windows(marker.len())
        .position(|window| window == marker)
    {
        let index = from + offset;
        if index == 0 || bytes[index - 1] == b'\n' {
            return Some(index);
        }
        from = index + 1;
    }
    None
}

fn move_aside_corrupt(path: &Path) -> Option<PathBuf> {
    let backup = with_suffix(path, &format!(".corrupt-{}", unix_millis()));
    fs::rename(path, &backup).ok().map(|()| backup)
}

/// `fs.moveSync`: rename, falling back to copy-then-remove across roots.
fn move_file(from: &Path, to: &Path) -> Result<(), ConfigError> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to).map_err(|source| ConfigError::Io {
        path: from.to_path_buf(),
        source,
    })?;
    fs::remove_file(from).map_err(|source| ConfigError::Io {
        path: from.to_path_buf(),
        source,
    })?;
    Ok(())
}

fn ensure_parent_dir(path: &Path) -> Result<(), ConfigError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| ConfigError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
    }
    Ok(())
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis())
}

fn nested_object_mut<'a>(map: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
    let slot = map.entry(key.to_owned()).or_insert(Value::Null);
    if !slot.is_object() {
        *slot = Value::Object(Map::new());
    }
    match slot {
        Value::Object(inner) => inner,
        _ => unreachable!("the slot was just replaced with an object"),
    }
}

fn read_bool(value: &Value, target: &mut bool) {
    if let Some(flag) = value.as_bool() {
        *target = flag;
    }
}

fn as_u32(value: &Value) -> Option<u32> {
    value.as_u64().and_then(|n| u32::try_from(n).ok())
}
