use std::collections::BTreeMap;
use std::path::PathBuf;

use rl_core::distribution::{
    is_full_maven_id, Artifact, DistributionError, DistroIndex, HashAlgorithm, ModuleType,
};

fn repo_path(relative: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join(relative)
}

fn sample_index() -> DistroIndex {
    DistroIndex::from_path(&repo_path("docs/sample_distribution.json")).unwrap()
}

fn live_index() -> DistroIndex {
    DistroIndex::from_path(&repo_path("distribution/distribution.json")).unwrap()
}

fn minimal_module(id: &str, module_type: &str, artifact: Option<&str>, sub: &str) -> String {
    let artifact = artifact
        .map(|a| format!(r#","artifact":{a}"#))
        .unwrap_or_default();
    format!(r#"{{"id":"{id}","name":"x","type":"{module_type}"{artifact},"subModules":[{sub}]}}"#)
}

fn valid_artifact() -> &'static str {
    r#"{"size":3,"MD5":"900150983cd24fb0d6963f7d28e17f72","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","url":"https://example.test/a.jar"}"#
}

fn index_with_modules(modules: Vec<String>) -> DistroIndex {
    let json = format!(
        r#"{{"version":"1.0.0","servers":[{{"id":"Romanica","name":"Romanica","description":"d","icon":"https://example.test/i.png","version":"1.0.0","address":"play.romanica.net","minecraftVersion":"26.3","mainServer":true,"autoconnect":true,"modules":[{}]}}]}}"#,
        modules.join(",")
    );
    DistroIndex::from_json(&json).unwrap()
}

#[test]
fn sample_distribution_parses_with_its_modules() {
    let index = sample_index();
    assert_eq!(index.version, "1.0.0");
    assert_eq!(index.servers.len(), 4);
    assert_eq!(
        index.rss.as_deref(),
        Some("https://forum.westeroscraft.com/forum/news.2/index.rss")
    );
    assert_eq!(
        index.java.as_ref().and_then(|j| j.oracle.as_deref()),
        Some("http://www.oracle.com/technetwork/java/javase/downloads/jre8-downloads-2133155.html")
    );

    let server = index.main_server().unwrap();
    assert_eq!(server.id, "WesterosCraft-1.11.2");
    assert_eq!(server.minecraft_version, "1.11.2");
    assert!(server.main_server);
    assert!(server.autoconnect);
    assert!(server.java_options.is_none());

    let modules = server.all_modules();
    let mut counts: BTreeMap<ModuleType, usize> = BTreeMap::new();
    for module in &modules {
        *counts.entry(module.module_type).or_default() += 1;
    }
    assert_eq!(modules.len(), 36);
    assert_eq!(counts.get(&ModuleType::ForgeHosted), Some(&1));
    assert_eq!(counts.get(&ModuleType::Library), Some(&18));
    assert_eq!(counts.get(&ModuleType::ForgeMod), Some(&8));
    assert_eq!(counts.get(&ModuleType::File), Some(&7));
    assert_eq!(counts.get(&ModuleType::LiteLoader), Some(&1));
    assert_eq!(counts.get(&ModuleType::LiteMod), Some(&1));
    assert_eq!(counts.get(&ModuleType::VersionManifest), None);
    assert_eq!(counts.get(&ModuleType::Fabric), None);

    let mut all_counts: BTreeMap<ModuleType, usize> = BTreeMap::new();
    for server in &index.servers {
        for module in server.all_modules() {
            *all_counts.entry(module.module_type).or_default() += 1;
        }
    }
    assert_eq!(all_counts.values().sum::<usize>(), 139);
    assert_eq!(all_counts.get(&ModuleType::ForgeHosted), Some(&4));
    assert_eq!(all_counts.get(&ModuleType::Library), Some(&81));

    let forge = server
        .modules
        .iter()
        .find(|m| m.module_type == ModuleType::ForgeHosted)
        .unwrap();
    assert_eq!(forge.id, "net.minecraftforge:forge:1.11.2-13.20.1.2429");
    assert!(!forge.sub_modules.is_empty());
    let artifact = forge.artifact.as_ref().unwrap();
    assert_eq!(artifact.size, 4450992);
    assert_eq!(
        artifact.md5.as_deref(),
        Some("3fcc9b0104f0261397d3cc897e55a1c5")
    );
    assert_eq!(artifact.sha256, None);
    assert_eq!(
        artifact.expected_hash(),
        Some((HashAlgorithm::Md5, "3fcc9b0104f0261397d3cc897e55a1c5"))
    );

    let file_module = modules
        .iter()
        .find(|m| m.module_type == ModuleType::File)
        .unwrap();
    assert!(file_module.artifact.as_ref().unwrap().path.is_some());
}

#[test]
fn live_distribution_parses_and_satisfies_the_romanica_rules() {
    let index = live_index();
    assert_eq!(index.validate_romanica(), Ok(()));

    let server = index.main_server().unwrap();
    assert_eq!(server.id, "Romanica");
    assert_eq!(server.version, "1.0.0");
    assert_eq!(server.minecraft_version, "26.3");
    assert_eq!(server.address, "play.romanica.net");
    assert!(server.autoconnect);
    assert_eq!(
        index.server("Romanica").map(|s| s.id.as_str()),
        Some("Romanica")
    );
    assert!(index.server("Missing").is_none());

    let options = server.java_options.as_ref().unwrap();
    assert_eq!(options.supported.as_deref(), Some(">=25"));
    assert_eq!(options.suggested_major, Some(25));
    assert_eq!(options.distribution.as_deref(), Some("TEMURIN"));
    let ram = options.ram.as_ref().unwrap();
    assert_eq!(ram.recommended, Some(4096));
    assert_eq!(ram.minimum, Some(2048));

    let modules = server.all_modules();
    assert_eq!(modules.len(), 26);
    let mut counts: BTreeMap<ModuleType, usize> = BTreeMap::new();
    for module in &modules {
        *counts.entry(module.module_type).or_default() += 1;
    }
    assert_eq!(counts.get(&ModuleType::Fabric), Some(&1));
    assert_eq!(counts.get(&ModuleType::VersionManifest), Some(&1));
    assert_eq!(counts.get(&ModuleType::Library), Some(&6));
    assert_eq!(counts.get(&ModuleType::FabricMod), Some(&18));
    assert_eq!(counts.get(&ModuleType::File), None);

    let fabric = server.fabric_loader().unwrap();
    assert_eq!(fabric.id, "net.fabricmc:fabric-loader:0.20.1");
    assert!(fabric
        .sub_modules
        .iter()
        .any(|m| m.module_type == ModuleType::VersionManifest));
    assert!(server.version_manifest().is_some());

    for module in &modules {
        let artifact = module.artifact.as_ref().unwrap();
        let (algo, hash) = artifact.expected_hash().unwrap();
        assert_eq!(
            algo,
            HashAlgorithm::Sha256,
            "{} should verify with sha256",
            module.id
        );
        assert_eq!(hash.len(), 64);
        assert_eq!(artifact.md5.as_ref().map(|m| m.len()), Some(32));
        assert!(artifact.url.starts_with("https://"));
    }
}

#[test]
fn main_server_falls_back_to_the_first_server() {
    let json = r#"{"version":"1.0.0","servers":[
        {"id":"A","modules":[]},
        {"id":"B","mainServer":true,"modules":[]},
        {"id":"C","modules":[]}
    ]}"#;
    let index = DistroIndex::from_json(json).unwrap();
    assert_eq!(index.main_server().unwrap().id, "B");

    let json = r#"{"version":"1.0.0","servers":[{"id":"A","modules":[]},{"id":"B","modules":[]}]}"#;
    let index = DistroIndex::from_json(json).unwrap();
    assert_eq!(index.main_server().unwrap().id, "A");
    assert_eq!(index.main_server_modules().len(), 0);

    let empty = DistroIndex::from_json(r#"{"servers":[]}"#).unwrap();
    assert!(empty.main_server().is_none());
}

#[test]
fn malformed_and_missing_indexes_report_errors() {
    let err = DistroIndex::from_json("{not json").unwrap_err();
    assert!(matches!(err, DistributionError::Json(_)));

    let missing = repo_path("docs/definitely-not-a-distribution.json");
    let err = DistroIndex::from_path(&missing).unwrap_err();
    assert!(matches!(err, DistributionError::Io { .. }));
}

#[test]
fn maven_ids_need_three_non_empty_parts() {
    assert!(is_full_maven_id("net.fabricmc:fabric-loader:0.20.1"));
    assert!(is_full_maven_id(
        "org.scala-lang:scala-library:2.11.1@jar.pack.xz"
    ));
    assert!(is_full_maven_id(
        "net.imperiummc:imperium-client:0.2.0-beta.27"
    ));
    assert!(!is_full_maven_id("net.fabricmc:fabric-loader"));
    assert!(!is_full_maven_id("net.fabricmc:fabric-loader:"));
    assert!(!is_full_maven_id(":fabric-loader:0.20.1"));
    assert!(!is_full_maven_id("::"));
    assert!(!is_full_maven_id("resourcepacks/pack.zip"));
}

#[test]
fn a_valid_minimal_fabric_index_passes_validation() {
    let manifest = minimal_module(
        "fabric-loader-0.20.1-26.3",
        "VersionManifest",
        Some(valid_artifact()),
        "",
    );
    let fabric = minimal_module(
        "net.fabricmc:fabric-loader:0.20.1",
        "Fabric",
        Some(valid_artifact()),
        &manifest,
    );
    let index = index_with_modules(vec![fabric]);
    assert_eq!(index.validate_romanica(), Ok(()));

    let shown = index.main_server_modules();
    assert_eq!(shown.len(), 2);
    assert_eq!(
        shown.iter().map(|m| m.module_type).collect::<Vec<_>>(),
        vec![ModuleType::Fabric, ModuleType::VersionManifest]
    );
    assert_eq!(shown[0].artifacts().len(), 2);
    assert_eq!(shown[1].artifacts().len(), 1);
}

#[test]
fn validation_flags_each_romanica_rule_violation() {
    let manifest = minimal_module(
        "fabric-loader-0.20.1-26.3",
        "VersionManifest",
        Some(valid_artifact()),
        "",
    );
    let fabric = minimal_module(
        "net.fabricmc:fabric-loader:0.20.1",
        "Fabric",
        Some(valid_artifact()),
        &manifest,
    );
    let legacy_artifact =
        r#"{"size":3,"MD5":"900150983cd24fb0d6963f7d28e17f72","url":"http://example.test/a.jar"}"#;
    let bad_lib = minimal_module(
        "net.fabricmc:no-version",
        "Library",
        Some(legacy_artifact),
        "",
    );
    let lock = minimal_module(
        "net.fabricmc:fabric-loader:",
        "Library",
        Some(valid_artifact()),
        "",
    );
    let filed = minimal_module("resourcepacks/pack.zip", "File", Some(legacy_artifact), "");
    let index = index_with_modules(vec![fabric, bad_lib, lock, filed]);

    let problems = index.validate_romanica().unwrap_err();
    let joined = problems.join("\n");
    assert!(
        joined.contains("not a full group:artifact:version"),
        "{joined}"
    );
    assert!(joined.contains("no sha256"), "{joined}");
    assert!(joined.contains("not https"), "{joined}");
    assert!(joined.contains("File artifact has no path"), "{joined}");
    assert!(
        !joined.contains("expected exactly one Fabric module"),
        "{joined}"
    );
    assert!(!joined.contains("no VersionManifest submodule"), "{joined}");
}

#[test]
fn validation_flags_a_missing_or_duplicated_fabric_loader() {
    let none = index_with_modules(vec![]);
    assert!(none
        .validate_romanica()
        .unwrap_err()
        .iter()
        .any(|p| p.contains("expected exactly one Fabric module")));

    let two = index_with_modules(vec![
        minimal_module(
            "net.fabricmc:fabric-loader:0.20.1",
            "Fabric",
            Some(valid_artifact()),
            "",
        ),
        minimal_module(
            "net.fabricmc:fabric-loader:0.20.2",
            "Fabric",
            Some(valid_artifact()),
            "",
        ),
    ]);
    assert!(two
        .validate_romanica()
        .unwrap_err()
        .iter()
        .any(|p| p.contains("found 2")));

    let unknown = index_with_modules(vec![minimal_module(
        "net.example:mod:1.0.0",
        "Mystery",
        Some(valid_artifact()),
        "",
    )]);
    assert!(unknown
        .validate_romanica()
        .unwrap_err()
        .iter()
        .any(|p| p.contains("unknown module type")));

    let no_artifact = index_with_modules(vec![minimal_module(
        "net.example:mod:1.0.0",
        "Library",
        None,
        "",
    )]);
    assert!(no_artifact
        .validate_romanica()
        .unwrap_err()
        .iter()
        .any(|p| p.contains("no artifact declared")));
}

#[test]
fn validation_flags_bad_java_options_and_multiple_main_servers() {
    let json = r#"{"version":"1.0.0","servers":[
        {"id":"A","name":"A","version":"1","address":"a","minecraftVersion":"26.3","mainServer":true,
         "javaOptions":{"supported":">=25","suggestedMajor":25,"distribution":"TEMURIN","ram":{"recommended":4096,"minimum":2048}},
         "modules":[{"id":"net.fabricmc:fabric-loader:0.20.1","name":"f","type":"Fabric","artifact":{"size":3,"MD5":"900150983cd24fb0d6963f7d28e17f72","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","url":"https://example.test/a.jar"},"subModules":[{"id":"fabric-loader-0.20.1-26.3","name":"m","type":"VersionManifest","artifact":{"size":3,"MD5":"900150983cd24fb0d6963f7d28e17f72","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","url":"https://example.test/a.jar"}}]}]},
        {"id":"B","name":"B","version":"1","address":"b","minecraftVersion":"26.3","mainServer":true,
         "javaOptions":{"supported":">=25"},"modules":[]}
    ]}"#;
    let index = DistroIndex::from_json(json).unwrap();
    let problems = index.validate_romanica().unwrap_err().join("\n");
    assert!(
        problems.contains("marks 2 servers as mainServer"),
        "{problems}"
    );
    assert!(
        problems.contains("supported is set without suggestedMajor"),
        "{problems}"
    );
    assert!(
        problems.contains("server B: expected exactly one Fabric module"),
        "{problems}"
    );

    let legacy = r#"{"version":"1.0.0","servers":[{"id":"A","name":"A","version":"1","address":"a","minecraftVersion":"26.3","modules":[]}]}"#;
    let index = DistroIndex::from_json(legacy).unwrap();
    let problems = index.validate_romanica().unwrap_err().join("\n");
    assert!(
        problems.contains("expected exactly one Fabric module, found 0"),
        "{problems}"
    );
}

