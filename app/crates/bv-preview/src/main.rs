//! `bv-preview` — inspect embedded previews and benchmark the preview pipeline.
//!
//!   bv-preview list FILE...
//!   bv-preview bench DIR [--threads N] [--thumb 400] [--out DIR] [--decode-full]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use bv_preview::{RawFile, thumb};
use clap::{Parser, Subcommand};
use rayon::prelude::*;

const RAW_EXTENSIONS: &[&str] = &[
    "nef", "nrw", "cr3", "cr2", "arw", "raf", "orf", "ori", "rw2", "dng", "pef", "srw", "3fr", "iiq",
];

#[derive(Parser)]
#[command(about = "Inspect and benchmark embedded RAW previews")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// List the embedded JPEGs in each file.
    List { files: Vec<PathBuf> },
    /// Walk a folder and time inspect / full-preview read / thumbnail generation.
    Bench {
        dirs: Vec<PathBuf>,
        /// Worker threads (default: all cores).
        #[arg(long)]
        threads: Option<usize>,
        /// Thumbnail long edge in pixels.
        #[arg(long, default_value_t = 400)]
        thumb: u32,
        /// Write thumbnails here (to eyeball them).
        #[arg(long)]
        out: Option<PathBuf>,
        /// Also decode the largest preview at full size (single-view cost).
        #[arg(long)]
        decode_full: bool,
        /// Only process the first N files.
        #[arg(long)]
        limit: Option<usize>,
    },
}

fn main() {
    match Cli::parse().cmd {
        Cmd::List { files } => list(&files),
        Cmd::Bench { dirs, threads, thumb, out, decode_full, limit } => {
            if let Some(n) = threads {
                rayon::ThreadPoolBuilder::new().num_threads(n).build_global().unwrap();
            }
            bench(&dirs, thumb, out.as_deref(), decode_full, limit);
        }
    }
}

fn list(files: &[PathBuf]) {
    for f in files {
        println!("{}", f.display());
        match RawFile::open(f) {
            Err(e) => println!("  error: {e}"),
            Ok(raw) => {
                let i = raw.info();
                println!("  format {:?}, orientation {:?}", i.format, i.orientation);
                println!("  meta {:?}", i.meta);
                for img in &i.images {
                    println!(
                        "  {:>5}×{:<5} {:>9} bytes @ {:<10} {}",
                        img.width, img.height, img.length, img.offset, img.origin
                    );
                }
                if i.images.is_empty() {
                    println!("  (no embedded JPEG)");
                }
            }
        }
    }
}

fn collect(dirs: &[PathBuf], limit: Option<usize>) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = dirs
        .iter()
        .flat_map(|d| {
            walkdir::WalkDir::new(d)
                .sort_by_file_name()
                .into_iter()
                // Skip hidden entries such as SuperPicky's `.superpicky/` cache.
                .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'))
        })
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .map(|e| e.into_path())
        .filter(|p| {
            p.extension()
                .and_then(|x| x.to_str())
                .is_some_and(|x| RAW_EXTENSIONS.contains(&x.to_ascii_lowercase().as_str()))
        })
        .collect();
    if let Some(n) = limit {
        files.truncate(n);
    }
    files
}

#[derive(Default)]
struct Sample {
    inspect: Duration,
    read_full: Duration,
    full_bytes: u64,
    full_size: (u32, u32),
    decode_full: Option<Duration>,
    thumb: Duration,
    thumb_src: (u32, u32),
    thumb_bytes: usize,
}

fn process(path: &Path, target: u32, out: Option<&Path>, decode_full: bool) -> Result<Sample, String> {
    let mut s = Sample::default();
    let t = Instant::now();
    let raw = RawFile::open(path).map_err(|e| e.to_string())?;
    s.inspect = t.elapsed();

    let largest = *raw.info().largest().ok_or("no embedded JPEG")?;
    let t = Instant::now();
    let full = raw.read(&largest).map_err(|e| e.to_string())?;
    s.read_full = t.elapsed();
    s.full_bytes = full.len() as u64;
    s.full_size = (largest.width, largest.height);

    if decode_full {
        let t = Instant::now();
        turbojpeg::decompress(&full, turbojpeg::PixelFormat::RGB).map_err(|e| e.to_string())?;
        s.decode_full = Some(t.elapsed());
    }
    drop(full);

    let src = *raw.info().smallest_at_least(target).unwrap();
    let t = Instant::now();
    let bytes = raw.read(&src).map_err(|e| e.to_string())?;
    let th = thumb::make_thumbnail(&bytes, target, 80).map_err(|e| e.to_string())?;
    s.thumb = t.elapsed();
    s.thumb_src = (src.width, src.height);
    s.thumb_bytes = th.jpeg.len();

    if let Some(dir) = out {
        let name = path.file_stem().unwrap().to_string_lossy();
        let ext = path.extension().unwrap_or_default().to_string_lossy();
        std::fs::write(dir.join(format!("{name}.{ext}.jpg")), &th.jpeg).map_err(|e| e.to_string())?;
    }
    Ok(s)
}

