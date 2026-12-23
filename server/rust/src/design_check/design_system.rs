//! Builds a design system profile from its CSS custom properties, its stylesheet values, or an ADSF
//! or DTCG token file.

use super::{
    census::CSS_WIDE,
    color::{Rgba, base_hex, normalize_color},
    css_parse::{CssDeclaration, Vars, custom_properties, parse_css, resolve_vars},
    types::{DesignToken, TokenCategory},
    values::{
        FontShorthand, category_for_property, first_font_family, is_generic_font_family,
        normalize_font_weight, normalize_for_category, normalize_length, parse_font_shorthand,
    },
};
use crate::js;
use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::HashSet, sync::LazyLock};
use url::{Position, Url};
use wasm_bindgen::prelude::*;

const MAX_TOKENS: usize = 400;
const MAX_RULES: usize = 20;
const MAX_ADSF_RULES: usize = 40;
const MAX_RULE_CHARS: usize = 300;
const MAX_RAW: usize = 120;
const MAX_TEXT: usize = 8_000;
const MAX_TOKEN_DEPTH: usize = 12;
const MAX_ALIAS_DEPTH: usize = 8;
/// Keywords that a font-* custom property can hold but that are not family names.
const NOT_FAMILY_VALUES: [&str; 13] = [
    "bold",
    "bolder",
    "lighter",
    "normal",
    "italic",
    "oblique",
    "swap",
    "block",
    "fallback",
    "optional",
    "auto",
    "none",
    "small-caps",
];

static RULE_SENTENCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:must|never|always|only|do not|don't|avoid|should|shall|required|not allowed|reserved for|use .{1,40} for)\b",
    )
    .expect("a valid pattern")
});
static TEXT_SIZE_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|-)(?:fs-|text-(?:xs|sm|base|md|lg|xl|\d))").expect("a valid pattern")
});

