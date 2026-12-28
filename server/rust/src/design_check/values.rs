//! Normalisation of the values that are not colours: lengths, font families and font weights, and
//! the properties that belong to each category.

use super::{color::extract_colors, types::TokenCategory};
use crate::js;
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// The root font size that converts rem and em to pixels.
const ROOT_FONT_PX: f64 = 16.0;
/// Longer inputs are never a single value.
const MAX_INPUT: usize = 200;
/// `normalize_for_category` reads at most this many characters of a value.
const MAX_VALUE: usize = 4000;

const GENERIC_FAMILIES: [&str; 15] = [
    "serif",
    "sans-serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-serif",
    "ui-sans-serif",
    "ui-monospace",
    "ui-rounded",
    "emoji",
    "math",
    "fangsong",
    "-apple-system",
    "blinkmacsystemfont",
];

/// The parts of a font shorthand. A missing part is left out.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontShorthand {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weight: Option<String>,
    pub size_px: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
}

/// Pixels for one length ("16px", "1rem", "1em", "0"). None for anything else, including negatives.
#[wasm_bindgen(js_name = parseLengthPx)]
pub fn parse_length_px(raw: &str) -> Option<f64> {
    let value = js::trim(raw).to_lowercase();
    if js::length(&value) > MAX_INPUT {
        return None;
    }
    let digits = value.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    if !digits.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let n: f64 = digits.parse().ok()?;
    let px = match &value[digits.len()..] {
        "" if n == 0.0 => 0.0,
        "px" => n,
        "rem" | "em" => n * ROOT_FONT_PX,
        _ => return None,
    };
    px.is_finite().then_some(px)
}

/// A length as a plain pixel number string, rounded to three decimals ("16", "12.5").
#[wasm_bindgen(js_name = normalizeLength)]
pub fn normalize_length(raw: &str) -> Option<String> {
    let px = parse_length_px(raw)?;
    if px >= 1e21 {
        return Some(format!("{px:e}").replace('e', "e+")); // How JavaScript writes large numbers.
    }
    // An odd sixteenth lies halfway between two results. JavaScript rounds it up, Rust to even.
    let halfway = (px * 16.0) % 2.0 == 1.0;
    let rounded = format!("{:.3}", if halfway { px.next_up() } else { px });
    Some(
        rounded
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string(),
    )
}

