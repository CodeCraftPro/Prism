use std::collections::HashSet;
use std::io::{BufWriter, Stdout, Write};
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use anyhow::Result;
use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanConfig {
    pub root: PathBuf,
    pub exts: HashSet<String>,
    pub min_size: u64,
    pub max_size: u64,
    pub pattern: Option<String>,
    pub dir_concurrency: usize,
    pub stat_concurrency: usize,
    pub jsonl: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    /// File path
    pub p: String,
    /// File size in bytes
    pub s: u64,
    /// Modified time in milliseconds since epoch
    pub m: u64,
    /// Birth/creation time in milliseconds since epoch
    pub b: u64,
}

/// Parallel work-stealing directory walk that streams JSONL batches immediately as directories are read.
pub fn scan_directory_streaming(config: &ScanConfig) -> Result<usize> {
    let pattern_regex = config.pattern.as_ref().map(|p| glob_to_regex(p)).transpose()?;
    let root_dev = std::fs::metadata(&config.root).map(|m| m.dev()).ok();
    let writer = Mutex::new(BufWriter::with_capacity(64 * 1024, std::io::stdout()));
    let total = std::sync::atomic::AtomicUsize::new(0);

    fn walk_dir<'scope>(
        scope: &rayon::Scope<'scope>,
        dir: PathBuf,
        config: &'scope ScanConfig,
        pattern_regex: Option<&'scope Regex>,
        root_dev: Option<u64>,
        writer: &'scope Mutex<BufWriter<Stdout>>,
        total: &'scope std::sync::atomic::AtomicUsize,
    ) {
        let Ok(rd) = std::fs::read_dir(&dir) else { return };

        let mut subdirs: Vec<PathBuf> = Vec::new();
        let mut local_hits: Vec<ScanResult> = Vec::new();

        for entry in rd.flatten() {
            let os_name = entry.file_name();
            let name = os_name.to_string_lossy();
            if name.starts_with("._")
                || name.ends_with(".d.mts")
                || matches!(
                    name.as_ref(),
                    ".DS_Store"
                        | ".Spotlight-V100"
                        | ".Trashes"
                        | ".fseventsd"
                        | ".TemporaryItems"
                        | ".git"
                        | ".svn"
                        | ".hg"
                        | ".prism-cache"
                        | "node_modules"
                )
            {
                continue;
            }

            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }

            let path = entry.path();
            if ft.is_dir() {
                if let Some(rdev) = root_dev {
                    if let Ok(m) = std::fs::symlink_metadata(&path) {
                        if m.dev() != rdev {
                            continue;
                        }
                    }
                }
                subdirs.push(path);
            } else if ft.is_file() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if !config.exts.contains(&ext) {
                    continue;
                }
                if let Some(regex) = pattern_regex {
                    if !regex.is_match(&name) {
                        continue;
                    }
                }

                let Ok(metadata) = entry.metadata() else { continue };
                let size = metadata.len();
                if size < config.min_size || size > config.max_size {
                    continue;
                }

                let modified = metadata
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);

                let created = metadata
                    .created()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(modified);

                local_hits.push(ScanResult {
                    p: path.to_string_lossy().into_owned(),
                    s: size,
                    m: modified,
                    b: created,
                });
            }
        }

        if !local_hits.is_empty() && config.jsonl {
            total.fetch_add(local_hits.len(), std::sync::atomic::Ordering::Relaxed);
            if let Ok(mut w) = writer.lock() {
                for item in &local_hits {
                    if serde_json::to_writer(&mut *w, item).is_ok() {
                        let _ = w.write_all(b"\n");
                    }
                }
                let _ = w.flush();
            }
        }

        for sub in subdirs {
            scope.spawn(move |s| {
                walk_dir(s, sub, config, pattern_regex, root_dev, writer, total);
            });
        }
    }

    rayon::scope(|s| {
        walk_dir(
            s,
            config.root.clone(),
            config,
            pattern_regex.as_ref(),
            root_dev,
            &writer,
            &total,
        );
    });

    if let Ok(mut w) = writer.lock() {
        let _ = w.flush();
    }

    Ok(total.load(std::sync::atomic::Ordering::Relaxed))
}

fn glob_to_regex(pattern: &str) -> Result<Regex> {
    let mut regex_str = String::with_capacity(pattern.len() * 2 + 6);
    regex_str.push_str("(?i)^");

    for c in pattern.chars() {
        match c {
            '%' | '*' => regex_str.push_str(".*"),
            '?' => regex_str.push('.'),
            '.' => regex_str.push_str("\\."),
            '+' => regex_str.push_str("\\+"),
            '^' => regex_str.push_str("\\^"),
            '$' => regex_str.push_str("\\$"),
            '(' => regex_str.push_str("\\("),
            ')' => regex_str.push_str("\\)"),
            '[' => regex_str.push_str("\\["),
            ']' => regex_str.push_str("\\]"),
            '{' => regex_str.push_str("\\{"),
            '}' => regex_str.push_str("\\}"),
            '|' => regex_str.push_str("\\|"),
            '\\' => regex_str.push_str("\\\\"),
            c => regex_str.push(c),
        }
    }

    regex_str.push('$');
    Ok(Regex::new(&regex_str)?)
}
