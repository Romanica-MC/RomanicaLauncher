use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

use rl_core::config::{self, GameSettings, LauncherConfig, LauncherSettings, LoadOutcome};
use rl_core::paths::{Paths, Platform};

/// A fake environment: only the listed variables are set.
fn fake_env<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
    move |key| {
        pairs
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| (*value).to_owned())
    }
}

fn joined(parts: &[&str]) -> PathBuf {
    parts
        .iter()
        .fold(PathBuf::new(), |acc, part| acc.join(part))
}

// ---------------------------------------------------------------------------
// paths
// ---------------------------------------------------------------------------

#[test]
fn windows_with_appdata() {
    let paths = Paths::resolve(
        Platform::Windows,
        fake_env(&[
            ("APPDATA", "/fake/appdata"),
            ("HOME", "/fake/home"),
            ("USERPROFILE", "/fake/profile"),
        ]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/appdata", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/appdata", ".imperiumlauncher"])
    );
}

#[test]
fn windows_without_appdata_falls_back_to_home() {
    let paths = Paths::resolve(
        Platform::Windows,
        fake_env(&[("HOME", "/fake/home"), ("USERPROFILE", "/fake/profile")]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/home", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/home", ".imperiumlauncher"])
    );
}

#[test]
fn windows_uses_userprofile_when_home_is_missing() {
    let paths = Paths::resolve(
        Platform::Windows,
        fake_env(&[("USERPROFILE", "/fake/profile")]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/profile", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/profile", ".imperiumlauncher"])
    );
}

#[test]
fn windows_treats_empty_appdata_as_missing() {
    let paths = Paths::resolve(
        Platform::Windows,
        fake_env(&[("APPDATA", ""), ("HOME", "/fake/home")]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/home", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/home", ".imperiumlauncher"])
    );
}

#[test]
fn macos_without_appdata() {
    let paths = Paths::resolve(Platform::MacOs, fake_env(&[("HOME", "/fake/home")]));
    assert_eq!(
        paths.launcher_dir(),
        joined(&[
            "/fake/home",
            "Library",
            "Application Support",
            "Romanica Launcher"
        ])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&[
            "/fake/home",
            "Library",
            "Application Support",
            ".imperiumlauncher"
        ])
    );
}

#[test]
fn macos_with_appdata_keeps_the_js_data_dir_precedence() {
    // configmanager.js reads APPDATA before the darwin branch, so a macOS
    // shell that exports APPDATA still gets its data directory there.
    let paths = Paths::resolve(
        Platform::MacOs,
        fake_env(&[("APPDATA", "/fake/appdata"), ("HOME", "/fake/home")]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&[
            "/fake/home",
            "Library",
            "Application Support",
            "Romanica Launcher"
        ])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/appdata", ".imperiumlauncher"])
    );
}

#[test]
fn linux_without_appdata() {
    let paths = Paths::resolve(Platform::Linux, fake_env(&[("HOME", "/fake/home")]));
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/home", ".config", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/home", ".imperiumlauncher"])
    );
}

#[test]
fn linux_with_appdata() {
    let paths = Paths::resolve(
        Platform::Linux,
        fake_env(&[("APPDATA", "/fake/appdata"), ("HOME", "/fake/home")]),
    );
    assert_eq!(
        paths.launcher_dir(),
        joined(&["/fake/home", ".config", "Romanica Launcher"])
    );
    assert_eq!(
        paths.data_dir(),
        joined(&["/fake/appdata", ".imperiumlauncher"])
    );
}

#[test]
fn missing_environment_never_panics() {
    let paths = Paths::resolve(Platform::Linux, fake_env(&[]));
    assert_eq!(paths.launcher_dir(), Path::new("Romanica Launcher"));
    assert_eq!(paths.data_dir(), Path::new(".imperiumlauncher"));
    assert_eq!(
        paths.config_path(),
        joined(&["Romanica Launcher", "config.json"])
    );
}

