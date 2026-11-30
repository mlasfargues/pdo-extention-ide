//! Finding a file of the Worktree du Run (IIP-7): by its name, for the page's
//! Ctrl+P palette (approximate: the letters in order, the file's name worth
//! more than its folders), and by its text, for the Recherche panel (literal
//! or regular, case aside or not). Both stop at a cap and say when they did.
//!
//! What is searched: the files git lists as tracked or untracked, never a
//! Fichier ignoré nor `.git` (`git ls-files --exclude-standard`); a file the
//! Path guard refuses (a link out of the worktree) is left out. The text
//! search also leaves out a binary file and one over 1 Mo, as the page does.
//!
//! Blocking (the disk, git): the routes call it off the async threads.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::process::Command;

use regex_automata::meta::Regex;
use regex_automata::util::syntax;
use serde::Serialize;

use crate::path_guard::{Worktree, GIT_DIR};
use crate::workspace::{ReadError, BINARY_PROBE, MAX_FILE_BYTES};

/// How many files the palette receives at most.
pub const NAME_LIMIT: usize = 12;

/// How many matching lines the Recherche panel receives at most.
pub const TEXT_LIMIT: usize = 200;

/// The shortest text the full-text search runs on, in characters.
pub const MIN_QUERY: usize = 2;

/// A long line is cut to this many characters around its first occurrence.
const LINE_WINDOW: usize = 240;

/// How many characters of a cut line come before its first occurrence.
const LINE_LEAD: usize = 40;

/// A file found by its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoundFile {
    /// Relative to the worktree, `/` separators.
    pub path: String,
    /// Its git state, one letter (`M`, `A`, `D`, `R`, `U` for untracked), or
    /// `null` when unchanged.
    pub status: Option<String>,
}

/// The files of a name search: the best first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NameResults {
    pub query: String,
    pub files: Vec<FoundFile>,
    /// More files matched than [`NAME_LIMIT`].
    pub truncated: bool,
    pub limit: usize,
}

/// A piece of a matching line: an occurrence (`hit`) or the text around.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Fragment {
    pub text: String,
    pub hit: bool,
}

/// A line of a file that holds the text searched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextMatch {
    pub path: String,
    /// 1-based.
    pub line: usize,
    /// Of the first occurrence, 1-based, in UTF-16 code units (the editor's).
    pub column: usize,
    /// Of the first occurrence, in UTF-16 code units.
    pub length: usize,
    /// The line as shown: its indentation dropped, a long one cut around its
    /// first occurrence (`…` where it was cut), the occurrences flagged.
    pub fragments: Vec<Fragment>,
}

/// The lines of a full-text search, file by file in path order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextResults {
    pub query: String,
    pub case_sensitive: bool,
    pub regex: bool,
    pub matches: Vec<TextMatch>,
    /// More lines matched than [`TEXT_LIMIT`].
    pub truncated: bool,
    pub limit: usize,
}

/// The files whose path matches `query`, the best first, at most
/// [`NAME_LIMIT`]. An empty query gives the files git sees changed (the
/// palette's « Récents et modifiés »), by path.
pub fn by_name(worktree: &Worktree, query: &str) -> Result<NameResults, ReadError> {
    let statuses = statuses(worktree.root());
    let terms: Vec<Vec<char>> = query
        .split_whitespace()
        .map(|term| term.to_lowercase().chars().collect())
        .collect();
    let found = |path: String| {
        let status = statuses.get(&path).cloned();
        FoundFile { path, status }
    };
    if terms.is_empty() {
        let mut changed: Vec<&String> = statuses
            .keys()
            .filter(|path| !path.split('/').any(|part| part == GIT_DIR))
            .collect();
        changed.sort();
        let truncated = changed.len() > NAME_LIMIT;
        let files = changed
            .into_iter()
            .take(NAME_LIMIT)
            .map(|path| found(path.clone()))
            .collect();
        return Ok(NameResults {
            query: query.to_string(),
            files,
            truncated,
            limit: NAME_LIMIT,
        });
    }
    let mut scored: Vec<(i64, String)> = candidates(worktree.root())?
        .into_iter()
        .filter_map(|path| Some((path_score(&terms, &path)?, path)))
        .collect();
    scored.sort_by(|(sa, pa), (sb, pb)| {
        sb.cmp(sa)
            .then_with(|| pa.len().cmp(&pb.len()))
            .then_with(|| pa.cmp(pb))
    });
    let mut files = Vec::new();
    let mut truncated = false;
    for (_, path) in scored {
        if !is_shown_file(worktree, &path) {
            continue;
        }
        if files.len() == NAME_LIMIT {
            truncated = true;
            break;
        }
        files.push(found(path));
    }
    Ok(NameResults {
        query: query.to_string(),
        files,
        truncated,
        limit: NAME_LIMIT,
    })
}

