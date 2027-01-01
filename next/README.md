# next/ - Romanica launcher (Rust + Tauri 2 proof build)

Part 1 of issue #200 / issue #201. Proof build only: opens a window,
reads the distribution file, downloads and verifies files by SHA-256, and
prepares (does not perform) a game launch. The Electron launcher is
untouched.

Build (Windows, requires the Rust toolchain + WebView2):

    cd next/src-tauri
    cargo tauri build

Resulting installer: ~2.3 MB (NSIS) / ~3.4 MB (MSI) vs. the 0.2.9
Electron installer of 131,100,773 bytes. Idle memory and startup time are
measured on the owner's PC; see issue #200 comments.
