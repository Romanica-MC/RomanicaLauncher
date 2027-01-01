use std::path::PathBuf;
use std::process::Command;

fn repo_path(relative: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join(relative)
}

fn bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_rl-distro-check"))
}

#[test]
fn validates_the_repo_distribution_index_offline() {
    let output = bin()
        .arg(repo_path("distribution/distribution.json"))
        .arg("--no-download")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("source: "), "{stdout}");
    assert!(
        stdout.contains("index: OK - 26 module(s), 26 artifact(s), 62.9 MiB, main server Romanica 1.0.0 (Minecraft 26.3)"),
        "{stdout}"
    );
    assert!(
        !stdout.contains("verified:"),
        "--no-download must not download: {stdout}"
    );
}

#[test]
fn rejects_a_missing_index_with_a_nonzero_exit() {
    let output = bin()
        .arg(repo_path("docs/does-not-exist.json"))
        .arg("--no-download")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("FAILED: could not load index"), "{stderr}");
}

#[test]
fn rejects_an_invalid_index_with_the_rule_violations() {
    let dir = tempfile::tempdir().unwrap();
    let index = dir.path().join("bad.json");
    std::fs::write(
        &index,
        r#"{"version":"1.0.0","servers":[{"id":"Romanica","name":"Romanica","version":"1","address":"a","minecraftVersion":"26.3","modules":[{"id":"net.example:mod","name":"m","type":"Library","artifact":{"size":1,"MD5":"900150983cd24fb0d6963f7d28e17f72","url":"https://example.test/m.jar"}}]}]}"#,
    )
    .unwrap();
    let output = bin().arg(&index).arg("--no-download").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("not a full group:artifact:version Maven coordinate"),
        "{stderr}"
    );
    assert!(stderr.contains("no sha256"), "{stderr}");
    assert!(
        stderr.contains("expected exactly one Fabric module"),
        "{stderr}"
    );
    assert!(!stderr.contains("verified:"), "{stderr}");
}

#[test]
fn unknown_options_exit_with_usage() {
    let output = bin().arg("--nope").output().unwrap();
    assert_eq!(output.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("unknown option: --nope"), "{stderr}");
}