/// The lines that hold `query` (a regular expression with `regex`, else the
/// text itself; case aside unless `case_sensitive`), at most [`TEXT_LIMIT`].
pub fn by_text(
    worktree: &Worktree,
    query: &str,
    case_sensitive: bool,
    regex: bool,
) -> Result<TextResults, ReadError> {
    if query.chars().count() < MIN_QUERY {
        return Err(ReadError::Invalid(format!(
            "the search needs at least {MIN_QUERY} characters"
        )));
    }
    let pattern = if regex {
        query.to_string()
    } else {
        regex_syntax::escape(query)
    };
    let matcher = Regex::builder()
        .syntax(syntax::Config::new().case_insensitive(!case_sensitive))
        .build(&pattern)
        .map_err(|error| ReadError::Invalid(format!("invalid regular expression: {error}")))?;
    let mut matches = Vec::new();
    let mut truncated = false;
    'files: for path in candidates(worktree.root())? {
        let Some(text) = searchable_text(worktree, &path) else {
            continue;
        };
        for (index, line) in text.split('\n').enumerate() {
            let line = line.strip_suffix('\r').unwrap_or(line);
            let hits: Vec<(usize, usize)> = matcher
                .find_iter(line)
                .filter(|hit| !hit.is_empty())
                .map(|hit| (hit.start(), hit.end()))
                .collect();
            if hits.is_empty() {
                continue;
            }
            if matches.len() == TEXT_LIMIT {
                truncated = true;
                break 'files;
            }
            matches.push(text_match(&path, index + 1, line, &hits));
        }
    }
    Ok(TextResults {
        query: query.to_string(),
        case_sensitive,
        regex,
        matches,
        truncated,
        limit: TEXT_LIMIT,
    })
}

/// The files git lists in the worktree, tracked or not, the ignored ones and
/// `.git` aside, by path.
fn candidates(root: &Path) -> Result<Vec<String>, ReadError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "-c",
            "core.quotePath=false",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .output()?;
    if !output.status.success() {
        return Err(ReadError::Io(std::io::Error::other(format!(
            "git ls-files failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))));
    }
    let mut seen = HashSet::new();
    let mut paths: Vec<String> = output
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|part| std::str::from_utf8(part).ok())
        // A nested repository shows as `folder/`: not a file.
        .filter(|path| !path.is_empty() && !path.ends_with('/'))
        .filter(|path| !path.split('/').any(|part| part == GIT_DIR))
        .filter(|path| seen.insert(path.to_string()))
        .map(str::to_string)
        .collect();
    paths.sort();
    Ok(paths)
}

/// A file the page can open: inside the worktree once resolved, on disk.
fn is_shown_file(worktree: &Worktree, path: &str) -> bool {
    worktree
        .resolve(path)
        .is_ok_and(|safe| safe.absolute.is_file())
}

/// The text of the file at `path`, unless it is not shown (out of the
/// worktree, gone, over 1 Mo, binary).
fn searchable_text(worktree: &Worktree, path: &str) -> Option<String> {
    let safe = worktree.resolve(path).ok()?;
    let metadata = fs::metadata(&safe.absolute).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = fs::read(&safe.absolute).ok()?;
    if bytes[..bytes.len().min(BINARY_PROBE)].contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// The git state of the changed files, by path: one letter each.
fn statuses(root: &Path) -> HashMap<String, String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ])
        .output();
    let Ok(output) = output else {
        return HashMap::new();
    };
    if !output.status.success() {
        return HashMap::new();
    }
    parse_statuses(&output.stdout)
}