#[test]
fn detect_resolves_this_machine() {
    let paths = Paths::detect();
    assert_eq!(
        paths.launcher_dir().file_name(),
        Some(std::ffi::OsStr::new("Romanica Launcher"))
    );
    assert_eq!(
        paths.data_dir().file_name(),
        Some(std::ffi::OsStr::new(".imperiumlauncher"))
    );
    assert!(paths
        .config_path()
        .ends_with("Romanica Launcher/config.json"));
    assert!(paths
        .legacy_config_path()
        .ends_with(".imperiumlauncher/config.json"));
}

#[test]
fn accessors() {
    let paths = Paths::with_roots("/launcher", "/data");
    assert_eq!(paths.launcher_dir(), Path::new("/launcher"));
    assert_eq!(paths.data_dir(), Path::new("/data"));
    assert_eq!(paths.config_path(), joined(&["/launcher", "config.json"]));
    assert_eq!(
        paths.legacy_config_path(),
        joined(&["/data", "config.json"])
    );
    assert_eq!(
        paths.distribution_cache_path(),
        joined(&["/launcher", "distribution.json"])
    );
    assert_eq!(paths.common_dir(), joined(&["/data", "common"]));
    assert_eq!(paths.instances_dir(), joined(&["/data", "instances"]));
    assert_eq!(
        paths.instance_dir("survival"),
        joined(&["/data", "instances", "survival"])
    );
    assert_eq!(paths.temp_native_folder_name(), "WCNatives");
}

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

struct Fixture {
    _dir: TempDir,
    launcher_dir: PathBuf,
    data_dir: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempdir().expect("create temp dir");
        let launcher_dir = dir.path().join("Romanica Launcher");
        let data_dir = dir.path().join(".imperiumlauncher");
        fs::create_dir_all(&launcher_dir).expect("create launcher dir");
        fs::create_dir_all(&data_dir).expect("create data dir");
        Self {
            _dir: dir,
            launcher_dir,
            data_dir,
        }
    }

    fn paths(&self) -> Paths {
        Paths::with_roots(&self.launcher_dir, &self.data_dir)
    }

    fn config_path(&self) -> PathBuf {
        self.paths().config_path()
    }

    fn legacy_path(&self) -> PathBuf {
        self.paths().legacy_config_path()
    }

    fn tmp_path(&self) -> PathBuf {
        let mut name = self.config_path().into_os_string();
        name.push(".tmp");
        PathBuf::from(name)
    }

    fn load(&self) -> config::LoadedConfig {
        config::load(&self.config_path(), &self.legacy_path(), &self.data_dir)
            .expect("load the config")
    }
}

fn read_json(path: &Path) -> Value {
    let text = fs::read_to_string(path).expect("read the config back");
    serde_json::from_str(&text).expect("the config on disk is valid JSON")
}

fn json_string(path: &Path) -> String {
    path.to_str().expect("a UTF-8 temp path").to_owned()
}

#[test]
fn defaults_match_the_js_default_config() {
    let fixture = Fixture::new();
    let cfg = LauncherConfig::defaults(&fixture.data_dir);
    let value = cfg.value();

    assert_eq!(
        value["settings"]["game"],
        json!({
            "resWidth": 1280,
            "resHeight": 720,
            "fullscreen": false,
            "autoConnect": true,
            "skipAutoConnectOnce": false,
            "launchDetached": true,
            "highDetailTextures": false,
            "effectsPackManaged": false,
            "packOptionWritesEnabled": false
        })
    );
    assert_eq!(
        value["settings"]["launcher"],
        json!({
            "allowPrerelease": false,
            "dataDirectory": json_string(&fixture.data_dir)
        })
    );
    assert_eq!(
        value["newsCache"],
        json!({ "date": null, "content": null, "dismissed": false })
    );
    assert_eq!(value["clientToken"], Value::Null);
    assert_eq!(value["selectedServer"], Value::Null);
    assert_eq!(value["selectedAccount"], Value::Null);
    assert_eq!(value["authenticationDatabase"], json!({}));
    assert_eq!(value["modConfigurations"], json!([]));
    assert_eq!(value["javaConfig"], json!({}));
    assert_eq!(value.as_object().map(|o| o.len()), Some(8));

    // The typed views report the same values.
    assert_eq!(cfg.game_settings(), GameSettings::default());
    let launcher = cfg.launcher_settings();
    assert!(!launcher.allow_prerelease);
    assert_eq!(launcher.data_directory, fixture.data_dir);
    assert_eq!(cfg.data_directory(), fixture.data_dir);
    assert_eq!(cfg.default_data_directory(), fixture.data_dir.as_path());
    assert!(launcher.extra.is_empty());
}

