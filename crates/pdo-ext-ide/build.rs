//! Puts the UI bundle of `ide` in `$OUT_DIR/ide-ui/` (`ide.js` and the chunks
//! it loads), then writes `$OUT_DIR/ide-ui-files.rs`, the table of its files
//! that `src/ui.rs` embeds. The scheme of the core's frontend build and of the
//! extensions of acogni-driver; two sources, the first that applies wins:
//!
//! 1. `IDE_UI_DIST=<absolute path>`: an already built bundle (the folder
//!    `pnpm run build` writes in `ui/dist`, holding `ide.js`) is copied as is.
//!    Neither Node nor pnpm: the way of a cargo git checkout, which has no
//!    `node_modules`.
//! 2. Else `pnpm run build` in `ui/`, Vite writing into `$OUT_DIR/ide-ui`
//!    (`IDE_UI_OUT_DIR`, read by `ui/vite.config.ts`). It needs
//!    `ui/node_modules`: without it, the build fails here naming both remedies.
//!
//! The script never writes into the source tree.

use std::path::{Path, PathBuf};
use std::process::Command;

/// The bundle's entry, in `IDE_UI_DIST` as in `$OUT_DIR/ide-ui`.
const BUNDLE: &str = "ide.js";

/// The entries of `ui/` whose change runs the bundle's build again.
const UI_INPUTS: [&str; 6] = [
    "ui/src",
    "ui/package.json",
    "ui/pnpm-lock.yaml",
    "ui/vite.config.ts",
    "ui/tsconfig.json",
    "ui/index.css",
];

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=IDE_UI_DIST");

    let manifest = PathBuf::from(env("CARGO_MANIFEST_DIR"));
    let output = PathBuf::from(env("OUT_DIR")).join("ide-ui");

    match std::env::var_os("IDE_UI_DIST").filter(|v| !v.is_empty()) {
        Some(dist) => copy_bundle(Path::new(&dist), &output),
        None => build_with_pnpm(&manifest.join("ui"), &output),
    }
    write_table(
        &output,
        &PathBuf::from(env("OUT_DIR")).join("ide-ui-files.rs"),
    );
}

/// The files of `folder` (recursively), as relative paths with `/`.
fn files(folder: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut to_visit = vec![folder.to_path_buf()];
    while let Some(current) = to_visit.pop() {
        let entries = std::fs::read_dir(&current)
            .unwrap_or_else(|e| panic!("build.rs: cannot read {}: {e}", current.display()));
        for entry in entries {
            let path = entry.expect("build.rs: unreadable entry").path();
            if path.is_dir() {
                to_visit.push(path);
            } else {
                let relative = path
                    .strip_prefix(folder)
                    .expect("build.rs: path outside the bundle");
                found.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    found.sort();
    found
}

/// The table `FILES: &[(&str, &[u8])]` of the bundle, each file embedded by
/// `include_bytes!`.
fn write_table(output: &Path, table: &Path) {
    let mut rust = String::from(
        "/// The files of the UI bundle, by path under `/ext/ide/ui/`.\npub const FILES: &[(&str, &[u8])] = &[\n",
    );
    for relative in files(output) {
        let absolute = output.join(&relative);
        rust.push_str(&format!(
            "    ({relative:?}, include_bytes!({:?})),\n",
            absolute.display().to_string()
        ));
    }
    rust.push_str("];\n");
    std::fs::write(table, rust)
        .unwrap_or_else(|e| panic!("build.rs: cannot write {}: {e}", table.display()));
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("build.rs: cargo did not set {name}"))
}

/// Source 1: copy an already built bundle.
fn copy_bundle(dist: &Path, output: &Path) {
    assert!(
        dist.is_absolute(),
        "IDE_UI_DIST must be an absolute path, got `{}`",
        dist.display()
    );
    let bundle = dist.join(BUNDLE);
    assert!(
        bundle.is_file(),
        "IDE_UI_DIST=`{}` is not a built bundle of ide: no {BUNDLE} in it. Point it at the \
         `dist/` folder `pnpm run build` writes in crates/pdo-ext-ide/ui/.",
        dist.display()
    );
    println!("cargo:rerun-if-changed={}", dist.display());
    println!("cargo:rerun-if-changed={}", bundle.display());
    let _ = std::fs::remove_dir_all(output);
    for relative in files(dist) {
        let target = output.join(&relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .unwrap_or_else(|e| panic!("build.rs: cannot create {}: {e}", parent.display()));
        }
        std::fs::copy(dist.join(&relative), &target).unwrap_or_else(|e| {
            panic!(
                "build.rs: cannot copy {}: {e}",
                dist.join(&relative).display()
            )
        });
    }
}

/// Source 2: `pnpm run build` in `ui/`.
fn build_with_pnpm(ui: &Path, output: &Path) {
    if !ui.join("node_modules").is_dir() {
        panic!(
            "\n\npdo-ext-ide embeds its UI bundle and has no way to get it:\n\
             `{}` does not exist and IDE_UI_DIST is not set.\n\n\
             Either:\n\
             \x20 - point IDE_UI_DIST at an already built bundle (absolute path of a `dist/` \
             folder holding {BUNDLE}), see crates/pdo-ext-ide/README.md;\n\
             \x20 - or build it from the sources: install Node.js 22+ and pnpm, then run \
             `pnpm install --frozen-lockfile` in {}.\n",
            ui.join("node_modules").display(),
            ui.display()
        );
    }
    for input in UI_INPUTS {
        let path = ui.join(input.trim_start_matches("ui/"));
        assert!(
            path.exists(),
            "build.rs: the input `{input}` no longer exists; update UI_INPUTS"
        );
        println!("cargo:rerun-if-changed={}", path.display());
    }

    let pnpm = if cfg!(windows) { "pnpm.cmd" } else { "pnpm" };
    let status = Command::new(pnpm)
        .args(["run", "build"])
        .env("IDE_UI_OUT_DIR", output)
        .current_dir(ui)
        .status()
        .unwrap_or_else(|e| {
            panic!(
                "cannot run `{pnpm} run build` in {}: {e}. Install Node.js 22+ and pnpm, \
                 or set IDE_UI_DIST to an already built bundle.",
                ui.display()
            )
        });
    assert!(
        status.success(),
        "`{pnpm} run build` failed (code {}) in {}",
        status.code().unwrap_or(-1),
        ui.display()
    );
    assert!(
        output.join(BUNDLE).is_file(),
        "`{pnpm} run build` did not write {}: see ui/vite.config.ts",
        output.join(BUNDLE).display()
    );
}
