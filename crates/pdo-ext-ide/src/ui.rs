//! The UI bundle of `ide`, embedded in the crate at compile time (build.rs)
//! and served under `/ext/ide/ui/`: `ide.js` and the chunks it loads.
//! React and `@pdo/extension-ui` are not in it: the bundle imports them by
//! bare specifier, which the core's import map resolves to the front's.

use pdo_extension_api::axum::extract::Path;
use pdo_extension_api::axum::http::{header, StatusCode};
use pdo_extension_api::axum::response::{IntoResponse, Response};

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/ide-ui-files.rs"));
}

/// The path of the bundle, under `/ext/ide`.
pub const BUNDLE_PATH: &str = "/ui/ide.js";

/// The path of the bundle's files, under `/ext/ide`.
pub const FILES_PATH: &str = "/ui/{*file}";

/// The major of React the bundle is built against (`ui/package.json`).
pub const REACT_MAJOR: u32 = 19;

/// The name under which the bundle exports the page of the IDE lite.
pub const PAGE_COMPONENT: &str = "IdePage";

/// The name under which the bundle exports the command that opens it.
pub const OPEN_EXPORT: &str = "openIde";

/// The icon `ide` serves (an SVG the core draws as a mask, in the text's
/// colour), under `/ext/ide`.
pub const ICON_PATH: &str = "/icon.svg";

/// `SquareCode` of lucide: the validated mockup's icon.
const ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m10 9-3 3 3 3"/><path d="m14 15 3-3-3-3"/><rect x="3" y="3" width="18" height="18" rx="2"/></svg>"##;

/// The icon of the IDE lite.
pub async fn icon() -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/svg+xml"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        ICON,
    )
        .into_response()
}

/// The content type of a file of the bundle, by its extension.
fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next() {
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json",
        _ => "application/octet-stream",
    }
}

/// A file of the bundle.
pub async fn file(Path(path): Path<String>) -> Response {
    let Some((_, content)) = embedded::FILES.iter().find(|(name, _)| *name == path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // `ide.js` changes with the binary: never a stale copy in cache. A chunk
    // carries the hash of its content in its name.
    let cache = if path.starts_with("chunks/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, content_type(&path)),
            (header::CACHE_CONTROL, cache),
        ],
        *content,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_scripts_with_their_type() {
        assert_eq!(content_type("ide.js"), "text/javascript; charset=utf-8");
        assert_eq!(content_type("x.bin"), "application/octet-stream");
    }
}
