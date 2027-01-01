//! Resumable, verified downloads for the distribution index and its artifacts.
//!
//! Every file is validated by size and by sha256 (falling back to MD5 when the
//! index declares no sha256), exactly as `docs/distribution-index.md` states.

use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use crate::hash::{hash_matches, md5_file, sha256_file};

const CHUNK_SIZE: usize = 64 * 1024;
const MAX_ATTEMPTS: u32 = 3;
const RETRY_DELAY: Duration = Duration::from_millis(150);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);

pub struct DownloadRequest<'a> {
    pub url: &'a str,
    pub dest: &'a Path,
    pub size: Option<u64>,
    pub sha256: Option<&'a str>,
    pub md5: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadOutcome {
    pub already_present: bool,
    pub resumed_from: u64,
    pub bytes_downloaded: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    #[error("I/O error on {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("request to {url} failed: {source}")]
    Transport {
        url: String,
        #[source]
        source: Box<ureq::Transport>,
    },
    #[error("unexpected HTTP status {status} from {url}")]
    HttpStatus { url: String, status: u16 },
    #[error("unexpected Content-Range {value:?} from {url}")]
    BadContentRange { url: String, value: String },
    #[error("size mismatch for {path}: expected {expected} bytes, found {actual}")]
    SizeMismatch {
        path: PathBuf,
        expected: u64,
        actual: u64,
    },
    #[error("{algorithm} mismatch for {path}: expected {expected}, found {actual}")]
    HashMismatch {
        path: PathBuf,
        algorithm: &'static str,
        expected: String,
        actual: String,
    },
}

/// Ensure `request.dest` exists and matches the declared size and hash,
/// downloading it (resuming a `.part` file when one is present) if needed.
pub fn ensure_file(request: &DownloadRequest<'_>) -> Result<DownloadOutcome, DownloadError> {
    let dest = request.dest;

    if dest.exists() {
        if verify_file(request, dest).is_ok() {
            return Ok(DownloadOutcome {
                already_present: true,
                resumed_from: 0,
                bytes_downloaded: 0,
            });
        }
        remove_if_exists(dest)?;
    }

    let part = part_path(dest);
    if let Some(parent) = dest.parent() {
        create_dir(parent)?;
    }

    if let Some(size) = request.size {
        if let Ok(metadata) = fs::metadata(&part) {
            if metadata.len() > size {
                remove_if_exists(&part)?;
            } else if metadata.len() == size {
                return verify_and_promote(request, &part, dest, 0, 0);
            }
        }
    }

    let agent = build_agent();
    let mut last_error: Option<DownloadError> = None;

    for attempt in 1..=MAX_ATTEMPTS {
        if attempt > 1 {
            thread::sleep(RETRY_DELAY * (attempt - 1));
        }

        let existing = file_len(&part);
        let response = match send(&agent, request.url, existing) {
            Ok(response) => response,
            Err(err) => match *err {
                ureq::Error::Status(416, _) => {
                    if request.size == Some(existing) && existing > 0 {
                        return verify_and_promote(request, &part, dest, 0, 0);
                    }
                    remove_if_exists(&part)?;
                    last_error = Some(DownloadError::HttpStatus {
                        url: request.url.to_string(),
                        status: 416,
                    });
                    continue;
                }
                ureq::Error::Status(status, _) => {
                    return Err(DownloadError::HttpStatus {
                        url: request.url.to_string(),
                        status,
                    });
                }
                ureq::Error::Transport(source) => {
                    last_error = Some(DownloadError::Transport {
                        url: request.url.to_string(),
                        source: Box::new(source),
                    });
                    continue;
                }
            },
        };

        let status = response.status();
        let resumed_from = match status {
            206 => {
                let content_range = response.header("Content-Range").unwrap_or("").to_string();
                match parse_content_range_start(&content_range) {
                    Some(start) if start == existing => existing,
                    _ => {
                        remove_if_exists(&part)?;
                        last_error = Some(DownloadError::BadContentRange {
                            url: request.url.to_string(),
                            value: content_range,
                        });
                        continue;
                    }
                }
            }
            200 => 0,
            other => {
                return Err(DownloadError::HttpStatus {
                    url: request.url.to_string(),
                    status: other,
                });
            }
        };

        match stream_response(response, &part, resumed_from > 0) {
            Ok(bytes_downloaded) => {
                return verify_and_promote(request, &part, dest, resumed_from, bytes_downloaded);
            }
            Err(source) => {
                last_error = Some(DownloadError::Io {
                    path: part.clone(),
                    source,
                });
            }
        }
    }

    Err(last_error.unwrap_or_else(|| DownloadError::HttpStatus {
        url: request.url.to_string(),
        status: 0,
    }))
}

