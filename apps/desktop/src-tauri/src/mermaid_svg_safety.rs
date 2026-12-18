//! Structural trust scanner for persisted Mermaid SVG payloads.
//!
//! Single-pass tag/attribute/CSS scanner that mirrors
//! `packages/engine/src/mermaid/svgSafety.ts`:
//! - Enforces a single `<svg ...>...</svg>` root (requiring a tag delimiter
//!   after `<svg` and rejecting trailing markup, `<!DOCTYPE`, `<!ENTITY`, `<?`).
//! - Rejects abrupt/malformed HTML5 comments (`<!-->`, `<!--->`, `--!>`) and
//!   unclosed comments.
//! - Parses attributes across whitespace, `/`, and adjacent quoted values
//!   (`width="1"onload=...`), rejecting `srcdoc`, `srcset`, `imagesrcset`,
//!   `xml:base`, and every `on*` attribute.
//! - Rejects forbidden active/embedded tags (`script`, `iframe`, `object`,
//!   `embed`, `animate`, `set`, `handler`, `listener`, etc.).
//! - Restricts URL attributes (`href`, `xlink:href`, `src`, ...) to empty or
//!   same-document `#fragment` references after HTML entity decoding.
//! - Rejects raw `<` inside `<style>` bodies (preventing nested tags and
//!   malformed `</style/>`/`</style x>` close-tag divergence) and validates
//!   `<style>` bodies + CSS/paint attributes (`style`, `cursor`, `color-profile`,
//!   `fill`, `stroke`, `filter`, `clip-path`, `mask`, `marker-*`) against
//!   `@import`, `expression(`, `image-set(` / `-webkit-image-set(`,
//!   `-moz-binding`, `behavior:`, unclosed `url(`, and non-`#` `url(...)` after
//!   CRLF/CR/FF normalization, comment stripping, CSS unescaping, and entity
//!   decoding.
//! - Does not scan ordinary SVG text nodes, so legitimate diagram labels such
//!   as `"onload = 1"` or `"javascript: foo"` pass without false positives.

const FORBIDDEN_TAGS: &[&str] = &[
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "base",
    "meta",
    "link",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "audio",
    "video",
    "source",
    "track",
    "animate",
    "animatecolor",
    "animatetransform",
    "animatemotion",
    "set",
    "handler",
    "listener",
    "portal",
    "noscript",
];

const FORBIDDEN_ATTRS: &[&str] = &["srcdoc", "srcset", "imagesrcset", "xml:base"];

const FRAGMENT_ONLY_URL_ATTRS: &[&str] = &[
    "href",
    "xlink:href",
    "src",
    "action",
    "formaction",
    "poster",
    "data",
    "background",
    "ping",
    "dynsrc",
    "lowsrc",
];

const CSS_URL_ATTRS: &[&str] = &[
    "style",
    "cursor",
    "color-profile",
    "fill",
    "stroke",
    "filter",
    "clip-path",
    "mask",
    "marker-start",
    "marker-mid",
    "marker-end",
];

pub(crate) fn is_safe_svg(svg: &str, max_bytes: u64) -> bool {
    if svg.is_empty() || (svg.len() as u64) > max_bytes || svg.as_bytes().contains(&0) {
        return false;
    }
    let trimmed = svg.trim();
    if !has_svg_envelope(trimmed) {
        return false;
    }
    scan_svg_markup(trimmed, true)
}

/// Validates an SVG payload (allowing `<foreignObject>` for Mermaid HTML labels).
pub fn validate_svg(svg: &str) -> Result<(), &'static str> {
    validate_svg_inner(svg, true)
}

/// Validates a standalone `.svg` image file before serving it over `omdasset`.
/// Runs `validate_svg` and additionally rejects `<foreignObject>` elements so
/// standalone image SVGs cannot embed arbitrary HTML/XHTML subtrees.
pub fn validate_image_svg(svg: &str) -> bool {
    validate_svg(svg).is_ok() && validate_svg_inner(svg, false).is_ok()
}