#[test]
fn game_and_launcher_setting_values_match_the_js() {
    let game = GameSettings::default();
    assert_eq!(game.res_width, 1280);
    assert_eq!(game.res_height, 720);
    assert!(!game.fullscreen);
    assert!(game.auto_connect);
    assert!(!game.skip_auto_connect_once);
    assert!(game.launch_detached);
    assert!(!game.high_detail_textures);
    assert!(!game.effects_pack_managed);
    assert!(!game.pack_option_writes_enabled);

    let launcher = LauncherSettings::default();
    assert!(!launcher.allow_prerelease);
    assert_eq!(launcher.data_directory, PathBuf::new());
}

#[test]
fn load_of_missing_file_creates_defaults() {
    let fixture = Fixture::new();
    let loaded = fixture.load();

    assert_eq!(loaded.outcome, LoadOutcome::Created);
    assert!(fixture.config_path().exists());
    assert!(!fixture.legacy_path().exists());
    assert!(!fixture.tmp_path().exists());
    assert_eq!(read_json(&fixture.config_path()), loaded.config.value());
    assert_eq!(
        read_json(&fixture.config_path())["settings"]["game"]["resWidth"],
        json!(1280)
    );

    // A second load takes the existing file path.
    let again = fixture.load();
    assert_eq!(again.outcome, LoadOutcome::Loaded);
    assert_eq!(again.config, loaded.config);
}

#[test]
fn load_creates_missing_launcher_directory() {
    let fixture = Fixture::new();
    let nested = fixture.launcher_dir.join("stale-root").join("deeper");
    let path = nested.join("config.json");
    let legacy = fixture.legacy_path();

    let loaded = config::load(&path, &legacy, &fixture.data_dir).expect("load");
    assert_eq!(loaded.outcome, LoadOutcome::Created);
    assert!(path.exists());
}

#[test]
fn load_moves_the_legacy_config() {
    let fixture = Fixture::new();
    let legacy_content = json!({
        "settings": { "game": { "resWidth": 1920, "resHeight": 1080 } },
        "selectedServer": "survival"
    });
    fs::write(
        fixture.legacy_path(),
        serde_json::to_string(&legacy_content).unwrap(),
    )
    .unwrap();

    let loaded = fixture.load();

    assert_eq!(loaded.outcome, LoadOutcome::MigratedFromLegacy);
    assert!(!fixture.legacy_path().exists());
    assert!(fixture.config_path().exists());
    assert_eq!(loaded.config.selected_server(), Some("survival"));
    assert_eq!(loaded.config.game_settings().res_width, 1920);
    assert_eq!(loaded.config.game_settings().res_height, 1080);
    assert!(loaded.config.game_settings().auto_connect);
    assert_eq!(loaded.config.data_directory(), fixture.data_dir);
    assert_eq!(read_json(&fixture.config_path()), loaded.config.value());

    // Loading again reads the moved file.
    let again = fixture.load();
    assert_eq!(again.outcome, LoadOutcome::Loaded);
    assert_eq!(again.config.selected_server(), Some("survival"));
}

