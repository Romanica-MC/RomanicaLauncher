//! Integration tests for the resumable downloader, driven by a tiny local
//! HTTP server built on `std::net::TcpListener`.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use md5::Md5;
use rl_core::download::{ensure_file, fetch_text, DownloadError, DownloadRequest};
use sha2::{Digest, Sha256};
use tempfile::TempDir;

#[derive(Debug, Clone)]
struct RecordedRequest {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl RecordedRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    fn range_start(&self) -> Option<u64> {
        let value = self.header("range")?;
        let rest = value.trim().strip_prefix("bytes=")?;
        rest.strip_suffix('-')?.parse().ok()
    }
}

type Handler = dyn Fn(&RecordedRequest, &mut TcpStream) + Send + Sync;

struct TestServer {
    addr: SocketAddr,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl TestServer {
    fn start<F>(handler: F) -> TestServer
    where
        F: Fn(&RecordedRequest, &mut TcpStream) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();

        let requests: Arc<Mutex<Vec<RecordedRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let handler: Arc<Handler> = Arc::new(handler);

        let thread_requests = Arc::clone(&requests);
        let thread_stop = Arc::clone(&stop);
        let thread = thread::spawn(move || loop {
            if thread_stop.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                    let request = match read_request(&stream) {
                        Some(request) => request,
                        None => continue,
                    };
                    thread_requests.lock().unwrap().push(request.clone());
                    handler(&request, &mut stream);
                    let _ = stream.flush();
                    let _ = stream.shutdown(Shutdown::Both);
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                }
                Err(_) => break,
            }
        });

        TestServer {
            addr,
            requests,
            stop,
            thread: Some(thread),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("http://{}{}", self.addr, path)
    }

    fn requests(&self) -> Vec<RecordedRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn read_request(stream: &TcpStream) -> Option<RecordedRequest> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    if reader.read_line(&mut line).ok()? == 0 {
        return None;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();

    let mut headers = Vec::new();
    loop {
        let mut header_line = String::new();
        if reader.read_line(&mut header_line).ok()? == 0 {
            break;
        }
        let trimmed = header_line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }

    Some(RecordedRequest {
        method,
        target,
        headers,
    })
}

fn write_head(stream: &mut TcpStream, status: u16, reason: &str, headers: &[(&str, String)]) {
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).unwrap();
    stream.flush().unwrap();
}

fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    headers: &[(&str, String)],
    body: &[u8],
) {
    let mut all: Vec<(&str, String)> = headers.to_vec();
    all.push(("Content-Length", body.len().to_string()));
    write_head(stream, status, reason, &all);
    stream.write_all(body).unwrap();
    stream.flush().unwrap();
}

/// Serve `payload`, honouring `Range: bytes=N-` with a 206 when asked to.
fn serve_payload(
    stream: &mut TcpStream,
    request: &RecordedRequest,
    payload: &[u8],
    honor_range: bool,
) {
    if honor_range {
        if let Some(start) = request.range_start() {
            if start < payload.len() as u64 {
                let body = &payload[start as usize..];
                respond(
                    stream,
                    206,
                    "Partial Content",
                    &[
                        (
                            "Content-Range",
                            format!(
                                "bytes {start}-{}/{}",
                                payload.len() as u64 - 1,
                                payload.len()
                            ),
                        ),
                        ("Accept-Ranges", "bytes".to_string()),
                    ],
                    body,
                );
                return;
            }
            write_head(
                stream,
                416,
                "Range Not Satisfiable",
                &[
                    ("Content-Range", format!("bytes */{}", payload.len())),
                    ("Content-Length", "0".to_string()),
                ],
            );
            return;
        }
    }
    respond(
        stream,
        200,
        "OK",
        &[("Accept-Ranges", "bytes".to_string())],
        payload,
    );
}

