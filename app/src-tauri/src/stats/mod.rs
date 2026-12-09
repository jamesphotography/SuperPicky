//! Bird statistics: SuperPicky databases → Birdsville's own catalog → life list.

#![allow(dead_code)] // wired to Tauri commands in Task 9

pub mod catalog;
pub mod confirm;
pub mod geo;
pub mod query;
pub mod refdata;
pub mod scan;
#[cfg(test)]
pub mod testutil;