#[test]
fn unknown_fields_survive_a_round_trip() {
    let fixture = Fixture::new();
    let original = json!({
        "settings": {
            "game": { "resWidth": 1920, "futureGameFlag": true },
            "launcher": { "allowPrerelease": true, "futureLauncherFlag": "x" },
            "futureSettings": { "a": 1 }
        },
        "newsCache": { "date": null, "content": null, "dismissed": false, "futureNews": 2 },
        "futureTopLevel": { "nested": [1, 2, 3] },
        "authenticationDatabase": { "uuid": { "accessToken": "safe:v1:abc", "extra": [1] } },
        "javaConfig": { "survival": { "minRAM": "512M", "future": true } }
    });
    fs::write(
        fixture.config_path(),
        serde_json::to_string_pretty(&original).unwrap(),
    )
    .unwrap();

    let loaded = fixture.load();
    assert_eq!(loaded.outcome, LoadOutcome::Loaded);
    let config = &loaded.config;

    assert_eq!(
        config.get("futureTopLevel"),
        Some(&json!({ "nested": [1, 2, 3] }))
    );
    assert_eq!(
        config.get("settings").and_then(|s| s.get("futureSettings")),
        Some(&json!({ "a": 1 }))
    );

    let game = config.game_settings();
    assert_eq!(game.res_width, 1920);
    assert_eq!(game.extra.get("futureGameFlag"), Some(&json!(true)));
    // Filled defaults alongside the kept value.
    assert_eq!(game.res_height, 720);

    let launcher = config.launcher_settings();
    assert!(launcher.allow_prerelease);
    assert_eq!(launcher.extra.get("futureLauncherFlag"), Some(&json!("x")));
    assert_eq!(launcher.data_directory, fixture.data_dir);

    let on_disk = read_json(&fixture.config_path());
    assert_eq!(on_disk["newsCache"]["futureNews"], json!(2));
    assert_eq!(on_disk["newsCache"]["dismissed"], json!(false));
    assert_eq!(
        on_disk["authenticationDatabase"],
        json!({ "uuid": { "accessToken": "safe:v1:abc", "extra": [1] } })
    );
    assert_eq!(
        on_disk["javaConfig"],
        json!({ "survival": { "minRAM": "512M", "future": true } })
    );
    assert_eq!(on_disk["futureTopLevel"], json!({ "nested": [1, 2, 3] }));

    // Saving the typed views keeps the unknown nested keys too.
    let mut config = loaded.config;
    let mut game = config.game_settings();
    game.res_width = 2560;
    config.set_game_settings(&game);
    config.save(&fixture.config_path()).unwrap();

    let reloaded = fixture.load();
    let game = reloaded.config.game_settings();
    assert_eq!(game.res_width, 2560);
    assert_eq!(game.extra.get("futureGameFlag"), Some(&json!(true)));
    assert_eq!(
        reloaded
            .config
            .launcher_settings()
            .extra
            .get("futureLauncherFlag"),
        Some(&json!("x"))
    );
    assert_eq!(
        reloaded.config.get("futureTopLevel"),
        Some(&json!({ "nested": [1, 2, 3] }))
    );
}

#[test]
fn missing_nested_keys_are_filled_from_defaults() {
    let fixture = Fixture::new();
    fs::write(
        fixture.config_path(),
        r#"{ "settings": { "game": { "resWidth": 1920 } } }"#,
    )
    .unwrap();

    let loaded = fixture.load();
    assert_eq!(loaded.outcome, LoadOutcome::Loaded);
    let game = loaded.config.game_settings();
    assert_eq!(game.res_width, 1920);
    assert_eq!(game.res_height, 720);
    assert!(!game.fullscreen);
    assert!(game.auto_connect);
    assert!(!game.skip_auto_connect_once);
    assert!(game.launch_detached);
    assert!(!game.high_detail_textures);
    assert!(!game.effects_pack_managed);
    assert!(!game.pack_option_writes_enabled);

    let launcher = loaded.config.launcher_settings();
    assert!(!launcher.allow_prerelease);
    assert_eq!(launcher.data_directory, fixture.data_dir);

    let on_disk = read_json(&fixture.config_path());
    assert_eq!(
        on_disk["newsCache"],
        json!({ "date": null, "content": null, "dismissed": false })
    );
    assert_eq!(on_disk["clientToken"], Value::Null);
    assert_eq!(on_disk["selectedServer"], Value::Null);
    assert_eq!(on_disk["selectedAccount"], Value::Null);
    assert_eq!(on_disk["authenticationDatabase"], json!({}));
    assert_eq!(on_disk["modConfigurations"], json!([]));
    assert_eq!(on_disk["javaConfig"], json!({}));
    assert_eq!(
        on_disk["settings"]["launcher"]["dataDirectory"],
        json!(json_string(&fixture.data_dir))
    );
    // The normalized config was saved back.
    assert_eq!(on_disk, loaded.config.value());
}