/// `git status --porcelain=v1 -z`: `XY path`, a rename or a copy followed by
/// its former path.
fn parse_statuses(stdout: &[u8]) -> HashMap<String, String> {
    let mut statuses = HashMap::new();
    let mut records = stdout
        .split(|byte| *byte == 0)
        .filter_map(|part| std::str::from_utf8(part).ok());
    while let Some(record) = records.next() {
        if record.len() < 4 {
            continue;
        }
        let (code, path) = record.split_at(3);
        let mut letters = code.chars();
        let (x, y) = (letters.next().unwrap_or(' '), letters.next().unwrap_or(' '));
        if matches!(x, 'R' | 'C') {
            records.next();
        }
        let marker = match (x, y) {
            ('?', _) => 'U',
            (' ', y) => y,
            (x, _) => x,
        };
        if path.ends_with('/') {
            continue;
        }
        statuses.insert(path.to_string(), marker.to_string());
    }
    statuses
}

/// How well `path` matches every term, `None` when one does not: a term in
/// the file's name is worth more than in its folders; whole, at the start of
/// a word, more than scattered.
fn path_score(terms: &[Vec<char>], path: &str) -> Option<i64> {
    let original: Vec<char> = path.chars().collect();
    let lower: Vec<char> = path.to_lowercase().chars().collect();
    if lower.len() != original.len() {
        // A lower case that changes the length: compare the paths as they are.
        return path_score_on(terms, &lower, &lower);
    }
    path_score_on(terms, &original, &lower)
}

fn path_score_on(terms: &[Vec<char>], original: &[char], lower: &[char]) -> Option<i64> {
    let name_start = lower
        .iter()
        .rposition(|c| *c == '/')
        .map_or(0, |slash| slash + 1);
    let mut total = 0;
    for term in terms {
        let in_name = fuzzy(term, &original[name_start..], &lower[name_start..]);
        total += match in_name {
            Some(score) => score + 50,
            None => fuzzy(term, original, lower)?,
        };
    }
    Some(total)
}

/// The score of `term` (lower case) in `text`: whole if it can, else its
/// letters in order; `None` when they are not all there.
fn fuzzy(term: &[char], original: &[char], lower: &[char]) -> Option<i64> {
    if term.is_empty() {
        return Some(0);
    }
    let word_start = |i: usize| {
        i == 0
            || matches!(lower[i - 1], '/' | '_' | '-' | '.' | ' ')
            || (original[i].is_uppercase() && original[i - 1].is_lowercase())
    };
    if let Some(at) = lower.windows(term.len()).position(|window| window == term) {
        let mut score = 10 * term.len() as i64;
        if word_start(at) {
            score += 15;
        }
        if at == 0 {
            score += 10;
        }
        return Some(score);
    }
    let mut score = 0;
    let mut next = 0;
    let mut previous: Option<usize> = None;
    for wanted in term {
        let found = (next..lower.len()).find(|&i| lower[i] == *wanted)?;
        score += 1;
        if previous == Some(found.wrapping_sub(1)) {
            score += 5;
        }
        if word_start(found) {
            score += 8;
        }
        previous = Some(found);
        next = found + 1;
    }
    Some(score)
}

/// A matching line, as the panel shows it.
fn text_match(path: &str, line_number: usize, line: &str, hits: &[(usize, usize)]) -> TextMatch {
    let (first_start, first_end) = hits[0];
    let column = line[..first_start].encode_utf16().count() + 1;
    let length = line[first_start..first_end].encode_utf16().count();

    // The indentation is dropped, unless an occurrence is in it.
    let indent = line.len() - line.trim_start().len();
    let mut start = indent.min(first_start);
    let mut end = line.len();
    let mut cut_before = false;
    let mut cut_after = false;
    if line[start..].chars().count() > LINE_WINDOW {
        let lead_start = back_chars(line, first_start, LINE_LEAD);
        if lead_start > start {
            start = lead_start;
            cut_before = true;
        }
        let window_end = forward_chars(line, start, LINE_WINDOW);
        if window_end < end {
            end = window_end;
            cut_after = true;
        }
    }

    let mut fragments = Vec::new();
    let mut push = |text: &str, hit: bool| {
        if !text.is_empty() {
            fragments.push(Fragment {
                text: text.to_string(),
                hit,
            });
        }
    };
    if cut_before {
        push("…", false);
    }
    let mut at = start;
    for &(hit_start, hit_end) in hits {
        let (hit_start, hit_end) = (hit_start.max(start), hit_end.min(end));
        if hit_start >= hit_end {
            continue;
        }
        push(&line[at..hit_start], false);
        push(&line[hit_start..hit_end], true);
        at = hit_end;
    }
    push(&line[at..end], false);
    if cut_after {
        push("…", false);
    }
    TextMatch {
        path: path.to_string(),
        line: line_number,
        column,
        length,
        fragments,
    }
}