fn bench(dirs: &[PathBuf], target: u32, out: Option<&Path>, decode_full: bool, limit: Option<usize>) {
    let t = Instant::now();
    let files = collect(dirs, limit);
    println!("found {} RAW files in {:.0?}", files.len(), t.elapsed());
    if files.is_empty() {
        return;
    }
    if let Some(dir) = out {
        std::fs::create_dir_all(dir).unwrap();
    }

    let done = AtomicUsize::new(0);
    let t = Instant::now();
    let results: Vec<(PathBuf, Result<Sample, String>)> = files
        .par_iter()
        .map(|p| {
            let r = process(p, target, out, decode_full);
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if n.is_multiple_of(200) {
                eprintln!("  {n}/{}", files.len());
            }
            (p.clone(), r)
        })
        .collect();
    let wall = t.elapsed();

    let ok: Vec<&Sample> = results.iter().filter_map(|(_, r)| r.as_ref().ok()).collect();
    let n = ok.len();
    println!(
        "\n{} ok, {} failed — wall {:.2?} on {} threads → {:.0} files/s",
        n,
        results.len() - n,
        wall,
        rayon::current_num_threads(),
        results.len() as f64 / wall.as_secs_f64()
    );

    println!("\nper-file latency (each thread)   avg      p50      p95      max");
    stat("inspect (parse container)", ok.iter().map(|s| s.inspect));
    stat("read largest preview", ok.iter().map(|s| s.read_full));
    if decode_full {
        stat("decode largest (turbojpeg)", ok.iter().filter_map(|s| s.decode_full));
    }
    stat(&format!("thumbnail {target}px (read+make)"), ok.iter().map(|s| s.thumb));

    let mb = ok.iter().map(|s| s.full_bytes).sum::<u64>() as f64 / 1e6;
    println!("\nlargest previews: {:.0} MB total, avg {:.1} MB", mb, mb / n.max(1) as f64);
    println!("thumbnails: avg {:.1} KB", ok.iter().map(|s| s.thumb_bytes).sum::<usize>() as f64 / 1e3 / n.max(1) as f64);

    let mut sizes = std::collections::BTreeMap::<String, usize>::new();
    for s in &ok {
        let key = format!(
            "largest {}×{}, thumb from {}×{}",
            s.full_size.0, s.full_size.1, s.thumb_src.0, s.thumb_src.1
        );
        *sizes.entry(key).or_default() += 1;
    }
    println!();
    for (k, v) in sizes {
        println!("  {v:>5} × {k}");
    }

    let failed: Vec<_> = results.iter().filter_map(|(p, r)| r.as_ref().err().map(|e| (p, e))).collect();
    if !failed.is_empty() {
        println!("\nfailures:");
        for (p, e) in failed.iter().take(20) {
            println!("  {}: {e}", p.display());
        }
    }
}

fn stat(label: &str, it: impl Iterator<Item = Duration>) {
    let mut v: Vec<Duration> = it.collect();
    if v.is_empty() {
        return;
    }
    v.sort();
    let avg = v.iter().sum::<Duration>() / v.len() as u32;
    let p = |q: f64| v[((v.len() - 1) as f64 * q).round() as usize];
    println!(
        "  {label:<30} {:>8} {:>8} {:>8} {:>8}",
        ms(avg),
        ms(p(0.5)),
        ms(p(0.95)),
        ms(*v.last().unwrap())
    );
}

fn ms(d: Duration) -> String {
    format!("{:.2}ms", d.as_secs_f64() * 1e3)
}