#[test]
fn wrongly_typed_known_fields_do_not_break_the_load() {
    let fixture = Fixture::new();
    fs::write(
        fixture.config_path(),
        r#"{
            "settings": { "game": { "resWidth": "1280", "fullscreen": "yes", "autoConnect": 0 } },
            "newsCache": "oops",
            "clientToken": 42,
            "selectedServer": ["x"]
        }"#,
    )
    .unwrap();

    let loaded = fixture.load();
    assert_eq!(loaded.outcome, LoadOutcome::Loaded);
    let game = loaded.config.game_settings();
    assert_eq!(game.res_width, 1280);
    assert!(!game.fullscreen);
    assert!(game.auto_connect);
    assert_eq!(loaded.config.client_token(), None);
    assert_eq!(loaded.config.selected_server(), None);

    // The original values are kept on disk, as validateKeySet keeps them.
    let on_disk = read_json(&fixture.config_path());
    assert_eq!(on_disk["settings"]["game"]["resWidth"], json!("1280"));
    assert_eq!(on_disk["newsCache"], json!("oops"));
    assert_eq!(on_disk["clientToken"], json!(42));
}

#[test]
fn corrupt_json_is_moved_aside_and_defaults_restored() {
    let fixture = Fixture::new();
    let corrupt = concat!(
        "{\n",
        "    \"settings\": {\n",
        "        \"game\": { \"resWidth\": 1920 }\n",
        "    },\n",
        "    \"clientToken\": \"tok-abc\",\n",
        "    \"selectedAccount\": \"uuid-1\",\n",
        "    \"authenticationDatabase\": {\n",
        "        \"uuid-1\": {\n",
        "            \"accessToken\": \"tok}en\\\"x\",\n",
        "            \"microsoft\": { \"refresh_token\": \"r\", \"expires_at\": 1700000000000 }\n",
        "        }\n",
        "    },\n",
        "    \"javaConfig\": {\n",
        "        \"survival\": { \"minRAM\": \"512M\" }\n",
        "    },\n",
        "    \"newsCache\": {\n",
        "        \"date\": broken\n"
    );
    // Sanity-check the fixture really is unparseable JSON.
    assert!(serde_json::from_str::<Value>(corrupt).is_err());
    fs::write(fixture.config_path(), corrupt).unwrap();

    let loaded = fixture.load();
    let backup = match &loaded.outcome {
        LoadOutcome::Recovered { backup } => backup.clone(),
        other => panic!("expected a recovered config, got {other:?}"),
    };
    let backup = backup.expect("the corrupt file was moved aside");
    assert_eq!(fs::read_to_string(&backup).unwrap(), corrupt);
    assert!(backup
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("config.json.corrupt-")));
    assert!(!fixture.tmp_path().exists());

    let config = loaded.config;
    // Salvaged, though the document was broken.
    assert_eq!(config.client_token(), Some("tok-abc"));
    assert_eq!(config.selected_account(), Some("uuid-1"));
    assert_eq!(
        config.authentication_database(),
        Some(
            json!({
                "uuid-1": {
                    "accessToken": "tok}en\"x",
                    "microsoft": { "refresh_token": "r", "expires_at": 1700000000000u64 }
                }
            })
            .as_object()
            .unwrap()
        )
    );
    assert_eq!(
        config.java_config(),
        json!({ "survival": { "minRAM": "512M" } }).as_object()
    );

    // Everything else is a fresh default.
    assert_eq!(config.game_settings(), GameSettings::default());
    assert_eq!(config.data_directory(), fixture.data_dir);
    assert_eq!(config.selected_server(), None);
    assert_eq!(
        config.get("newsCache"),
        Some(&json!({ "date": null, "content": null, "dismissed": false }))
    );

    // The new file on disk is the recovered config and loads cleanly.
    assert_eq!(read_json(&fixture.config_path()), config.value());
    let again = fixture.load();
    assert_eq!(again.outcome, LoadOutcome::Loaded);
    assert_eq!(again.config.client_token(), Some("tok-abc"));
}

