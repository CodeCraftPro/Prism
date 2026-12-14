use std::collections::HashSet;
use std::fs;
use std::io::{BufWriter, Read, Write};
use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use rayon::prelude::*;

mod jpeg_meta;
mod scanner;

use jpeg_meta::extract_jpeg_metadata;
use scanner::{scan_directory_streaming, ScanConfig};

#[derive(Parser)]
#[command(name = "prism-scanner", version, about = "Fast parallel directory scanner for Prism")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Scan a directory for image/video files (streams JSONL incrementally)
    Scan {
        /// Root directory to scan
        path: PathBuf,

        /// Comma-separated extensions to include (e.g., "jpg,png,mp4")
        #[arg(short, long, default_value = "jpg,jpeg,png,gif,webp,avif,bmp,tiff,heic,mp4,mov,avi,mkv")]
        exts: String,

        /// Minimum file size in bytes
        #[arg(long, default_value = "0")]
        min_size: u64,

        /// Maximum file size in bytes
        #[arg(long, default_value = "1099511627776")]
        max_size: u64,

        /// Filename pattern (glob-style, % = wildcard)
        #[arg(short, long)]
        pattern: Option<String>,

        /// Number of parallel directory walkers
        #[arg(long, default_value = "16")]
        dir_concurrency: usize,

        /// Number of parallel stat workers per directory
        #[arg(long, default_value = "64")]
        stat_concurrency: usize,

        /// Output JSONL to stdout (for piping to Node.js)
        #[arg(long, default_value = "true")]
        jsonl: bool,
    },

    /// Extract metadata (dimensions, EXIF date/orientation, tags) from a list of files
    Meta {
        /// JSON array of file paths via stdin
        #[arg(long)]
        stdin: bool,

        /// Read paths from file (one per line)
        #[arg(short, long)]
        file: Option<PathBuf>,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Command::Scan {
            path,
            exts,
            min_size,
            max_size,
            pattern,
            dir_concurrency,
            stat_concurrency,
            jsonl,
        } => {
            let exts: HashSet<String> = exts
                .split(',')
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
                .collect();

            let config = ScanConfig {
                root: path,
                exts,
                min_size,
                max_size,
                pattern,
                dir_concurrency,
                stat_concurrency,
                jsonl,
            };

            let _ = scan_directory_streaming(&config)?;
        }
        Command::Meta { stdin, file } => {
            let paths: Vec<PathBuf> = if stdin {
                let mut input = String::new();
                std::io::stdin().read_to_string(&mut input)?;
                serde_json::from_str(&input)?
            } else if let Some(file) = file {
                let content = fs::read_to_string(file)?;
                content.lines().map(PathBuf::from).collect()
            } else {
                eprintln!("Either --stdin or --file must be provided");
                std::process::exit(1);
            };

            let results: Vec<_> = paths
                .par_iter()
                .filter_map(|p| extract_jpeg_metadata(p).ok())
                .collect();

            let stdout = std::io::stdout();
            let mut w = BufWriter::with_capacity(64 * 1024, stdout.lock());
            for result in results {
                serde_json::to_writer(&mut w, &result)?;
                w.write_all(b"\n")?;
            }
            w.flush()?;
        }
    }

    Ok(())
}
