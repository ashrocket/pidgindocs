//! A tolerant stylesheet reader. Malformed input never fails, and every loop is bounded.
//! Positions are byte offsets. Every delimiter is ASCII, so scanning bytes never splits a character.

use crate::js;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

const MAX_INPUT_CHARS: usize = 2_000_000;
const MAX_DEPTH: usize = 32;
/// `parse_css` stops after this many declarations.
const MAX_DECLARATIONS: usize = 20_000;
const MAX_SELECTOR_CHARS: usize = 1_000;
const GROUPING_AT_RULES: [&str; 5] = ["media", "supports", "layer", "container", "scope"];
const MAX_RESOLVED: usize = 2_000;
const MAX_SUBSTITUTIONS: usize = 200;
const MAX_VAR_DEPTH: usize = 8;

/// One declaration found in a stylesheet, with the rule it belongs to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CssDeclaration {
    /// The rule's selector, white space collapsed. "" outside any rule.
    pub selector: String,
    /// Lower case, except custom properties ("--Name" keeps its case).
    pub property: String,
    /// Trimmed, with "!important" removed.
    pub value: String,
    /// The 1-based line of the property name in the input.
    pub line: usize,
    /// The innermost enclosing at-rule prelude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_rule: Option<String>,
}

pub type Vars = HashMap<String, String>;

struct Statement {
    prelude: String,
    line: usize,
    /// Present when the statement is followed by a block.
    body: Option<Vec<Statement>>,
}

struct Source {
    text: String,
    /// Offsets of the line breaks.
    breaks: Vec<usize>,
}

#[wasm_bindgen(js_name = parseCss)]
pub fn parse_css_js(text: &str) -> Result<JsValue, JsError> {
    js::to_js(&parse_css(text))
}

#[wasm_bindgen(js_name = customProperties)]
pub fn custom_properties_js(declarations: JsValue) -> Result<JsValue, JsError> {
    let declarations: Vec<CssDeclaration> = js::from_js(declarations)?;
    js::to_js(&custom_properties(&declarations))
}

/// Replaces the var() references in each value.
#[wasm_bindgen(js_name = resolveVars)]
pub fn resolve_vars_js(values: Vec<String>, vars: JsValue) -> Result<Vec<String>, JsError> {
    let vars: Vars = js::from_js(vars)?;
    Ok(values
        .iter()
        .map(|value| resolve_vars(value, &vars))
        .collect())
}

/// Parses stylesheet text into declarations.
pub fn parse_css(text: &str) -> Vec<CssDeclaration> {
    let text = strip_comments(js::clip(text, MAX_INPUT_CHARS));
    let breaks = text.match_indices('\n').map(|(at, _)| at).collect();
    let (statements, _) = read_block(&Source { text, breaks }, 0, 0);
    let mut out = Vec::new();
    collect(statements, "", None, &mut out);
    out
}

/// Each custom property with its base-theme value, or with its first value when no base definition
/// exists. Properties with a base value come first.
pub fn custom_properties(declarations: &[CssDeclaration]) -> Vec<(&str, &str)> {
    let mut out: Vec<(&str, &str)> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    let (base, other): (Vec<_>, Vec<_>) = declarations
        .iter()
        .filter(|d| d.property.starts_with("--"))
        .partition(|d| d.at_rule.is_none() && is_base_selector(&d.selector));
    for d in base {
        let at = *index.entry(&d.property).or_insert(out.len());
        if at == out.len() {
            out.push((&d.property, &d.value));
        } else {
            out[at].1 = &d.value; // The last base definition wins.
        }
    }
    let mut seen: HashSet<&str> = index.into_keys().collect();
    out.extend(
        other
            .iter()
            .filter(|d| seen.insert(&d.property))
            .map(|d| (&*d.property, &*d.value)),
    );
    out
}