#[test]
fn corrupt_json_without_salvageable_values_yields_defaults() {
    let fixture = Fixture::new();
    fs::write(fixture.config_path(), "not json at all").unwrap();

    let loaded = fixture.load();
    match &loaded.outcome {
        LoadOutcome::Recovered { backup } => {
            let backup = backup.as_ref().expect("backup");
            assert_eq!(fs::read_to_string(backup).unwrap(), "not json at all");
        }
        other => panic!("expected Recovered, got {other:?}"),
    }
    assert_eq!(loaded.config, LauncherConfig::defaults(&fixture.data_dir));
    assert_eq!(read_json(&fixture.config_path()), loaded.config.value());
}

#[test]
fn non_object_json_is_treated_as_corrupt() {
    let fixture = Fixture::new();
    fs::write(fixture.config_path(), "[]").unwrap();

    let loaded = fixture.load();
    match &loaded.outcome {
        LoadOutcome::Recovered { backup } => {
            let backup = backup.as_ref().expect("backup");
            assert_eq!(fs::read_to_string(backup).unwrap(), "[]");
        }
        other => panic!("expected Recovered, got {other:?}"),
    }
    assert_eq!(loaded.config, LauncherConfig::defaults(&fixture.data_dir));
}

#[test]
fn salvage_rejects_values_of_the_wrong_shape() {
    let fixture = Fixture::new();
    let corrupt = concat!(
        "{\n",
        "    \"clientToken\": 7,\n",
        "    \"selectedAccount\": \"kept\",\n",
        "    \"authenticationDatabase\": [1, 2],\n",
        "    \"javaConfig\": {\n",
        "        \"survival\": { \"minRAM\": \"512M\" }\n",
        "    },\n",
        "    broken"
    );
    assert!(serde_json::from_str::<Value>(corrupt).is_err());
    fs::write(fixture.config_path(), corrupt).unwrap();

    let loaded = fixture.load();
    assert!(matches!(loaded.outcome, LoadOutcome::Recovered { .. }));
    assert_eq!(loaded.config.client_token(), None);
    assert_eq!(loaded.config.selected_account(), Some("kept"));
    assert_eq!(
        loaded.config.authentication_database(),
        json!({}).as_object()
    );
    assert_eq!(
        loaded.config.java_config(),
        json!({ "survival": { "minRAM": "512M" } }).as_object()
    );
}

#[test]
fn save_is_atomic_and_leaves_no_tmp_file() {
    let fixture = Fixture::new();
    let mut cfg = LauncherConfig::defaults(&fixture.data_dir);

    cfg.save(&fixture.config_path()).unwrap();
    assert!(fixture.config_path().exists());
    assert!(!fixture.tmp_path().exists());

    let text = fs::read_to_string(fixture.config_path()).unwrap();
    assert!(
        text.contains("\n    \"settings\": {"),
        "4-space indent: {text}"
    );
    assert!(!text.ends_with('\n'));

    cfg.set_client_token(Some("token"));
    config::save(&fixture.config_path(), &cfg).unwrap();
    assert!(!fixture.tmp_path().exists());
    assert_eq!(
        read_json(&fixture.config_path())["clientToken"],
        json!("token")
    );
    assert_eq!(fs::read_dir(&fixture.launcher_dir).unwrap().count(), 1);
}