fn validate_svg_inner(svg: &str, allow_foreign_object: bool) -> Result<(), &'static str> {
    if svg.is_empty() || svg.as_bytes().contains(&0) {
        return Err("empty or NUL-containing SVG");
    }
    let mut rest = svg.strip_prefix('\u{FEFF}').unwrap_or(svg).trim();
    if rest.len() >= 6
        && rest.as_bytes()[..5].eq_ignore_ascii_case(b"<?xml")
        && rest.as_bytes()[5].is_ascii_whitespace()
    {
        let Some(end_rel) = find_bytes(&rest.as_bytes()[5..], b"?>") else {
            return Err("unclosed XML declaration");
        };
        let header = &rest.as_bytes()[5..5 + end_rel];
        if header.contains(&b'<') {
            return Err("malformed XML declaration");
        }
        rest = rest[5 + end_rel + 2..].trim_start();
    }
    if has_svg_envelope(rest) && scan_svg_markup(rest, allow_foreign_object) {
        Ok(())
    } else {
        Err("unsafe SVG markup")
    }
}

fn has_svg_envelope(trimmed: &str) -> bool {
    let bytes = trimmed.as_bytes();
    if bytes.len() < 11 {
        return false;
    }
    if !bytes[..4].eq_ignore_ascii_case(b"<svg") {
        return false;
    }
    let after_open = bytes[4];
    if !matches!(
        after_open,
        b' ' | b'\t' | b'\n' | b'\r' | b'\x0c' | b'/' | b'>'
    ) {
        return false;
    }
    bytes[bytes.len() - 6..].eq_ignore_ascii_case(b"</svg>")
}

fn scan_svg_markup(src: &str, allow_foreign_object: bool) -> bool {
    let bytes = src.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut saw_root = false;
    let mut svg_depth = 0usize;

    while i < len {
        if bytes[i] != b'<' {
            // Reject any non-whitespace text outside the root `<svg>`.
            if (!saw_root || svg_depth == 0) && !bytes[i].is_ascii_whitespace() {
                return false;
            }
            i += 1;
            continue;
        }

        if i + 4 <= len && &bytes[i..i + 4] == b"<!--" {
            let body = &bytes[i + 4..];
            // Reject HTML5 abrupt comment closes (`<!-->`, `<!--->`) outright.
            if body.starts_with(b">") || body.starts_with(b"->") {
                return false;
            }
            let Some(end_rel) = find_bytes(body, b"-->") else {
                return false;
            };
            // Reject HTML5 end-bang comment close (`--!>`) inside comment body.
            if find_bytes(&body[..end_rel], b"--!>").is_some() {
                return false;
            }
            i = i + 4 + end_rel + 3;
            continue;
        }

        if i + 1 >= len || bytes[i + 1] == b'!' || bytes[i + 1] == b'?' {
            return false;
        }

        if bytes[i + 1] == b'/' {
            let name_start = i + 2;
            let name_end = scan_name_end(bytes, name_start);
            if name_end == name_start {
                return false;
            }
            let tag_lower = src[name_start..name_end].to_ascii_lowercase();
            if tag_lower.contains(':') || (!allow_foreign_object && tag_lower == "foreignobject") {
                return false;
            }
            let mut j = skip_ws(bytes, name_end);
            if j >= len || bytes[j] != b'>' {
                return false;
            }
            j += 1;
            if tag_lower == "svg" {
                if svg_depth == 0 {
                    return false;
                }
                svg_depth -= 1;
            }
            i = j;
            continue;
        }

        // Opening tag.
        if saw_root && svg_depth == 0 {
            // Second root element after the root `</svg>` closed.
            return false;
        }

        let name_start = i + 1;
        let name_end = scan_name_end(bytes, name_start);
        if name_end == name_start {
            return false;
        }
        let tag_lower = src[name_start..name_end].to_ascii_lowercase();
        if tag_lower.contains(':') || (!allow_foreign_object && tag_lower == "foreignobject") {
            return false;
        }
        if !saw_root {
            if tag_lower != "svg" {
                return false;
            }
            saw_root = true;
        }
        if FORBIDDEN_TAGS.contains(&tag_lower.as_str()) {
            return false;
        }

        let Some((next_idx, self_closing)) = parse_and_validate_attrs(src, name_end) else {
            return false;
        };
        i = next_idx;

        if tag_lower == "svg" && !self_closing {
            svg_depth += 1;
        }

        if tag_lower == "style" && !self_closing {
            let Some((style_body, after_close)) = read_until_close_style(src, i) else {
                return false;
            };
            let decoded = decode_html_entities(style_body);
            if !is_safe_css_value(&decoded) {
                return false;
            }
            i = after_close;
        }
    }

    saw_root && svg_depth == 0
}

