//! Style uses from CSS source. Each use counts one declaration, and `merge_uses` adds the counts.

use super::{
    css_parse::{CssDeclaration, Vars, resolve_vars},
    types::{StyleUse, TokenCategory},
    values::{category_for_property, normalize_for_category, parse_font_shorthand},
};
use crate::js;
use std::{cmp::Ordering, collections::HashMap};
use wasm_bindgen::prelude::*;

const MAX_USES: usize = 600;
const MAX_SAMPLES: usize = 3;
const MAX_RAW: usize = 80;
/// CSS-wide keywords are never style values.
const CSS_WIDE: [&str; 5] = ["inherit", "initial", "unset", "revert", "revert-layer"];

/// `places` holds the sample text of each declaration, or undefined to use its selector.
#[wasm_bindgen(js_name = usesFromCss)]
pub fn uses_from_css_js(
    declarations: JsValue,
    vars: JsValue,
    places: Option<Vec<String>>,
) -> Result<JsValue, JsError> {
    let declarations: Vec<CssDeclaration> = js::from_js(declarations)?;
    js::to_js(&uses_from_css(
        &declarations,
        &js::from_js(vars)?,
        places.as_deref(),
    ))
}

#[wasm_bindgen(js_name = mergeUses)]
pub fn merge_uses_js(uses: JsValue) -> Result<JsValue, JsError> {
    js::to_js(&merge_uses(js::from_js(uses)?))
}

/// The style values that CSS source declares, one use per normalised value.
pub fn uses_from_css(
    declarations: &[CssDeclaration],
    vars: &Vars,
    places: Option<&[String]>,
) -> Vec<StyleUse> {
    let mut all = Vec::new();
    for (i, declaration) in declarations.iter().enumerate() {
        let property = &declaration.property;
        let category = category_for_property(property);
        if category.is_none() && property != "font" {
            continue;
        }
        let value = resolve_vars(&declaration.value, vars);
        if value.contains("var(") || CSS_WIDE.contains(&js::trim(&value).to_lowercase().as_str()) {
            continue;
        }
        let place = match places {
            Some(places) => places[i].clone(),
            None => default_place(declaration),
        };
        let raw = js::clip(&value, MAX_RAW);
        let mut add = |category: TokenCategory, property: &str, value: String, raw: &str| {
            all.push(StyleUse {
                category,
                property: property.to_string(),
                raw: raw.to_string(),
                value,
                count: 1.0,
                samples: vec![place.clone()],
            });
        };
        if let Some(category) = category {
            for found in normalize_for_category(category.id(), &value) {
                let raw = if category == TokenCategory::Color {
                    found.clone()
                } else {
                    raw.to_string()
                };
                add(category, property, found, &raw);
            }
        } else if let Some(font) = parse_font_shorthand(&value) {
            let parts = [
                (TokenCategory::FontSize, Some(font.size_px)),
                (TokenCategory::FontWeight, font.weight),
                (TokenCategory::FontFamily, font.family),
            ];
            for (category, part) in parts {
                if let Some(part) = part {
                    add(category, category.id(), part, raw);
                }
            }
        }
    }
    merge_uses(all)
}

/// Joins uses with the same category, property and value. Keeps the 600 most used.
pub fn merge_uses(uses: Vec<StyleUse>) -> Vec<StyleUse> {
    let mut merged: Vec<StyleUse> = Vec::new();
    let mut index: HashMap<(TokenCategory, String, String), usize> = HashMap::new();
    for mut found in uses {
        let key = (found.category, found.property.clone(), found.value.clone());
        let at = *index.entry(key).or_insert(merged.len());
        let Some(existing) = merged.get_mut(at) else {
            found.samples.truncate(MAX_SAMPLES);
            merged.push(found);
            continue;
        };
        existing.count += found.count;
        for sample in found.samples {
            if existing.samples.len() < MAX_SAMPLES && !existing.samples.contains(&sample) {
                existing.samples.push(sample);
            }
        }
    }
    if merged.len() > MAX_USES {
        merged.sort_by(|a, b| by_count(a, b).then_with(|| compare_uses(a, b)));
        merged.truncate(MAX_USES);
    }
    merged.sort_by(compare_uses);
    merged
}

/// The sample text of a declaration: its selector, or its line outside any rule.
fn default_place(declaration: &CssDeclaration) -> String {
    if declaration.selector.is_empty() {
        format!("line {}", declaration.line)
    } else {
        js::clip(&declaration.selector, MAX_RAW).to_string()
    }
}

/// The largest count first.
fn by_count(a: &StyleUse, b: &StyleUse) -> Ordering {
    b.count.total_cmp(&a.count)
}

fn compare_uses(a: &StyleUse, b: &StyleUse) -> Ordering {
    a.category
        .cmp(&b.category)
        .then_with(|| by_count(a, b))
        .then_with(|| js::compare(&a.property, &b.property))
        .then_with(|| js::compare(&a.value, &b.value))
}