/// The first family in a font-family list: unquoted, lower case, white space collapsed.
#[wasm_bindgen(js_name = firstFontFamily)]
pub fn first_font_family(raw: &str) -> Option<String> {
    let value = js::trim(raw);
    if js::length(value) > MAX_INPUT || value.to_lowercase().starts_with("var(") {
        return None;
    }
    let first = js::trim(value.split(',').next()?);
    let unquoted = ['"', '\'']
        .iter()
        .find_map(|quote| first.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(first);
    let name = js::words(unquoted)
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    (!name.is_empty()).then_some(name)
}

/// True for the CSS generic family keywords and the system UI font aliases.
#[wasm_bindgen(js_name = isGenericFontFamily)]
pub fn is_generic_font_family(name: &str) -> bool {
    GENERIC_FAMILIES.contains(&js::trim(name).to_lowercase().as_str())
}

/// A font weight as a number string: "normal" is 400, "bold" is 700, integers 1 to 1000 pass through.
#[wasm_bindgen(js_name = normalizeFontWeight)]
pub fn normalize_font_weight(raw: &str) -> Option<String> {
    let value = js::trim(raw).to_lowercase();
    if js::length(&value) > MAX_INPUT {
        return None;
    }
    match value.as_str() {
        "normal" => Some("400".to_string()),
        "bold" => Some("700".to_string()),
        digits if digits.bytes().all(|b| b.is_ascii_digit()) => {
            let n: u32 = digits.parse().ok()?;
            (1..=1000).contains(&n).then(|| n.to_string())
        }
        _ => None,
    }
}

#[wasm_bindgen(js_name = parseFontShorthand)]
pub fn parse_font_shorthand_js(raw: &str) -> Result<JsValue, JsError> {
    js::to_js(&parse_font_shorthand(raw))
}

/// Parses a font shorthand such as "700 18px/1.25 'Poppins', sans-serif". None when no size is
/// found. The family is omitted when it is a var() reference.
pub fn parse_font_shorthand(raw: &str) -> Option<FontShorthand> {
    if js::length(js::trim(raw)) > MAX_INPUT {
        return None;
    }
    let is_keyword = |word: &&str| {
        ["italic", "oblique", "normal", "small-caps"].contains(&word.to_lowercase().as_str())
    };
    let mut parts = js::words(raw).skip_while(is_keyword).peekable();
    let weight = parts.peek().and_then(|word| normalize_font_weight(word));
    if weight.is_some() {
        parts.next();
    }
    let size_px = normalize_length(parts.next()?.split('/').next()?)?;
    if parts.next_if_eq(&"/").is_some() {
        parts.next(); // The line height of "18px / 1.25".
    }
    let family = first_font_family(&parts.collect::<Vec<_>>().join(" "));
    Some(FontShorthand {
        weight,
        size_px,
        family,
    })
}

#[wasm_bindgen(js_name = categoryForProperty)]
pub fn category_for_property_js(property: &str) -> Option<String> {
    category_for_property(property).map(|category| category.id().to_string())
}

/// The token category a CSS property belongs to, or None when the check does not compare it.
pub fn category_for_property(property: &str) -> Option<TokenCategory> {
    match property.to_lowercase().as_str() {
        "color"
        | "background-color"
        | "background"
        | "background-image"
        | "border-color"
        | "border-top-color"
        | "border-right-color"
        | "border-bottom-color"
        | "border-left-color"
        | "border"
        | "border-top"
        | "border-right"
        | "border-bottom"
        | "border-left"
        | "outline-color"
        | "outline"
        | "fill"
        | "stroke"
        | "caret-color"
        | "accent-color"
        | "text-decoration-color"
        | "column-rule-color"
        | "box-shadow"
        | "text-shadow" => Some(TokenCategory::Color),
        "font-family" => Some(TokenCategory::FontFamily),
        "font-size" => Some(TokenCategory::FontSize),
        "font-weight" => Some(TokenCategory::FontWeight),
        "border-radius"
        | "border-top-left-radius"
        | "border-top-right-radius"
        | "border-bottom-right-radius"
        | "border-bottom-left-radius" => Some(TokenCategory::Radius),
        "padding" | "margin" | "padding-top" | "padding-right" | "padding-bottom"
        | "padding-left" | "margin-top" | "margin-right" | "margin-bottom" | "margin-left"
        | "gap" | "row-gap" | "column-gap" => Some(TokenCategory::Space),
        _ => None,
    }
}

/// The normalised values of one raw value for a category id. An empty list means nothing to compare.
#[wasm_bindgen(js_name = normalizeForCategory)]
pub fn normalize_for_category(category: &str, raw: &str) -> Vec<String> {
    let value = js::clip(raw, MAX_VALUE);
    match category {
        "color" => extract_colors(value),
        "font-family" => first_font_family(value).into_iter().collect(),
        "font-size" => normalize_length(value).into_iter().collect(),
        "font-weight" => normalize_font_weight(value).into_iter().collect(),
        "radius" => length_parts(value, 8),
        "space" => length_parts(value, 4),
        _ => Vec::new(),
    }
}

/// The first `max` parts of a shorthand, split on white space and slashes, as pixel strings.
fn length_parts(value: &str, max: usize) -> Vec<String> {
    value
        .split(|c| js::is_space(c) || c == '/')
        .filter(|part| !part.is_empty())
        .take(max)
        .filter_map(normalize_length)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lengths_become_short_pixel_strings() {
        for (input, expected) in [
            ("16px", Some("16")),
            (".5rem", Some("8")),
            ("0", Some("0")),
            ("0.0625px", Some("0.063")),
            ("1000px", Some("1000")),
            ("-4px", None),
            ("16", None),
            ("50%", None),
            ("", None),
        ] {
            assert_eq!(normalize_length(input).as_deref(), expected, "{input}");
        }
    }

    #[test]
    fn font_shorthand_with_a_spaced_line_height() {
        let parsed = parse_font_shorthand("italic 700 18px / 1.25 'Open  Sans', serif").unwrap();
        assert_eq!(parsed.weight.as_deref(), Some("700"));
        assert_eq!(parsed.size_px, "18");
        assert_eq!(parsed.family.as_deref(), Some("open sans"));
    }
}
