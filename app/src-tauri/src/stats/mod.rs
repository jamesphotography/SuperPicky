//! Bird statistics: SuperPicky databases → Birdsville's own catalog → life list.

#![allow(dead_code)] // wired to Tauri commands in Task 9

pub mod catalog;
pub mod geo;
pub mod refdata;
#[cfg(test)]
pub mod testutil;