fn payload(len: usize) -> Vec<u8> {
    (0..len).map(|index| (index * 31 % 251) as u8).collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn md5_hex(bytes: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn part_of(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

fn temp_dir() -> TempDir {
    tempfile::tempdir().unwrap()
}

#[test]
fn fresh_download_verifies_and_sends_no_range() {
    let body = payload(10_000);
    let digest = sha256_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("nested").join("file.bin");
    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert!(!outcome.already_present);
    assert_eq!(outcome.resumed_from, 0);
    assert_eq!(outcome.bytes_downloaded, body.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "GET");
    assert_eq!(requests[0].target, "/file.bin");
    assert_eq!(requests[0].header("range"), None);
}

#[test]
fn resume_appends_from_existing_part_file() {
    let body = payload(12_000);
    let digest = sha256_hex(&body);
    let split = 4_096;
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    fs::write(part_of(&dest), &body[..split]).unwrap();

    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert!(!outcome.already_present);
    assert_eq!(outcome.resumed_from, split as u64);
    assert_eq!(outcome.bytes_downloaded, (body.len() - split) as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].header("range"),
        Some(format!("bytes={split}-").as_str())
    );
}

#[test]
fn server_ignoring_range_restarts_from_zero() {
    let body = payload(9_000);
    let digest = sha256_hex(&body);
    let split = 3_000;
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, false)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    fs::write(part_of(&dest), &body[..split]).unwrap();

    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert_eq!(outcome.resumed_from, 0);
    assert_eq!(outcome.bytes_downloaded, body.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());
}

#[test]
fn existing_valid_destination_skips_the_network() {
    let body = payload(5_000);
    let digest = sha256_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    fs::write(&dest, &body).unwrap();

    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert!(outcome.already_present);
    assert_eq!(outcome.resumed_from, 0);
    assert_eq!(outcome.bytes_downloaded, 0);
    assert_eq!(fs::read(&dest).unwrap(), body);

    thread::sleep(Duration::from_millis(50));
    assert!(server.requests().is_empty());
}

#[test]
fn existing_corrupt_destination_is_redownloaded() {
    let body = payload(6_000);
    let digest = sha256_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let mut corrupt = body.clone();
    corrupt[10] ^= 0xff;
    fs::write(&dest, &corrupt).unwrap();

    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert!(!outcome.already_present);
    assert_eq!(outcome.bytes_downloaded, body.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn sha256_mismatch_removes_partial_and_leaves_no_destination() {
    let body = payload(2_000);
    let wrong = "0".repeat(64);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&wrong),
        md5: None,
    };

    match ensure_file(&request) {
        Err(DownloadError::HashMismatch {
            algorithm, path, ..
        }) => {
            assert_eq!(algorithm, "sha256");
            assert_eq!(path, part_of(&dest));
        }
        other => panic!("expected a hash mismatch, got {other:?}"),
    }
    assert!(!dest.exists());
    assert!(!part_of(&dest).exists());
}

#[test]
fn size_mismatch_removes_partial_and_leaves_no_destination() {
    let body = payload(2_000);
    let digest = sha256_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64 + 1),
        sha256: Some(&digest),
        md5: None,
    };

    match ensure_file(&request) {
        Err(DownloadError::SizeMismatch {
            expected, actual, ..
        }) => {
            assert_eq!(expected, body.len() as u64 + 1);
            assert_eq!(actual, body.len() as u64);
        }
        other => panic!("expected a size mismatch, got {other:?}"),
    }
    assert!(!dest.exists());
    assert!(!part_of(&dest).exists());
}

#[test]
fn md5_is_used_when_sha256_is_absent() {
    let body = payload(3_000);
    let md5 = md5_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: None,
        md5: Some(&md5),
    };

    let outcome = ensure_file(&request).unwrap();
    assert_eq!(outcome.bytes_downloaded, body.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);

    let wrong = "f".repeat(32);
    let bad_dest = dir.path().join("bad.bin");
    let bad_request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &bad_dest,
        size: None,
        sha256: None,
        md5: Some(&wrong),
    };
    match ensure_file(&bad_request) {
        Err(DownloadError::HashMismatch { algorithm, .. }) => assert_eq!(algorithm, "md5"),
        other => panic!("expected an md5 mismatch, got {other:?}"),
    }
    assert!(!bad_dest.exists());
    assert!(!part_of(&bad_dest).exists());
}