/// The byte index `count` characters before `index` (or 0).
fn back_chars(text: &str, index: usize, count: usize) -> usize {
    text[..index]
        .char_indices()
        .rev()
        .nth(count.saturating_sub(1))
        .map_or(0, |(at, _)| at)
}

/// The byte index `count` characters after `index` (or the end).
fn forward_chars(text: &str, index: usize, count: usize) -> usize {
    text[index..]
        .char_indices()
        .nth(count)
        .map_or(text.len(), |(at, _)| index + at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(query: &str, path: &str) -> Option<i64> {
        let terms: Vec<Vec<char>> = query
            .split_whitespace()
            .map(|t| t.to_lowercase().chars().collect())
            .collect();
        path_score(&terms, path)
    }

    #[test]
    fn the_letters_must_come_in_order() {
        assert!(score("pgrd", "crates/src/path_guard.rs").is_some());
        assert!(score("drgp", "crates/src/path_guard.rs").is_none());
    }

    #[test]
    fn the_name_weighs_more_than_the_folders() {
        let in_name = score("lib", "crates/src/lib.rs").unwrap();
        let in_folder = score("lib", "lib/src/main.rs").unwrap();
        assert!(in_name > in_folder, "{in_name} > {in_folder}");
    }

    #[test]
    fn whole_beats_scattered_and_every_term_counts() {
        let whole = score("guard", "src/path_guard.rs").unwrap();
        let scattered = score("guard", "src/g_u_a_r_d.rs").unwrap();
        assert!(whole > scattered);
        assert!(score("adr 0002", "docs/adr/0002-un-commit.md").is_some());
        assert!(score("adr 0003", "docs/adr/0002-un-commit.md").is_none());
    }

    #[test]
    fn a_line_is_cut_around_its_first_occurrence() {
        let line = format!("    {}needle{}", "a".repeat(300), "b".repeat(300));
        let found = text_match("f", 3, &line, &[(304, 310)]);
        assert_eq!(found.column, 305);
        assert_eq!(found.length, 6);
        let texts: Vec<_> = found
            .fragments
            .iter()
            .map(|f| (f.text.len(), f.hit))
            .collect();
        assert_eq!(texts[0], ("…".len(), false));
        assert_eq!(texts[1], (LINE_LEAD, false));
        assert_eq!(texts[2], (6, true));
        assert_eq!(found.fragments.last().unwrap().text, "…");
    }

    #[test]
    fn the_column_counts_as_the_editor_does() {
        let line = "\t« é » 🦀 needle";
        let at = line.find("needle").unwrap();
        let found = text_match("f", 1, line, &[(at, at + 6)]);
        assert_eq!(found.column, line[..at].encode_utf16().count() + 1);
        assert_eq!(
            found.fragments,
            [
                Fragment {
                    text: "« é » 🦀 ".into(),
                    hit: false
                },
                Fragment {
                    text: "needle".into(),
                    hit: true
                },
            ]
        );
    }

    #[test]
    fn git_states_take_one_letter() {
        let out = b" M src/lib.rs\0A  src/new.rs\0?? notes.md\0R  b.rs\0a.rs\0 D gone.rs\0";
        let statuses = parse_statuses(out);
        assert_eq!(statuses["src/lib.rs"], "M");
        assert_eq!(statuses["src/new.rs"], "A");
        assert_eq!(statuses["notes.md"], "U");
        assert_eq!(statuses["b.rs"], "R");
        assert_eq!(statuses["gone.rs"], "D");
        assert!(!statuses.contains_key("a.rs"));
    }
}