fn parse_and_validate_attrs(src: &str, start: usize) -> Option<(usize, bool)> {
    let bytes = src.as_bytes();
    let len = bytes.len();
    let mut i = start;

    loop {
        i = skip_ws(bytes, i);
        if i >= len {
            return None;
        }
        if bytes[i] == b'>' {
            return Some((i + 1, false));
        }
        if bytes[i] == b'/' {
            if i + 1 < len && bytes[i + 1] == b'>' {
                return Some((i + 2, true));
            }
            // HTML treats a stray `/` inside a tag as an attribute separator
            // (e.g. `<svg/onload=alert(1)>`). Advance and parse the attribute.
            i += 1;
            continue;
        }

        let attr_start = i;
        while i < len
            && !bytes[i].is_ascii_whitespace()
            && !matches!(bytes[i], b'=' | b'>' | b'/' | b'<' | b'"' | b'\'')
        {
            i += 1;
        }
        if i == attr_start {
            return None;
        }
        let attr_lower = src[attr_start..i].to_ascii_lowercase();
        if attr_lower.starts_with("on")
            || FORBIDDEN_ATTRS.contains(&attr_lower.as_str())
            || (attr_lower.contains(':')
                && !matches!(
                    attr_lower.as_str(),
                    "xmlns:xlink" | "xlink:href" | "xml:space" | "xml:lang" | "xml:id"
                ))
        {
            return None;
        }

        i = skip_ws(bytes, i);
        let value_raw = if i < len && bytes[i] == b'=' {
            i = skip_ws(bytes, i + 1);
            if i >= len {
                return None;
            }
            if bytes[i] == b'"' || bytes[i] == b'\'' {
                let quote = bytes[i];
                let val_start = i + 1;
                let mut j = val_start;
                while j < len && bytes[j] != quote {
                    j += 1;
                }
                if j >= len {
                    return None;
                }
                i = j + 1;
                &src[val_start..j]
            } else {
                let val_start = i;
                while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'>' {
                        break;
                    }
                    i += 1;
                }
                &src[val_start..i]
            }
        } else {
            ""
        };

        if !validate_attribute_value(&attr_lower, value_raw) {
            return None;
        }
    }
}

fn validate_attribute_value(attr_lower: &str, raw_value: &str) -> bool {
    if FRAGMENT_ONLY_URL_ATTRS.contains(&attr_lower) {
        let decoded = decode_html_entities(raw_value);
        if has_unresolved_html_entity(&decoded) {
            return false;
        }
        let cleaned = decoded.trim_matches(|c: char| c.is_ascii_whitespace() || c.is_control());
        if !cleaned.is_empty() && !cleaned.starts_with('#') {
            return false;
        }
    }
    if CSS_URL_ATTRS.contains(&attr_lower) {
        let decoded = decode_html_entities(raw_value);
        if !is_safe_css_value(&decoded) {
            return false;
        }
    }
    true
}

