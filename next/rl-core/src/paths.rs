//! Where the launcher keeps its files.
//!
//! Mirrors the path logic of `app/assets/js/configmanager.js`: the launcher
//! directory is Electron's `userData` folder (`app.getPath('userData')`) and
//! the data directory is the legacy `.imperiumlauncher` folder, whose name is
//! kept from before the Romanica rename so existing installs keep their game
//! files and settings.

use std::path::{Path, PathBuf};

/// Folder name of the launcher directory under the platform's `userData` root.
const LAUNCHER_DIR_NAME: &str = "Romanica Launcher";
/// Legacy data folder name (kept on purpose, see the module docs).
const DATA_DIR_NAME: &str = ".imperiumlauncher";
/// Folder in the OS temp directory holding extracted native dependencies.
const TEMP_NATIVE_FOLDER: &str = "WCNatives";

/// The operating systems whose path layout the launcher knows about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Platform {
    Windows,
    MacOs,
    Linux,
}

impl Platform {
    /// The platform this binary is running on.
    pub const fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::MacOs
        } else {
            Self::Linux
        }
    }
}

/// The launcher's directories.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    launcher_dir: PathBuf,
    data_dir: PathBuf,
}

impl Paths {
    /// The directories on this machine, read from the process environment.
    pub fn detect() -> Self {
        Self::resolve(Platform::current(), |key| std::env::var(key).ok())
    }

    /// The directories for `platform` with environment variables supplied by
    /// `env`. Pure: tests pass a lookup instead of mutating the environment.
    ///
    /// * launcher directory: `%APPDATA%\Romanica Launcher` on Windows (falling
    ///   back to the home directory), `~/Library/Application Support/Romanica
    ///   Launcher` on macOS, `~/.config/Romanica Launcher` on Linux.
    /// * data directory: the JS `sysRoot` (`APPDATA`, else
    ///   `HOME/Library/Application Support` on macOS, else `HOME`) joined with
    ///   `.imperiumlauncher`. Like the JS, `APPDATA` wins on every platform
    ///   when it is set.
    ///
    /// Missing variables produce relative paths rather than an error; the
    /// caller only ever sees the resulting directory.
    pub fn resolve<F>(platform: Platform, env: F) -> Self
    where
        F: Fn(&str) -> Option<String>,
    {
        let lookup = |key: &str| env(key).filter(|value| !value.is_empty());
        let appdata = lookup("APPDATA").map(PathBuf::from);
        let home = lookup("HOME")
            .or_else(|| match platform {
                Platform::Windows => lookup("USERPROFILE"),
                Platform::MacOs | Platform::Linux => None,
            })
            .map(PathBuf::from);

        // const sysRoot = process.env.APPDATA || (darwin ? HOME + '/Library/Application Support' : HOME)
        let sys_root = appdata.clone().or_else(|| match platform {
            Platform::MacOs => home
                .as_ref()
                .map(|home| home.join("Library").join("Application Support")),
            Platform::Windows | Platform::Linux => home.clone(),
        });
        let data_dir = sys_root.unwrap_or_default().join(DATA_DIR_NAME);

        let launcher_root = match platform {
            Platform::Windows => appdata.or(home).unwrap_or_default(),
            Platform::MacOs => home
                .map(|home| home.join("Library").join("Application Support"))
                .unwrap_or_default(),
            Platform::Linux => home.map(|home| home.join(".config")).unwrap_or_default(),
        };
        let launcher_dir = launcher_root.join(LAUNCHER_DIR_NAME);

        Self {
            launcher_dir,
            data_dir,
        }
    }

    /// Directories with explicit roots (used by tests and by a launcher
    /// started with overridden paths).
    pub fn with_roots(launcher_dir: impl Into<PathBuf>, data_dir: impl Into<PathBuf>) -> Self {
        Self {
            launcher_dir: launcher_dir.into(),
            data_dir: data_dir.into(),
        }
    }

    /// The launcher directory (Electron `userData`).
    pub fn launcher_dir(&self) -> &Path {
        &self.launcher_dir
    }

    /// The data directory (where `common`, `instances`, the Java runtime and
    /// the legacy config live).
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// `launcher_dir/config.json`.
    pub fn config_path(&self) -> PathBuf {
        self.launcher_dir.join("config.json")
    }

    /// `data_dir/config.json`, the pre-rename location of the config.
    pub fn legacy_config_path(&self) -> PathBuf {
        self.data_dir.join("config.json")
    }

    /// `launcher_dir/distribution.json`.
    pub fn distribution_cache_path(&self) -> PathBuf {
        self.launcher_dir.join("distribution.json")
    }

    /// `data_dir/common`: shared game files (assets, libraries, ...).
    pub fn common_dir(&self) -> PathBuf {
        self.data_dir.join("common")
    }

    /// `data_dir/instances`: per-server game directories.
    pub fn instances_dir(&self) -> PathBuf {
        self.data_dir.join("instances")
    }

    /// `data_dir/instances/<server_id>`.
    pub fn instance_dir(&self, server_id: &str) -> PathBuf {
        self.instances_dir().join(server_id)
    }

    /// Name of the folder in the OS temp directory for native dependencies
    /// (`configmanager.getTempNativeFolder`).
    pub fn temp_native_folder_name(&self) -> &'static str {
        TEMP_NATIVE_FOLDER
    }
}
