//! Panorama stitching via the Hugin command-line tools (see docs/superpowers/specs/2026-12-09-panorama-stitch-design.md).

pub mod pto;
pub mod toolchain;
pub mod runner;
pub mod frame_meta;
pub mod image16;
pub mod dng;
#[cfg(target_os = "macos")]
pub mod rawdecode_mac;
pub mod pipeline;
pub mod process;