/// Replaces var(--name) and var(--name, fallback) with known values. Output stops at 2,000
/// characters and after 200 substitutions; the rest of the text is left as it is.
pub fn resolve_vars(value: &str, vars: &Vars) -> String {
    expand_vars(value, vars, MAX_VAR_DEPTH, &mut 0)
}

/// The targets of the @import statements in stylesheet text, as written.
#[wasm_bindgen(js_name = importTargets)]
pub fn import_targets(css: &str) -> Vec<String> {
    let text = strip_comments(js::clip(css, MAX_INPUT_CHARS));
    let mut targets = Vec::new();
    let mut rest = text.as_str();
    while let Some(at) = find_ignore_case(rest, "@import") {
        rest = &rest[at + "@import".len()..];
        if let Some((target, after)) = import_target(rest) {
            targets.push(target.to_string());
            rest = after;
        }
    }
    targets
}

/// Reads the quoted string or url() after "@import". Returns it with the text that follows.
fn import_target(text: &str) -> Option<(&str, &str)> {
    let start = text.trim_start_matches(js::is_space);
    if start.len() == text.len() {
        return None;
    }
    if find_ignore_case(start.get(..4).unwrap_or(""), "url(").is_none() {
        return quoted(start);
    }
    let inner = start[4..].trim_start_matches(js::is_space);
    let (target, after) = quoted(inner).unwrap_or_else(|| {
        let end = inner.find(|c| matches!(c, ')' | '"' | '\'') || js::is_space(c));
        inner.split_at(end.unwrap_or(inner.len()))
    });
    Some((
        target,
        after.trim_start_matches(js::is_space).strip_prefix(')')?,
    ))
}

/// The contents of the quoted string at the start of the text, with the text after it.
fn quoted(text: &str) -> Option<(&str, &str)> {
    let quote = text.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    text[1..].split_once(quote)
}

fn find_ignore_case(text: &str, needle: &str) -> Option<usize> {
    let needle = needle.as_bytes();
    text.as_bytes()
        .windows(needle.len())
        .position(|window| window.eq_ignore_ascii_case(needle))
}