#[test]
fn switchable_modules_and_hash_selection() {
    let json = r#"{"servers":[{"id":"S","modules":[
        {"id":"net.example:required:1.0.0","name":"r","type":"FabricMod","required":{"value":true,"def":true},"artifact":{"size":1,"MD5":"900150983cd24fb0d6963f7d28e17f72","url":"https://example.test/r.jar"}},
        {"id":"net.example:optional:1.0.0","name":"o","type":"FabricMod","required":{"value":false,"def":false},"artifact":{"size":1,"MD5":"900150983cd24fb0d6963f7d28e17f72","url":"https://example.test/o.jar"}},
        {"id":"net.example:plain:1.0.0","name":"p","type":"Library","artifact":{"size":1,"MD5":"900150983cd24fb0d6963f7d28e17f72","url":"https://example.test/p.jar"}}
    ]}]}"#;
    let index = DistroIndex::from_json(json).unwrap();
    let modules = index.main_server_modules();
    assert!(!modules[0].is_switchable());
    assert!(modules[1].is_switchable());
    assert!(!modules[2].is_switchable());

    let old = Artifact {
        size: 1,
        md5: Some("900150983cd24fb0d6963f7d28e17f72".into()),
        sha256: None,
        url: "https://example.test/a".into(),
        path: None,
    };
    assert_eq!(
        old.expected_hash().map(|(a, _)| a),
        Some(HashAlgorithm::Md5)
    );

    let both = Artifact {
        sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into()),
        ..old.clone()
    };
    assert_eq!(
        both.expected_hash().map(|(a, _)| a),
        Some(HashAlgorithm::Sha256)
    );

    let neither = Artifact {
        md5: None,
        sha256: None,
        ..old
    };
    assert_eq!(neither.expected_hash(), None);
}