/// Reads an SVG `<style>` body strictly up to the first `<`, which MUST be a
/// well-formed `</style>` closing tag (no nested tags like `<script>`, and no
/// malformed end tags like `</style/>` or `</style x>`).
fn read_until_close_style(src: &str, start: usize) -> Option<(&str, usize)> {
    let bytes = src.as_bytes();
    let len = bytes.len();
    let mut i = start;
    while i < len {
        if bytes[i] == b'<' {
            if i + 7 < len
                && bytes[i + 1] == b'/'
                && bytes[i + 2..i + 7].eq_ignore_ascii_case(b"style")
            {
                let after_name = skip_ws(bytes, i + 7);
                if after_name < len && bytes[after_name] == b'>' {
                    return Some((&src[start..i], after_name + 1));
                }
            }
            // Any other `<` inside `<style>` fails closed.
            return None;
        }
        i += 1;
    }
    None
}

fn is_safe_css_value(raw: &str) -> bool {
    if has_unresolved_html_entity(raw) {
        return false;
    }
    let normalized = normalize_css_for_check(raw).to_ascii_lowercase();
    let bytes = normalized.as_bytes();

    if contains_css_token(bytes, b"@import")
        || contains_css_token(bytes, b"-moz-binding")
        || contains_css_call(bytes, b"expression")
        || contains_css_call(bytes, b"image-set")
        || contains_css_prop(bytes, b"behavior")
    {
        return false;
    }

    let mut i = 0usize;
    while i + 3 < bytes.len() {
        if bytes[i..i + 3] == *b"url" && (i == 0 || !is_css_ident_char(bytes[i - 1])) {
            let mut j = skip_ws(bytes, i + 3);
            if j < bytes.len() && bytes[j] == b'(' {
                j += 1;
                let arg_start = j;
                while j < bytes.len() && bytes[j] != b')' {
                    j += 1;
                }
                if j >= bytes.len() {
                    return false;
                }
                let inner = normalized[arg_start..j]
                    .trim()
                    .trim_matches(|c| c == '"' || c == '\'')
                    .trim();
                if !inner.starts_with('#') {
                    return false;
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }

    true
}

fn normalize_css_for_check(raw: &str) -> String {
    // Normalize CRLF / CR / FF to LF per CSS Syntax §3.3 before comment
    // stripping and escape decoding so `\75\r\nrl(...)` collapses cleanly.
    let mut lf_norm = String::with_capacity(raw.len());
    let mut raw_chars = raw.chars().peekable();
    while let Some(ch) = raw_chars.next() {
        if ch == '\r' {
            if raw_chars.peek() == Some(&'\n') {
                raw_chars.next();
            }
            lf_norm.push('\n');
        } else if ch == '\x0c' {
            lf_norm.push('\n');
        } else {
            lf_norm.push(ch);
        }
    }

    // Strip `/* ... */` comments, then decode CSS backslash escapes.
    let mut no_comments = String::with_capacity(lf_norm.len());
    let bytes = lf_norm.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            if let Some(end_rel) = find_bytes(&bytes[i + 2..], b"*/") {
                i = i + 2 + end_rel + 2;
                continue;
            }
            break;
        }
        let ch = lf_norm[i..].chars().next().unwrap();
        no_comments.push(ch);
        i += ch.len_utf8();
    }

    let mut out = String::with_capacity(no_comments.len());
    let mut chars = no_comments.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        let mut hex = String::new();
        while hex.len() < 6 && chars.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
            hex.push(chars.next().unwrap());
        }
        if !hex.is_empty() {
            if chars.peek().is_some_and(|c| c.is_ascii_whitespace()) {
                chars.next();
            }
            if let Ok(cp) = u32::from_str_radix(&hex, 16) {
                if cp > 0 {
                    if let Some(decoded) = char::from_u32(cp) {
                        out.push(decoded);
                    }
                }
            }
        } else if let Some(escaped) = chars.next() {
            out.push(escaped);
        }
    }
    out
}

fn decode_html_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'&' {
            let ch = raw[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }

        if let Some((decoded, consumed)) = decode_entity_at(&raw[i..]) {
            out.push(decoded);
            i += consumed;
        } else {
            out.push('&');
            i += 1;
        }
    }
    out
}