#[test]
fn truncated_response_is_retried_on_a_new_connection() {
    let body = payload(20_000);
    let digest = sha256_hex(&body);
    let connections = Arc::new(AtomicUsize::new(0));
    let server = TestServer::start({
        let body = body.clone();
        let connections = Arc::clone(&connections);
        move |request, stream| {
            let index = connections.fetch_add(1, Ordering::SeqCst);
            let start = request.range_start().unwrap_or(0) as usize;
            let remaining = &body[start..];
            if index == 0 {
                write_head(
                    stream,
                    200,
                    "OK",
                    &[("Content-Length", body.len().to_string())],
                );
                let partial = body.len() / 2;
                stream.write_all(&body[..partial]).unwrap();
                stream.flush().unwrap();
                return;
            }
            respond(
                stream,
                206,
                "Partial Content",
                &[(
                    "Content-Range",
                    format!("bytes {start}-{}/{}", body.len() - 1, body.len()),
                )],
                remaining,
            );
        }
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: Some(body.len() as u64),
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert!(!outcome.already_present);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());

    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].header("range"), None);
    let resumed_from = (body.len() / 2) as u64;
    assert_eq!(
        requests[1].header("range"),
        Some(format!("bytes={resumed_from}-").as_str())
    );
}

#[test]
fn range_not_satisfiable_restarts_from_zero() {
    let body = payload(4_000);
    let digest = sha256_hex(&body);
    let server = TestServer::start({
        let body = body.clone();
        move |request, stream| serve_payload(stream, request, &body, true)
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    fs::write(part_of(&dest), &body).unwrap();

    let request = DownloadRequest {
        url: &server.url("/file.bin"),
        dest: &dest,
        size: None,
        sha256: Some(&digest),
        md5: None,
    };

    let outcome = ensure_file(&request).unwrap();
    assert_eq!(outcome.resumed_from, 0);
    assert_eq!(outcome.bytes_downloaded, body.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), body);
    assert!(!part_of(&dest).exists());

    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0].header("range"),
        Some(format!("bytes={}-", body.len()).as_str())
    );
    assert_eq!(requests[1].header("range"), None);
}

#[test]
fn missing_remote_file_is_reported_as_http_status() {
    let server = TestServer::start(|_request, stream| {
        respond(stream, 404, "Not Found", &[], b"nope");
    });

    let dir = temp_dir();
    let dest = dir.path().join("file.bin");
    let url = server.url("/missing.bin");
    let request = DownloadRequest {
        url: &url,
        dest: &dest,
        size: None,
        sha256: None,
        md5: None,
    };

    match ensure_file(&request) {
        Err(DownloadError::HttpStatus { status, .. }) => assert_eq!(status, 404),
        other => panic!("expected an HTTP status error, got {other:?}"),
    }
    assert!(!dest.exists());
    assert!(!part_of(&dest).exists());
}

#[test]
fn fetch_text_returns_the_body() {
    let body = b"{\"version\":\"1.0.0\",\"modules\":[]}";
    let server = TestServer::start(move |_request, stream| {
        respond(
            stream,
            200,
            "OK",
            &[("Content-Type", "application/json".to_string())],
            body,
        );
    });

    let text = fetch_text(&server.url("/index.json")).unwrap();
    assert_eq!(text, String::from_utf8(body.to_vec()).unwrap());
}

#[test]
fn fetch_text_reports_http_errors() {
    let server = TestServer::start(|_request, stream| {
        respond(stream, 404, "Not Found", &[], b"missing");
    });

    match fetch_text(&server.url("/index.json")) {
        Err(DownloadError::HttpStatus { status, .. }) => assert_eq!(status, 404),
        other => panic!("expected an HTTP status error, got {other:?}"),
    }
}