#[test]
fn typed_setters_round_trip() {
    let fixture = Fixture::new();
    let mut cfg = LauncherConfig::defaults(&fixture.data_dir);

    let mut game = cfg.game_settings();
    game.res_width = 1920;
    game.res_height = 1080;
    game.fullscreen = true;
    game.auto_connect = false;
    game.skip_auto_connect_once = true;
    game.launch_detached = false;
    game.high_detail_textures = true;
    game.effects_pack_managed = true;
    game.pack_option_writes_enabled = true;
    cfg.set_game_settings(&game);

    let mut launcher = cfg.launcher_settings();
    launcher.allow_prerelease = true;
    launcher.data_directory = fixture.data_dir.join("custom");
    cfg.set_launcher_settings(&launcher);

    cfg.set_client_token(Some("tok"));
    cfg.set_selected_server(Some("survival"));
    cfg.set_selected_account(Some("uuid-1"));
    cfg.set_authentication_database(
        json!({ "uuid-1": { "accessToken": "a" } })
            .as_object()
            .unwrap()
            .clone(),
    );
    cfg.set_java_config(
        json!({ "survival": { "maxRAM": "4G" } })
            .as_object()
            .unwrap()
            .clone(),
    );
    cfg.set_mod_configurations(vec![json!({ "id": "survival" })]);
    cfg.save(&fixture.config_path()).unwrap();

    let loaded = fixture.load();
    let config = loaded.config;
    assert_eq!(config.game_settings(), game);
    assert_eq!(
        config.launcher_settings(),
        LauncherSettings {
            allow_prerelease: true,
            data_directory: fixture.data_dir.join("custom"),
            extra: serde_json::Map::new(),
        }
    );
    assert_eq!(config.data_directory(), fixture.data_dir.join("custom"));
    assert_eq!(config.default_data_directory(), fixture.data_dir.as_path());
    assert_eq!(config.client_token(), Some("tok"));
    assert_eq!(config.selected_server(), Some("survival"));
    assert_eq!(config.selected_account(), Some("uuid-1"));
    assert_eq!(
        config.get("authenticationDatabase"),
        Some(&json!({ "uuid-1": { "accessToken": "a" } }))
    );
    assert_eq!(
        config.get("javaConfig"),
        Some(&json!({ "survival": { "maxRAM": "4G" } }))
    );
    assert_eq!(config.mod_configurations(), [json!({ "id": "survival" })]);
}

#[test]
fn data_directory_setter_keeps_other_launcher_settings() {
    let fixture = Fixture::new();
    let mut cfg = LauncherConfig::defaults(&fixture.data_dir);
    cfg.set_data_directory("/somewhere/else");

    assert_eq!(cfg.data_directory(), PathBuf::from("/somewhere/else"));
    let launcher = cfg.launcher_settings();
    assert!(!launcher.allow_prerelease);
    assert_eq!(launcher.data_directory, PathBuf::from("/somewhere/else"));
    assert_eq!(
        cfg.value()["settings"]["launcher"]["dataDirectory"],
        json!("/somewhere/else")
    );

    cfg.set_client_token(None);
    cfg.set_selected_server(None);
    cfg.set_selected_account(None);
    assert_eq!(cfg.value()["clientToken"], Value::Null);
    assert_eq!(cfg.value()["selectedAccount"], Value::Null);
    assert_eq!(cfg.value()["selectedServer"], Value::Null);
}

#[test]
fn from_value_falls_back_to_defaults_for_non_objects() {
    let fixture = Fixture::new();
    let cfg = LauncherConfig::from_value(json!([1, 2, 3]), &fixture.data_dir);
    assert_eq!(cfg, LauncherConfig::defaults(&fixture.data_dir));
    let cfg = LauncherConfig::from_value(Value::Null, &fixture.data_dir);
    assert_eq!(cfg, LauncherConfig::defaults(&fixture.data_dir));
}

#[test]
fn from_value_does_not_merge_free_form_maps_with_defaults() {
    let fixture = Fixture::new();
    let cfg = LauncherConfig::from_value(
        json!({
            "authenticationDatabase": { "uuid": { "accessToken": "a" } },
            "javaConfig": { "survival": { "minRAM": "512M" } }
        }),
        &fixture.data_dir,
    );
    assert_eq!(
        cfg.get("authenticationDatabase"),
        Some(&json!({ "uuid": { "accessToken": "a" } }))
    );
    assert_eq!(
        cfg.get("javaConfig"),
        Some(&json!({ "survival": { "minRAM": "512M" } }))
    );

    // An explicitly emptied map stays empty rather than picking up anything.
    let cfg =
        LauncherConfig::from_value(json!({ "authenticationDatabase": {} }), &fixture.data_dir);
    assert_eq!(cfg.authentication_database(), json!({}).as_object());
}