fn expand_vars(value: &str, vars: &Vars, depth: usize, substitutions: &mut usize) -> String {
    if depth == 0 {
        return js::clip(value, MAX_RESOLVED).to_string();
    }
    let mut out = String::new();
    let mut length = 0;
    let mut rest = value;
    while length < MAX_RESOLVED && *substitutions < MAX_SUBSTITUTIONS {
        let Some(start) = find_ignore_case(rest, "var(") else {
            break;
        };
        let Some(close) = matching_paren(rest, start + 3) else {
            break;
        };
        *substitutions += 1;
        let inner = &rest[start + 4..close];
        let (name, fallback) = match top_level_comma(inner) {
            Some(comma) => (&inner[..comma], Some(js::trim(&inner[comma + 1..]))),
            None => (inner, None),
        };
        let replacement = match vars.get(js::trim(name)).map(String::as_str).or(fallback) {
            Some(found) => expand_vars(found, vars, depth - 1, substitutions),
            None => rest[start..=close].to_string(),
        };
        length += js::length(&rest[..start]) + js::length(&replacement);
        out.push_str(&rest[..start]);
        out.push_str(&replacement);
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    js::clip(&out, MAX_RESOLVED).to_string()
}

/// Tracks whether a scan is inside a quoted string.
#[derive(Default)]
struct Quotes {
    open: Option<u8>,
    escaped: bool,
}

impl Quotes {
    /// Reads the next byte. True when it is a quote or inside a quoted string.
    fn read(&mut self, byte: u8) -> bool {
        match self.open {
            Some(_) if self.escaped => self.escaped = false,
            Some(_) if byte == b'\\' => self.escaped = true,
            Some(quote) if byte == quote => self.open = None,
            Some(_) => {}
            None if matches!(byte, b'"' | b'\'') => self.open = Some(byte),
            None => return false,
        }
        true
    }
}

/// Replaces comments with their line breaks, so line numbers stay right. Text in quotes is kept.
fn strip_comments(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut quotes = Quotes::default();
    let mut kept = 0;
    let mut i = 0;
    while i < bytes.len() {
        if !quotes.read(bytes[i]) && bytes[i..].starts_with(b"/*") {
            let end = text[i + 2..]
                .find("*/")
                .map_or(text.len(), |close| i + close + 4);
            out.push_str(&text[kept..i]);
            out.push(' ');
            out.extend(text[i..end].matches('\n'));
            kept = end;
            i = end;
        } else {
            i += 1;
        }
    }
    out.push_str(&text[kept..]);
    out
}

/// Reads statements up to the matching "}", or to the end of the text at depth 0. Returns them with
/// the offset after the block.
fn read_block(source: &Source, from: usize, depth: usize) -> (Vec<Statement>, usize) {
    let bytes = source.text.as_bytes();
    let mut out = Vec::new();
    let mut quotes = Quotes::default();
    let mut parens = 0usize;
    let mut start = from;
    let mut i = from;
    while i < bytes.len() {
        let byte = bytes[i];
        i += 1;
        if quotes.read(byte) {
            continue;
        }
        match byte {
            b'(' => parens += 1,
            b')' => parens = parens.saturating_sub(1),
            _ if parens > 0 => {}
            b';' => {
                out.extend(statement(source, start, i - 1, None));
                start = i;
            }
            b'{' if depth >= MAX_DEPTH => {
                i = skip_block(bytes, i);
                start = i;
            }
            b'{' => {
                let (body, end) = read_block(source, i, depth + 1);
                out.extend(statement(source, start, i - 1, Some(body)));
                i = end;
                start = i;
            }
            b'}' => {
                if depth > 0 {
                    out.extend(statement(source, start, i - 1, None));
                    return (out, i);
                }
                start = i;
            }
            _ => {}
        }
    }
    out.extend(statement(source, start, bytes.len(), None));
    (out, bytes.len())
}

/// The statement between two offsets, or None when there is only white space.
fn statement(
    source: &Source,
    from: usize,
    to: usize,
    body: Option<Vec<Statement>>,
) -> Option<Statement> {
    let text = source.text.get(from..to)?;
    let prelude = js::collapse(text);
    if prelude.is_empty() {
        return None;
    }
    let indent = text.len()
        - text
            .trim_start_matches([' ', '\t', '\n', '\r', '\u{c}'])
            .len();
    let line = source.breaks.partition_point(|at| *at < from + indent) + 1;
    Some(Statement {
        prelude,
        line,
        body,
    })
}

/// The offset after the "}" that closes a block whose content starts at `from`.
fn skip_block(bytes: &[u8], from: usize) -> usize {
    let mut quotes = Quotes::default();
    let mut depth = 1;
    for (i, byte) in bytes.iter().enumerate().skip(from) {
        if quotes.read(*byte) {
            continue;
        }
        match byte {
            b'{' => depth += 1,
            b'}' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return i + 1;
        }
    }
    bytes.len()
}

fn collect(
    statements: Vec<Statement>,
    selector: &str,
    at_rule: Option<&str>,
    out: &mut Vec<CssDeclaration>,
) {
    for Statement {
        prelude,
        line,
        body,
    } in statements
    {
        if out.len() >= MAX_DECLARATIONS {
            return;
        }
        match (body, prelude.starts_with('@')) {
            (None, true) => {}
            (None, false) => out.extend(declaration(&prelude, line, selector, at_rule)),
            // Only grouping at-rules hold rules; @font-face, @keyframes and the like are skipped.
            (Some(body), true) => {
                if is_grouping_at_rule(&prelude) {
                    collect(
                        body,
                        selector,
                        Some(js::clip(&prelude, MAX_SELECTOR_CHARS)),
                        out,
                    );
                }
            }
            (Some(body), false) => {
                collect(body, &nested_selector(selector, &prelude), at_rule, out)
            }
        }
    }
}

fn is_grouping_at_rule(prelude: &str) -> bool {
    let name = prelude[1..]
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        .next();
    name.is_some_and(|name| {
        GROUPING_AT_RULES
            .iter()
            .any(|known| name.eq_ignore_ascii_case(known))
    })
}

fn declaration(
    text: &str,
    line: usize,
    selector: &str,
    at_rule: Option<&str>,
) -> Option<CssDeclaration> {
    let (property, value) = text.split_once(':')?;
    let property = js::trim(property);
    let value = without_important(js::trim(value));
    if property.is_empty() || value.is_empty() {
        return None;
    }
    Some(CssDeclaration {
        selector: selector.to_string(),
        property: if property.starts_with("--") {
            property.to_string()
        } else {
            property.to_lowercase()
        },
        value: value.to_string(),
        line,
        at_rule: at_rule.map(str::to_string),
    })
}

/// Removes a final "!important" from a trimmed value.
fn without_important(value: &str) -> &str {
    let Some(at) = value.len().checked_sub("important".len()) else {
        return value;
    };
    match value.get(at..) {
        Some(end) if end.eq_ignore_ascii_case("important") => js::trim(&value[..at])
            .strip_suffix('!')
            .map_or(value, js::trim),
        _ => value,
    }
}

/// CSS nesting: "&" stands for the parent selector, and anything else is a descendant.
fn nested_selector(parent: &str, own: &str) -> String {
    let own = js::clip(own, MAX_SELECTOR_CHARS);
    let joined = match own.strip_prefix('&') {
        _ if parent.is_empty() => own.to_string(),
        Some(suffix) => format!("{parent}{suffix}"),
        None => format!("{parent} {own}"),
    };
    js::clip(&js::collapse(&joined), MAX_SELECTOR_CHARS).to_string()
}

fn is_base_selector(selector: &str) -> bool {
    selector.split(',').any(|part| {
        [":root", "html", "body"]
            .iter()
            .any(|base| js::trim(part).eq_ignore_ascii_case(base))
    })
}

/// The offset of the ")" that closes the "(" at `open`.
fn matching_paren(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0;
    for (i, byte) in text.bytes().enumerate().skip(open) {
        match byte {
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some(i);
        }
    }
    None
}

fn top_level_comma(text: &str) -> Option<usize> {
    let mut depth = 0;
    text.bytes().position(|byte| {
        match byte {
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ => {}
        }
        byte == b',' && depth == 0
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_nested_rules_with_line_numbers() {
        let css = "/* a\nb */ .a {\n  color: red ! important;\n  &:hover { margin: 0 }\n}";
        let found: Vec<_> = parse_css(css)
            .into_iter()
            .map(|d| (d.selector, d.property, d.value, d.line))
            .collect();
        let expected = [(".a", "color", "red", 3), (".a:hover", "margin", "0", 4)]
            .map(|(s, p, v, line)| (s.to_string(), p.to_string(), v.to_string(), line));
        assert_eq!(found, expected);
    }

    #[test]
    fn resolves_vars_and_stops_on_a_cycle() {
        let vars = Vars::from([
            ("--a".to_string(), "VAR(--b, blue)".to_string()),
            ("--loop".to_string(), "var(--loop)".to_string()),
        ]);
        assert_eq!(resolve_vars("1px var(--a) é", &vars), "1px blue é");
        assert_eq!(resolve_vars("var(--loop)", &vars), "var(--loop)");
        assert_eq!(resolve_vars("var(--none)", &vars), "var(--none)");
    }

    #[test]
    fn reads_import_targets() {
        let css =
            "@import url( 'a.css' ); @IMPORT \"b.css\"; @import url(c.css) print; @important x;";
        assert_eq!(import_targets(css), ["a.css", "b.css", "c.css"]);
    }
}