#[derive(Debug, Serialize)]
pub struct DesignSystemProfile {
    kind: &'static str,
    url: String,
    name: String,
    tokens: Vec<DesignToken>,
    rules: Vec<String>,
    text: String,
    notes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CssSource {
    css_texts: Vec<String>,
    url: String,
    name: String,
    text: String,
    notes: Option<Vec<String>>,
}

#[wasm_bindgen(js_name = tokensFromCustomProperty)]
pub fn tokens_from_custom_property_js(
    name: &str,
    value: &str,
    raw: &str,
) -> Result<JsValue, JsError> {
    js::to_js(&tokens_from_custom_property(name, value, raw))
}

#[wasm_bindgen(js_name = tokensFromCss)]
pub fn tokens_from_css_js(declarations: JsValue) -> Result<JsValue, JsError> {
    js::to_js(&tokens_from_css(&js::from_js::<Vec<CssDeclaration>>(
        declarations,
    )?))
}

#[wasm_bindgen(js_name = profileFromCss)]
pub fn profile_from_css_js(source: JsValue) -> Result<JsValue, JsError> {
    js::to_js(&profile_from_css(js::from_js(source)?))
}

#[wasm_bindgen(js_name = profileFromJson)]
pub fn profile_from_json_js(json: JsValue, url: &str) -> Result<JsValue, JsError> {
    let json = serde_json::from_str(&js::json_text(&json)).unwrap_or_default();
    js::to_js(&profile_from_json(&json, url))
}

/// Classifies one custom property (its name starts with "--") into zero or more tokens.
pub fn tokens_from_custom_property(name: &str, resolved: &str, raw: &str) -> Vec<DesignToken> {
    let value = js::trim(resolved);
    if CSS_WIDE.contains(&value.to_lowercase().as_str()) {
        return Vec::new();
    }
    let lower = name.to_lowercase();
    if let Some(color) = normalize_color(value) {
        return vec![token(name, TokenCategory::Color, color, raw)];
    }
    if lower.contains("weight")
        && let Some(weight) = normalize_font_weight(value)
    {
        return vec![token(name, TokenCategory::FontWeight, weight, raw)];
    }
    if let Some(px) = normalize_length(value) {
        return vec![token(name, length_category(&lower), px, raw)];
    }
    if contains_any(
        &lower,
        &["type", "font", "text", "heading", "body", "label", "title"],
    ) && let Some(font) = parse_font_shorthand(value)
    {
        return shorthand_tokens(name, font, raw);
    }
    font_family_of(&lower, value)
        .map(|family| token(name, TokenCategory::FontFamily, family, raw))
        .into_iter()
        .collect()
}

/// Named tokens and observed palette values from a stylesheet.
pub fn tokens_from_css(declarations: &[CssDeclaration]) -> Vec<DesignToken> {
    let properties = custom_properties(declarations);
    let vars: Vars = properties
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    let mut tokens: Vec<DesignToken> = properties
        .iter()
        .flat_map(|(name, value)| {
            tokens_from_custom_property(name, &resolve_vars(value, &vars), value)
        })
        .take(MAX_TOKENS)
        .collect();
    let observed = observed_tokens(declarations, &vars, &tokens);
    tokens.extend(observed);
    tokens.truncate(MAX_TOKENS);
    tokens
}

/// Plain-language rule sentences from a design system's text.
#[wasm_bindgen(js_name = rulesFromText)]
pub fn rules_from_text(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    text.split(['.', '!', '?', '\r', '\n'])
        .map(js::collapse)
        .filter(|sentence| (20..=MAX_RULE_CHARS).contains(&js::length(sentence)))
        .filter(|sentence| RULE_SENTENCE.is_match(sentence) && seen.insert(sentence.to_lowercase()))
        .take(MAX_RULES)
        .collect()
}

/// A profile from stylesheet texts. Adds a note when no named tokens were found.
pub fn profile_from_css(source: CssSource) -> DesignSystemProfile {
    let declarations: Vec<_> = source
        .css_texts
        .iter()
        .flat_map(|text| parse_css(text))
        .collect();
    let tokens = tokens_from_css(&declarations);
    let mut notes = source.notes.unwrap_or_default();
    if tokens.iter().all(|token| token.observed == Some(true)) {
        notes.push(
            "The design system declares no named tokens (CSS custom properties); the values its own pages use were taken as the palette."
                .to_string(),
        );
    }
    DesignSystemProfile {
        kind: "css",
        url: source.url,
        name: source.name,
        tokens,
        rules: rules_from_text(&source.text),
        text: js::clip(&source.text, MAX_TEXT).to_string(),
        notes,
    }
}

/// A profile from an ADSF document or a DTCG token file. None when no token is found.
pub fn profile_from_json(json: &Value, url: &str) -> Option<DesignSystemProfile> {
    let json = json.as_object()?;
    let text_of = |key: &str| json.get(key).and_then(Value::as_str);
    let adsf = text_of("format") == Some("adsf");
    let root = if adsf {
        json.get("tokens")?.as_object()?
    } else {
        json
    };

    let mut tokens = Vec::new();
    collect_tokens(root, &mut Vec::new(), None, root, &mut tokens);
    tokens.truncate(MAX_TOKENS);
    if tokens.is_empty() {
        return None;
    }

    let dtcg_name = if adsf { None } else { text_of("$name") };
    let description = text_of(if adsf { "description" } else { "$description" });
    Some(DesignSystemProfile {
        kind: if adsf { "adsf" } else { "tokens-json" },
        url: url.to_string(),
        name: dtcg_name
            .or(text_of("name"))
            .map_or_else(|| host_of(url), str::to_string),
        tokens,
        rules: if adsf {
            adsf_rules(json.get("rules"))
        } else {
            Vec::new()
        },
        text: js::clip(description.unwrap_or_default(), MAX_TEXT).to_string(),
        notes: Vec::new(),
    })
}

fn token(
    name: impl Into<String>,
    category: TokenCategory,
    value: String,
    raw: &str,
) -> DesignToken {
    DesignToken {
        name: name.into(),
        category,
        value,
        raw: raw.to_string(),
        description: None,
        observed: None,
    }
}

/// Colours and families that a stylesheet uses but does not name.
fn observed_tokens(
    declarations: &[CssDeclaration],
    vars: &Vars,
    named: &[DesignToken],
) -> Vec<DesignToken> {
    let mut known: HashSet<(TokenCategory, String)> = named
        .iter()
        .map(|t| member_key(t.category, &t.value))
        .collect();
    let mut found = Vec::new();
    for declaration in declarations {
        let category = match category_for_property(&declaration.property) {
            Some(category @ (TokenCategory::Color | TokenCategory::FontFamily)) => category,
            None if declaration.property == "font" => TokenCategory::FontFamily,
            _ => continue,
        };
        let resolved = resolve_vars(&declaration.value, vars);
        if CSS_WIDE.contains(&js::trim(&resolved).to_lowercase().as_str()) {
            continue;
        }
        let values = if declaration.property == "font" {
            parse_font_shorthand(&resolved)
                .and_then(|font| font.family)
                .into_iter()
                .collect()
        } else {
            normalize_for_category(category.id(), &resolved)
        };
        for value in values {
            let generic = category == TokenCategory::FontFamily && is_generic_font_family(&value);
            if generic
                || CSS_WIDE.contains(&value.as_str())
                || !known.insert(member_key(category, &value))
            {
                continue;
            }
            let mut observed = token(format!("unnamed {value}"), category, value.clone(), &value);
            observed.observed = Some(true);
            found.push(observed);
        }
    }
    found.sort_by(|a, b| {
        a.category
            .cmp(&b.category)
            .then_with(|| js::compare(&a.value, &b.value))
    });
    found
}

/// Tells whether a value already has a token. Colours compare by their "#rrggbb" part only.
fn member_key(category: TokenCategory, value: &str) -> (TokenCategory, String) {
    let value = if category == TokenCategory::Color {
        base_hex(value)
    } else {
        value
    };
    (category, value.to_string())
}

fn shorthand_tokens(name: &str, font: FontShorthand, raw: &str) -> Vec<DesignToken> {
    let family = font.family.filter(|family| !is_generic_font_family(family));
    [
        ("size", TokenCategory::FontSize, Some(font.size_px)),
        ("weight", TokenCategory::FontWeight, font.weight),
        ("family", TokenCategory::FontFamily, family),
    ]
    .into_iter()
    .filter_map(|(part, category, value)| {
        Some(token(format!("{name}#{part}"), category, value?, raw))
    })
    .collect()
}

/// The family that a font custom property names. Font-* names that hold other values are skipped.
fn font_family_of(lower_name: &str, value: &str) -> Option<String> {
    const OTHER_PROPERTIES: [&str; 10] = [
        "size",
        "weight",
        "style",
        "variant",
        "stretch",
        "feature",
        "smoothing",
        "kerning",
        "height",
        "spacing",
    ];
    let names_family = contains_any(lower_name, &["font", "family", "typeface"])
        && !contains_any(lower_name, &OTHER_PROPERTIES);
    let is_number = value.starts_with(|c: char| c.is_ascii_digit() || matches!(c, '.' | '+' | '-'));
    if !names_family || is_number || value.contains('(') {
        return None;
    }
    first_font_family(value).filter(|family| {
        !is_generic_font_family(family) && !NOT_FAMILY_VALUES.contains(&family.as_str())
    })
}

fn contains_any(text: &str, parts: &[&str]) -> bool {
    parts.iter().any(|part| text.contains(part))
}

/// The category of a custom property that holds a length.
fn length_category(lower_name: &str) -> TokenCategory {
    let is_font_size = contains_any(
        lower_name,
        &["font-size", "text-size", "type-size", "fontsize"],
    ) || TEXT_SIZE_NAME.is_match(lower_name);
    size_category(lower_name, is_font_size)
}

/// The category of a DTCG dimension, from its path.
fn dimension_category(path: &str) -> TokenCategory {
    let lower = path.to_lowercase();
    let is_font_size = contains_any(
        &lower,
        &[
            "font-size",
            "fontsize",
            "text-size",
            "textsize",
            "type-size",
            "typesize",
            ".size.",
        ],
    ) || lower.starts_with("size.");
    size_category(&lower, is_font_size)
}

fn size_category(lower_name: &str, is_font_size: bool) -> TokenCategory {
    if contains_any(lower_name, &["radius", "rounded", "corner"]) {
        TokenCategory::Radius
    } else if is_font_size {
        TokenCategory::FontSize
    } else if contains_any(
        lower_name,
        &[
            "space", "spacing", "gap", "pad", "margin", "inset", "gutter",
        ],
    ) {
        TokenCategory::Space
    } else {
        TokenCategory::Other
    }
}

type Tree = Map<String, Value>;

/// Walks a DTCG-style token tree and adds its tokens, with aliases resolved.
fn collect_tokens(
    node: &Tree,
    path: &mut Vec<String>,
    inherited: Option<&str>,
    root: &Tree,
    out: &mut Vec<DesignToken>,
) {
    if path.len() > MAX_TOKEN_DEPTH || out.len() >= MAX_TOKENS {
        return;
    }
    let kind = node.get("$type").and_then(Value::as_str).or(inherited);
    if let Some(value) = node.get("$value") {
        out.extend(tokens_from_node(
            &path.join("."),
            node,
            value,
            kind.unwrap_or_default(),
            root,
        ));
        return;
    }
    for (key, child) in node {
        if let (false, Some(child)) = (key.starts_with('$'), child.as_object()) {
            path.push(key.clone());
            collect_tokens(child, path, kind, root, out);
            path.pop();
        }
    }
}

/// Turns one token node into tokens. A typography token yields one token per part.
fn tokens_from_node(
    name: &str,
    node: &Tree,
    value: &Value,
    kind: &str,
    root: &Tree,
) -> Vec<DesignToken> {
    let raw = match value {
        Value::String(text) => text.clone(),
        other => js::stringify(other),
    };
    let raw = js::clip(&raw, MAX_RAW);
    let Some(value) = resolve_alias(value, root, 0) else {
        return Vec::new();
    };
    let one = |category, found: Option<String>| {
        found
            .map(|found| token(name, category, found, raw))
            .into_iter()
            .collect()
    };
    let mut tokens: Vec<DesignToken> = match kind.to_lowercase().as_str() {
        "" => one(
            TokenCategory::Color,
            value.as_str().and_then(normalize_color),
        ),
        "color" => one(TokenCategory::Color, color_of(value)),
        "fontfamily" => one(TokenCategory::FontFamily, family_of(value)),
        "fontweight" => one(TokenCategory::FontWeight, weight_of(value)),
        "dimension" => one(dimension_category(name), length_of(value)),
        "typography" => typography_tokens(name, value, root, raw),
        _ => Vec::new(),
    };
    let description = node.get("$description").and_then(Value::as_str);
    for token in &mut tokens {
        token.description = description.map(str::to_string);
    }
    tokens
}

fn typography_tokens(name: &str, value: &Value, root: &Tree, raw: &str) -> Vec<DesignToken> {
    let part = |key: &str| resolve_alias(value.get(key)?, root, 0);
    [
        (
            "fontFamily",
            TokenCategory::FontFamily,
            part("fontFamily").and_then(family_of),
        ),
        (
            "fontSize",
            TokenCategory::FontSize,
            part("fontSize").and_then(length_of),
        ),
        (
            "fontWeight",
            TokenCategory::FontWeight,
            part("fontWeight").and_then(weight_of),
        ),
    ]
    .into_iter()
    .filter_map(|(key, category, value)| {
        Some(token(format!("{name}.{key}"), category, value?, raw))
    })
    .collect()
}

/// The first family of a fontFamily value (a string or an array). None when it is generic.
fn family_of(value: &Value) -> Option<String> {
    let first = value.as_array().map_or(Some(value), |list| list.first())?;
    first_font_family(first.as_str()?).filter(|family| !is_generic_font_family(family))
}

fn weight_of(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => normalize_font_weight(text),
        Value::Number(_) => normalize_font_weight(&js::stringify(value)),
        _ => None,
    }
}

