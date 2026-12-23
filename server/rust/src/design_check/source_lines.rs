//! Style values in the added lines of template files, such as JSX and HTML. Only colour literals and
//! font families count: prose and JSX text contain words such as "red".

use super::{
    census::{CSS_WIDE, merge_uses},
    color::{hex_literals, normalize_color},
    types::{StyleUse, TokenCategory},
    values::first_font_family,
};
use crate::js;
use regex_lite::Regex;
use serde::Deserialize;
use std::sync::LazyLock;
use wasm_bindgen::prelude::*;

const MAX_LINE: usize = 2_000;
/// Attributes whose value is an id or an anchor, so "#..." after them is not a colour.
const REFERENCE_ATTRIBUTES: [&str; 6] = ["href", "id", "for", "to", "aria-controls", "data-target"];
/// Words that introduce an issue, pull request or anchor number.
const REFERENCE_WORDS: [&str; 15] = [
    "issue", "issues", "pr", "pull", "bug", "ticket", "fixes", "fix", "closes", "close",
    "resolves", "refs", "see", "no", "number",
];

/// url() contents, HTML entities and "#id" links, whose fragments are not values.
static URL_CALL: LazyLock<Regex> = LazyLock::new(|| regex(r"(?i)url\([^)]*\)"));
static HTML_ENTITY: LazyLock<Regex> = LazyLock::new(|| regex(r"&#[^;\s]*;"));
static ID_LINK: LazyLock<Regex> = LazyLock::new(|| regex(r##"(?i)href=(?:"#[^"']*"|'#[^"']*')"##));
static COLOUR_CALL: LazyLock<Regex> =
    LazyLock::new(|| regex(r"(?i)(?:rgba?|hsla?|oklch|oklab|color)\([^)]{0,120}\)"));
static FONT_FAMILY_CSS: LazyLock<Regex> =
    LazyLock::new(|| regex(r#"(?i)\bfont-family\s*:\s*("[^"]*"|'[^']*'|[^;}"'\s][^;}"']*)"#));
static FONT_FAMILY_JS: LazyLock<Regex> =
    LazyLock::new(|| regex(r#"\bfontFamily\s*:\s*(?:"(.*?)"|'(.*?)')"#));

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

#[derive(Deserialize)]
pub struct SourceLine {
    pub line: f64,
    pub text: String,
}

#[wasm_bindgen(js_name = usesFromSourceLines)]
pub fn uses_from_source_lines_js(file: &str, lines: JsValue) -> Result<JsValue, JsError> {
    let lines: Vec<SourceLine> = js::from_js(lines)?;
    js::to_js(&uses_from_source_lines(file, &lines))
}

pub fn uses_from_source_lines(file: &str, lines: &[SourceLine]) -> Vec<StyleUse> {
    let mut all = Vec::new();
    for SourceLine { line, text } in lines {
        let text = without_references(js::clip(text, MAX_LINE));
        let mut add = |category: TokenCategory, value: String| {
            all.push(StyleUse {
                category,
                property: category.id().to_string(),
                raw: value.clone(),
                value,
                count: 1.0,
                samples: vec![format!("{file}:{line}")],
            });
        };
        colour_literals(&text)
            .into_iter()
            .for_each(|colour| add(TokenCategory::Color, colour));
        if let Some(family) = font_family(&text)
            && !CSS_WIDE.contains(&family.as_str())
        {
            add(TokenCategory::FontFamily, family);
        }
    }
    merge_uses(all)
}

fn without_references(text: &str) -> String {
    if !text.contains(['(', '#']) {
        return text.to_string();
    }
    let text = URL_CALL.replace_all(text, "url()");
    if !text.contains('#') {
        return text.into_owned();
    }
    let text = HTML_ENTITY.replace_all(&text, " ");
    ID_LINK.replace_all(&text, "href=\"\"").into_owned()
}

/// The colours written in a line, normalised, in order.
fn colour_literals(text: &str) -> Vec<String> {
    let mut found: Vec<(usize, &str)> = hex_literals(text)
        .filter(|(at, literal)| {
            !text[at + literal.len()..].starts_with(is_word)
                && is_colour(&text[..*at], &literal[1..])
        })
        .collect();
    // The patterns are slow to search with, so start them where a match can start.
    let mut from = if text.contains('(') { 0 } else { text.len() };
    while let Some(call) = COLOUR_CALL.find_at(text, from) {
        // In "my-color(" the name is part of a longer word. Another call can start inside this one.
        if text[..call.start()].ends_with(|c| is_word(c) || c == '-') {
            from = call.start() + 1;
        } else {
            found.push((call.start(), call.as_str()));
            from = call.end();
        }
    }
    found.sort_by_key(|(at, _)| *at);
    found
        .iter()
        .filter_map(|(_, colour)| normalize_color(colour))
        .collect()
}

/// Whether the hex digits that follow `before` and "#" are a colour. The character before must start
/// a value, and digits alone, such as an issue number, need a value-like context.
fn is_colour(before: &str, digits: &str) -> bool {
    let opens_value = |text: &str| text.ends_with(['"', '\'', '`', '[', '(', ',', ':']);
    let after_space = before.ends_with(js::is_space);
    if !(before.is_empty() || after_space || opens_value(before) || before.ends_with('=')) {
        return false;
    }
    if follows_reference_attribute(before) || (after_space && follows_reference_word(before)) {
        return false;
    }
    if !digits.bytes().all(|b| b.is_ascii_digit()) || opens_value(before) {
        return true;
    }
    after_space && (before.contains(':') || opens_value(before.trim_end_matches(js::is_space)))
}

/// True after `href=`, `id="` and the like.
fn follows_reference_attribute(before: &str) -> bool {
    let before = before.strip_suffix(['"', '\'']).unwrap_or(before);
    let Some(name) = before.trim_end_matches(js::is_space).strip_suffix('=') else {
        return false;
    };
    let name = name.trim_end_matches(js::is_space);
    is_one_of(
        last_word(name, |c| is_word(c) || c == '-'),
        &REFERENCE_ATTRIBUTES,
    )
}

fn follows_reference_word(before: &str) -> bool {
    is_one_of(
        last_word(before.trim_end_matches(js::is_space), is_word),
        &REFERENCE_WORDS,
    )
}

fn last_word(text: &str, is_part: impl Fn(char) -> bool) -> &str {
    &text[text.trim_end_matches(is_part).len()..]
}

fn is_one_of(word: &str, known: &[&str]) -> bool {
    known.iter().any(|k| word.eq_ignore_ascii_case(k))
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The first family named by a font-family declaration in a line.
fn font_family(text: &str) -> Option<String> {
    let start = text.to_ascii_lowercase().find("font")?;
    if let Some(css) = FONT_FAMILY_CSS.captures_at(text, start) {
        return first_font_family(&css[1]);
    }
    let js = FONT_FAMILY_JS.captures_at(text, start)?;
    first_font_family(js.get(1).or(js.get(2))?.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_colours_from_references() {
        for (line, expected) in [
            ("fill=\"#fff\"", vec!["#ffffff"]),
            ("color: #123;", vec!["#112233"]),
            ("fixes #123", vec![]),
            ("href=\"#abc\"", vec![]),
            ("id = '#abc", vec![]),
            ("my-color(rgb(1,2,3))", vec!["#010203"]),
        ] {
            assert_eq!(
                colour_literals(&without_references(line)),
                expected,
                "{line}"
            );
        }
    }
}
