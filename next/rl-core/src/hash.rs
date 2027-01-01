//! File hashes used to verify distribution artifacts.

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use md5::Md5;
use sha2::{Digest, Sha256};

const BUFFER_SIZE: usize = 64 * 1024;

fn hex_digest<D: Digest>(mut file: File) -> io::Result<String> {
    let mut digest = D::new();
    let mut buffer = vec![0u8; BUFFER_SIZE];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    let out = digest.finalize();
    let mut hex = String::with_capacity(out.len() * 2);
    for byte in out {
        hex.push_str(&format!("{byte:02x}"));
    }
    Ok(hex)
}

pub fn sha256_file(path: &Path) -> io::Result<String> {
    hex_digest::<Sha256>(File::open(path)?)
}

pub fn md5_file(path: &Path) -> io::Result<String> {
    hex_digest::<Md5>(File::open(path)?)
}

/// Compare an expected hex digest with an actual one, ignoring ASCII case.
pub fn hash_matches(expected: &str, actual: &str) -> bool {
    expected.trim().eq_ignore_ascii_case(actual.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_file(bytes: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("blob.bin");
        let mut file = File::create(&path).unwrap();
        file.write_all(bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn hashes_match_known_vectors() {
        let (_dir, path) = temp_file(b"abc");
        assert_eq!(
            sha256_file(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(md5_file(&path).unwrap(), "900150983cd24fb0d6963f7d28e17f72");
    }

    #[test]
    fn hashes_match_known_vectors_for_empty_file() {
        let (_dir, path) = temp_file(b"");
        assert_eq!(
            sha256_file(&path).unwrap(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(md5_file(&path).unwrap(), "d41d8cd98f00b204e9800998ecf8427e");
    }

    #[test]
    fn hash_comparison_ignores_case_and_whitespace() {
        assert!(hash_matches(" ABC123 ", "abc123"));
        assert!(!hash_matches("abc123", "abc124"));
    }
}
