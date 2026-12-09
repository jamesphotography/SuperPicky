//! Panorama stitching via the Hugin command-line tools (see docs/superpowers/specs/2026-12-09-panorama-stitch-design.md).

// Not wired into the app until the pipeline task; remove then.
#[allow(dead_code)]
pub mod pto;
#[allow(dead_code)]
pub mod toolchain;
#[allow(dead_code)]
pub mod frame_meta;
#[allow(dead_code)]
pub mod image16;
#[allow(dead_code)]
pub mod dng;
#[cfg(target_os = "macos")]
#[allow(dead_code)]
pub mod rawdecode_mac;
