use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
struct LaunchPlan {
    java: String,
    args: Vec<String>,
    note: String,
}

#[tauri::command]
async fn read_distribution(app: AppHandle, path: Option<String>) -> Result<String, String> {
    let target = match path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => {
            let dir = app.path().resource_dir().map_err(|e| e.to_string())?;
            dir.join("distribution.json")
        }
    };
    fs::read_to_string(&target).map_err(|e| format!("read {}: {}", target.display(), e))
}

#[tauri::command]
async fn verify_file(path: String, expected_sha256: String) -> Result<bool, String> {
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let actual = hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect::<String>();
    Ok(actual.eq_ignore_ascii_case(&expected_sha256))
}

#[tauri::command]
async fn download_file(url: String, dest: String, expected_sha256: Option<String>) -> Result<String, String> {
    let response = reqwest::get(&url).await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    if let Some(parent) = PathBuf::from(&dest).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    if let Some(expected) = expected_sha256 {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let actual = hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect::<String>();
        if !actual.eq_ignore_ascii_case(&expected) {
            return Err(format!("checksum mismatch: {} != {}", actual, expected));
        }
    }
    Ok(format!("downloaded {} bytes to {}", bytes.len(), dest))
}

#[tauri::command]
fn prepare_launch(java: String, game_dir: String) -> LaunchPlan {
    LaunchPlan {
        java,
        args: vec![
            "-Xmx4G".to_string(),
            "-jar".to_string(),
            format!("{}/client.jar", game_dir),
        ],
        note: "Stub: real launch is not performed by the proof build.".to_string(),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            read_distribution,
            verify_file,
            download_file,
            prepare_launch
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