/// Fetch a small text resource (the distribution index) into memory.
pub fn fetch_text(url: &str) -> Result<String, DownloadError> {
    let agent = build_agent();
    let mut last_error: Option<DownloadError> = None;

    for attempt in 1..=MAX_ATTEMPTS {
        if attempt > 1 {
            thread::sleep(RETRY_DELAY * (attempt - 1));
        }

        let response = match agent.get(url).call() {
            Ok(response) => response,
            Err(ureq::Error::Status(status, _)) if status >= 500 => {
                last_error = Some(DownloadError::HttpStatus {
                    url: url.to_string(),
                    status,
                });
                continue;
            }
            Err(ureq::Error::Status(status, _)) => {
                return Err(DownloadError::HttpStatus {
                    url: url.to_string(),
                    status,
                });
            }
            Err(ureq::Error::Transport(source)) => {
                last_error = Some(DownloadError::Transport {
                    url: url.to_string(),
                    source: Box::new(source),
                });
                continue;
            }
        };

        let status = response.status();
        if !(200..300).contains(&status) {
            return Err(DownloadError::HttpStatus {
                url: url.to_string(),
                status,
            });
        }

        let mut body = String::new();
        match response.into_reader().read_to_string(&mut body) {
            Ok(_) => return Ok(body),
            Err(source) => {
                last_error = Some(DownloadError::Io {
                    path: PathBuf::from(url),
                    source,
                });
            }
        }
    }

    Err(last_error.unwrap_or_else(|| DownloadError::HttpStatus {
        url: url.to_string(),
        status: 0,
    }))
}

fn build_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout_read(READ_TIMEOUT)
        .timeout_write(WRITE_TIMEOUT)
        .build()
}

fn send(agent: &ureq::Agent, url: &str, offset: u64) -> Result<ureq::Response, Box<ureq::Error>> {
    let request = agent.get(url);
    let request = if offset > 0 {
        request.set("Range", &format!("bytes={offset}-"))
    } else {
        request
    };
    request.call().map_err(Box::new)
}

/// Stream a response body into the `.part` file, returning the bytes taken
/// from the network.
fn stream_response(response: ureq::Response, part: &Path, append: bool) -> io::Result<u64> {
    let mut reader = response.into_reader();
    let mut file = if append {
        OpenOptions::new().append(true).open(part)?
    } else {
        OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(part)?
    };

    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut written: u64 = 0;
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])?;
        written += read as u64;
    }
    file.flush()?;
    Ok(written)
}

fn verify_and_promote(
    request: &DownloadRequest<'_>,
    part: &Path,
    dest: &Path,
    resumed_from: u64,
    bytes_downloaded: u64,
) -> Result<DownloadOutcome, DownloadError> {
    if let Err(error) = verify_file(request, part) {
        remove_if_exists(part)?;
        return Err(error);
    }

    if let Some(parent) = dest.parent() {
        create_dir(parent)?;
    }

    if let Err(source) = fs::rename(part, dest) {
        if dest.exists() {
            remove_if_exists(dest)?;
            fs::rename(part, dest).map_err(|source| DownloadError::Io {
                path: dest.to_path_buf(),
                source,
            })?;
        } else {
            return Err(DownloadError::Io {
                path: dest.to_path_buf(),
                source,
            });
        }
    }

    Ok(DownloadOutcome {
        already_present: false,
        resumed_from,
        bytes_downloaded,
    })
}

fn verify_file(request: &DownloadRequest<'_>, path: &Path) -> Result<(), DownloadError> {
    let actual_size = fs::metadata(path)
        .map_err(|source| DownloadError::Io {
            path: path.to_path_buf(),
            source,
        })?
        .len();

    if let Some(expected) = request.size {
        if actual_size != expected {
            return Err(DownloadError::SizeMismatch {
                path: path.to_path_buf(),
                expected,
                actual: actual_size,
            });
        }
    }

    if let Some(expected) = request.sha256 {
        let actual = sha256_file(path).map_err(|source| DownloadError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        if !hash_matches(expected, &actual) {
            return Err(DownloadError::HashMismatch {
                path: path.to_path_buf(),
                algorithm: "sha256",
                expected: expected.to_string(),
                actual,
            });
        }
    } else if let Some(expected) = request.md5 {
        let actual = md5_file(path).map_err(|source| DownloadError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        if !hash_matches(expected, &actual) {
            return Err(DownloadError::HashMismatch {
                path: path.to_path_buf(),
                algorithm: "md5",
                expected: expected.to_string(),
                actual,
            });
        }
    }

    Ok(())
}

fn part_path(dest: &Path) -> PathBuf {
    let mut name: OsString = dest.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path)
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

fn remove_if_exists(path: &Path) -> Result<(), DownloadError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(source) if source.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(DownloadError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

fn create_dir(path: &Path) -> Result<(), DownloadError> {
    if path.as_os_str().is_empty() {
        return Ok(());
    }
    fs::create_dir_all(path).map_err(|source| DownloadError::Io {
        path: path.to_path_buf(),
        source,
    })
}

/// Parse the first byte position of a `Content-Range: bytes <start>-<end>/<total>` header.
fn parse_content_range_start(value: &str) -> Option<u64> {
    let rest = value.trim().strip_prefix("bytes ")?;
    let (start, _) = rest.split_once('-')?;
    start.trim().parse().ok()
}