/// The normalised form of a colour string or a DTCG sRGB colour object.
fn color_of(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return normalize_color(text);
    }
    if value.get("colorSpace")? != "srgb" {
        return None;
    }
    let components: Option<Vec<f64>> = value
        .get("components")?
        .as_array()?
        .iter()
        .map(Value::as_f64)
        .collect();
    let [r, g, b] = components?.try_into().ok()?;
    let alpha = value.get("alpha").and_then(Value::as_f64).unwrap_or(1.0);
    if ![r, g, b].iter().all(|c| (0.0..=1.0).contains(c)) || alpha <= 0.0 || alpha > 1.0 {
        return None;
    }
    Rgba::new(r * 255.0, g * 255.0, b * 255.0, alpha).map(Rgba::to_hex_alpha)
}

/// The pixel string of a DTCG dimension: "16px" or `{ value, unit }`.
fn length_of(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return normalize_length(text);
    }
    let unit = value
        .get("unit")?
        .as_str()
        .filter(|unit| matches!(*unit, "px" | "rem"))?;
    let size = value.get("value").filter(|size| size.is_number())?;
    normalize_length(&format!("{}{unit}", js::stringify(size)))
}

/// Follows "{a.b.c}" references through the tree. None when one leads nowhere.
fn resolve_alias<'a>(value: &'a Value, root: &'a Tree, depth: usize) -> Option<&'a Value> {
    let path = value
        .as_str()
        .and_then(|text| js::trim(text).strip_prefix('{')?.strip_suffix('}'));
    let Some(path) = path.filter(|path| !path.is_empty() && !path.contains(['{', '}'])) else {
        return Some(value);
    };
    if depth >= MAX_ALIAS_DEPTH {
        return None;
    }
    let mut keys = path.split('.');
    let mut node = root.get(keys.next()?)?;
    for key in keys {
        node = node.as_object()?.get(key)?;
    }
    resolve_alias(node.as_object()?.get("$value")?, root, depth + 1)
}

/// The ADSF rule texts: description and rationale.
fn adsf_rules(rules: Option<&Value>) -> Vec<String> {
    let rules = rules.and_then(Value::as_array).into_iter().flatten();
    rules
        .filter_map(|rule| {
            let mut text = rule.get("description")?.as_str()?.to_string();
            if let Some(rationale) = rule.get("rationale").and_then(Value::as_str) {
                text = format!("{text} {rationale}");
            }
            Some(js::clip(&text, MAX_RULE_CHARS).to_string())
        })
        .take(MAX_ADSF_RULES)
        .collect()
}

fn host_of(url: &str) -> String {
    let host = |url: Url| url[Position::BeforeHost..Position::AfterPort].to_string();
    Url::parse(url).map_or_else(|_| url.to_string(), host)
}
