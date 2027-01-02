//! Core of the Romanica launcher rewrite (epic #200, plan #238).
//!
//! No UI dependency: config, paths, the distribution index and the
//! downloader live here so they can be tested headless.

#![forbid(unsafe_code)]

pub mod config;
pub mod distribution;
pub mod download;
pub mod hash;
pub mod paths;