fn decode_entity_at(slice: &str) -> Option<(char, usize)> {
    let bytes = slice.as_bytes();
    if bytes.len() < 3 || bytes[0] != b'&' {
        return None;
    }

    if bytes[1] == b'#' {
        let (radix, start) = if bytes.len() > 2 && matches!(bytes[2], b'x' | b'X') {
            (16, 3)
        } else {
            (10, 2)
        };
        let mut end = start;
        while end < bytes.len() && (bytes[end] as char).is_digit(radix) {
            end += 1;
        }
        if end == start {
            return None;
        }
        let consumed = if end < bytes.len() && bytes[end] == b';' {
            end + 1
        } else {
            end
        };
        // Strip leading zeros per HTML5 numeric character reference rules.
        let trimmed = slice[start..end].trim_start_matches('0');
        let ch = if trimmed.is_empty() || trimmed.len() > 7 {
            '\u{FFFD}'
        } else {
            let cp = u32::from_str_radix(trimmed, radix).unwrap_or(0);
            if cp == 0 || cp > 0x10_FFFF {
                '\u{FFFD}'
            } else {
                char::from_u32(cp).unwrap_or('\u{FFFD}')
            }
        };
        return Some((ch, consumed));
    }

    let mut end = 1usize;
    while end < bytes.len() && end <= 16 && bytes[end].is_ascii_alphanumeric() {
        end += 1;
    }
    if end == 1 || end >= bytes.len() || bytes[end] != b';' {
        return None;
    }
    let name = slice[1..end].to_ascii_lowercase();
    let ch = match name.as_str() {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "bsol" => '\\',
        "colon" => ':',
        "tab" => '\t',
        "newline" => '\n',
        "lpar" => '(',
        "rpar" => ')',
        "semi" => ';',
        "num" => '#',
        _ => return None,
    };
    Some((ch, end + 1))
}

/// Rejects any unresolved `&[a-zA-Z0-9#]+;` HTML entity sequence remaining after
/// `decode_html_entities`, closing HTML5 named-entity smuggling in CSS and URLs.
fn has_unresolved_html_entity(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'#') {
                j += 1;
            }
            if j > i + 1 && j < bytes.len() && bytes[j] == b';' {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn contains_css_token(bytes: &[u8], needle: &[u8]) -> bool {
    let mut i = 0usize;
    while i + needle.len() <= bytes.len() {
        if &bytes[i..i + needle.len()] == needle
            && (i == 0 || !is_css_ident_char(bytes[i - 1]))
            && (i + needle.len() == bytes.len() || !is_css_ident_char(bytes[i + needle.len()]))
        {
            return true;
        }
        i += 1;
    }
    false
}

/// Matches CSS function calls including vendor-prefixed aliases such as
/// `-webkit-image-set(` or `-ms-expression(`.
fn contains_css_call(bytes: &[u8], name: &[u8]) -> bool {
    let mut i = 0usize;
    while i + name.len() < bytes.len() {
        if &bytes[i..i + name.len()] == name
            && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'_'))
        {
            let j = skip_ws(bytes, i + name.len());
            if j < bytes.len() && bytes[j] == b'(' {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn contains_css_prop(bytes: &[u8], name: &[u8]) -> bool {
    let mut i = 0usize;
    while i + name.len() < bytes.len() {
        if &bytes[i..i + name.len()] == name && (i == 0 || !is_css_ident_char(bytes[i - 1])) {
            let j = skip_ws(bytes, i + name.len());
            if j < bytes.len() && bytes[j] == b':' {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn is_css_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

fn scan_name_end(bytes: &[u8], start: usize) -> usize {
    let mut i = start;
    if i >= bytes.len() || !bytes[i].is_ascii_alphabetic() {
        return start;
    }
    i += 1;
    while i < bytes.len()
        && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'-' | b'_' | b':' | b'.'))
    {
        i += 1;
    }
    i
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
#[path = "mermaid_svg_safety_tests.rs"]
mod tests;
