//! Downloads a distribution index, checks the Romanica rules and verifies
//! every artifact through the resumable downloader.
//!
//! Usage:
//!   rl-distro-check [URL_OR_PATH] [--cache DIR] [--no-download] [--quiet]
//!
//! With no source it uses the live index on master.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use rl_core::distribution::{Artifact, DistroIndex, Module};
use rl_core::download::{ensure_file, fetch_text, DownloadRequest};

const MASTER_DISTRO_URL: &str =
    "https://raw.githubusercontent.com/Romanica-MC/RomanicaLauncher/master/distribution/distribution.json";

struct Options {
    source: String,
    cache_dir: PathBuf,
    download: bool,
    quiet: bool,
}

fn parse_args() -> Result<Options, String> {
    let mut source: Option<String> = None;
    let mut cache_dir = PathBuf::from(".distro-cache");
    let mut download = true;
    let mut quiet = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--cache" => {
                cache_dir = args
                    .next()
                    .map(PathBuf::from)
                    .ok_or_else(|| "--cache needs a directory".to_string())?;
            }
            "--no-download" => download = false,
            "--quiet" => quiet = true,
            "--help" | "-h" => {
                return Err(
                    "usage: rl-distro-check [URL_OR_PATH] [--cache DIR] [--no-download] [--quiet]"
                        .to_string(),
                );
            }
            other if other.starts_with("--") => return Err(format!("unknown option: {other}")),
            other => {
                if source.is_some() {
                    return Err(format!("unexpected extra argument: {other}"));
                }
                source = Some(other.to_string());
            }
        }
    }
    Ok(Options {
        source: source.unwrap_or_else(|| MASTER_DISTRO_URL.to_string()),
        cache_dir,
        download,
        quiet,
    })
}

fn load_index(source: &str) -> Result<DistroIndex, String> {
    if source.starts_with("https://") || source.starts_with("http://") {
        let text = fetch_text(source).map_err(|err| format!("could not download index: {err}"))?;
        DistroIndex::from_json(&text).map_err(|err| format!("invalid index: {err}"))
    } else {
        DistroIndex::from_path(Path::new(source))
            .map_err(|err| format!("could not load index: {err}"))
    }
}

fn cache_file_name(module: &Module, artifact: &Artifact) -> String {
    let id: String = module
        .id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let url_name = artifact
        .url
        .split('?')
        .next()
        .unwrap_or(&artifact.url)
        .rsplit('/')
        .next()
        .unwrap_or("artifact");
    let url_name = url_name.replace("%2B", "+").replace("%2b", "+");
    format!("{id}__{url_name}")
}

fn run(options: &Options) -> Result<(), String> {
    println!("source: {}", options.source);
    let index = load_index(&options.source)?;
    index
        .validate_romanica()
        .map_err(|problems| format!("index failed validation:\n  {}", problems.join("\n  ")))?;

    let server = index
        .main_server()
        .ok_or_else(|| "index has no server to verify".to_string())?;
    let modules = server.all_modules();
    let artifacts: Vec<(&Module, &Artifact)> = modules
        .iter()
        .copied()
        .filter_map(|module| module.artifact.as_ref().map(|artifact| (module, artifact)))
        .collect();
    let total_bytes: u64 = artifacts.iter().map(|(_, artifact)| artifact.size).sum();
    println!(
        "index: OK - {} module(s), {} artifact(s), {:.1} MiB, main server {} {} (Minecraft {})",
        modules.len(),
        artifacts.len(),
        total_bytes as f64 / (1024.0 * 1024.0),
        server.id,
        server.version,
        server.minecraft_version
    );
    if !options.download {
        return Ok(());
    }

    let mut verified = 0usize;
    let mut failures = Vec::new();
    for (module, artifact) in artifacts {
        let dest = options.cache_dir.join(cache_file_name(module, artifact));
        let request = DownloadRequest {
            url: &artifact.url,
            dest: &dest,
            size: Some(artifact.size),
            sha256: artifact.sha256.as_deref(),
            md5: artifact.md5.as_deref(),
        };
        match ensure_file(&request) {
            Ok(outcome) => {
                verified += 1;
                if !options.quiet {
                    let how = if outcome.already_present {
                        "cached".to_string()
                    } else if outcome.resumed_from > 0 {
                        format!(
                            "downloaded {} bytes after resuming at {}",
                            outcome.bytes_downloaded, outcome.resumed_from
                        )
                    } else {
                        format!("downloaded {} bytes", outcome.bytes_downloaded)
                    };
                    println!("  ok  {} ({how})", module.id);
                }
            }
            Err(err) => {
                failures.push(format!("{}: {err}", module.id));
                println!("  FAIL {}: {err}", module.id);
            }
        }
    }

    println!(
        "verified: {verified}/{} artifact(s), {} failure(s)",
        verified + failures.len(),
        failures.len()
    );
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} artifact(s) failed verification",
            failures.len()
        ))
    }
}

fn main() -> ExitCode {
    let options = match parse_args() {
        Ok(options) => options,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    match run(&options) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("FAILED: {message}");
            ExitCode::from(1)
        }
    }
}
