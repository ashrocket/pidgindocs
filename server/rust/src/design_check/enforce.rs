//! The deterministic enforcer. A style value passes only when it equals a design system token of the
//! same category. There is no tolerance: a near miss is reported, with its nearest token when one is
//! close enough.

use super::{
    color::{base_hex, color_distance},
    types::{DesignToken, Finding, Severity, StyleUse, TokenCategory},
    values::is_generic_font_family,
};
use crate::js;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

/// The categories that the enforcer compares, in report order.
const CHECKED_CATEGORIES: [TokenCategory; 6] = [
    TokenCategory::Color,
    TokenCategory::FontFamily,
    TokenCategory::FontSize,
    TokenCategory::FontWeight,
    TokenCategory::Radius,
    TokenCategory::Space,
];
const MAX_FINDINGS: usize = 60;
/// A use at or above this share of its category is an error rather than a warning.
const ERROR_SHARE: f64 = 0.05;

/// The parts of a design system profile that the enforcer reads.
#[derive(Deserialize)]
pub struct DesignSystem {
    pub tokens: Vec<DesignToken>,
}

/// The parts of the subject's evidence that the enforcer reads.
#[derive(Deserialize)]
pub struct Subject {
    pub uses: Vec<StyleUse>,
}

#[derive(Debug, Serialize)]
pub struct EnforceResult {
    pub findings: Vec<Finding>,
    /// 0 to 100: the mean share of matched uses across the checked categories.
    pub score: f64,
    pub checked: BTreeMap<TokenCategory, Tally>,
    pub notes: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Tally {
    pub total: f64,
    pub matched: f64,
}

#[derive(Serialize)]
pub struct Nearest<'a> {
    pub token: &'a DesignToken,
    pub distance: f64,
}

/// The part of a finding that decides the verdict.
#[derive(Deserialize)]
struct FindingSeverity {
    severity: Severity,
}

#[wasm_bindgen(js_name = enforce)]
pub fn enforce_js(system: JsValue, subject: JsValue) -> Result<JsValue, JsError> {
    js::to_js(&enforce(&js::from_js(system)?, &js::from_js(subject)?))
}

#[wasm_bindgen(js_name = nearestToken)]
pub fn nearest_token_js(
    category: JsValue,
    value: &str,
    tokens: JsValue,
) -> Result<JsValue, JsError> {
    let tokens: Vec<DesignToken> = js::from_js(tokens)?;
    js::to_js(&nearest_token(js::from_js(category)?, value, &tokens))
}

/// The verdict for a score, the findings and how many categories were checked.
#[wasm_bindgen(js_name = verdictFor)]
pub fn verdict_for(
    score: f64,
    findings: JsValue,
    checked_categories: usize,
) -> Result<String, JsError> {
    let findings: Vec<FindingSeverity> = js::from_js(findings)?;
    let has_error = findings.iter().any(|f| f.severity == Severity::Error);
    let verdict = if checked_categories == 0 {
        "warn"
    } else if score < 60.0 {
        "fail"
    } else if score >= 90.0 && !has_error {
        "pass"
    } else {
        "warn"
    };
    Ok(verdict.to_string())
}

/// Checks a subject's style uses against the design system's tokens.
pub fn enforce(system: &DesignSystem, subject: &Subject) -> EnforceResult {
    let mut findings = Vec::new();
    let mut notes = Vec::new();
    let mut checked = BTreeMap::new();
    for category in CHECKED_CATEGORIES {
        let uses: Vec<&StyleUse> = subject
            .uses
            .iter()
            .filter(|u| u.category == category && is_comparable(u))
            .collect();
        if uses.is_empty() {
            continue;
        }
        let tokens: Vec<&DesignToken> = system
            .tokens
            .iter()
            .filter(|t| t.category == category)
            .collect();
        if tokens.is_empty() {
            let label = category.label();
            notes.push(format!(
                "The design system has no {label} tokens, so {label} was not checked."
            ));
            continue;
        }
        let total: f64 = uses.iter().map(|u| u.count).sum();
        if !total.is_finite() {
            continue;
        }
        let (members, others): (Vec<&StyleUse>, Vec<&StyleUse>) =
            uses.into_iter().partition(|u| is_member(u, &tokens));
        let matched = members.iter().map(|u| u.count).sum();
        checked.insert(category, Tally { total, matched });
        findings.extend(others.iter().map(|u| finding_for(u, total, &tokens)));
    }

    findings.sort_by(|a, b| {
        a.severity
            .cmp(&b.severity)
            .then_with(|| b.count.total_cmp(&a.count))
            .then_with(|| js::compare(&a.rule_id, &b.rule_id))
            .then_with(|| js::compare(&a.original, &b.original))
    });
    if findings.len() > MAX_FINDINGS {
        notes.push(format!(
            "{} more findings were left out.",
            findings.len() - MAX_FINDINGS
        ));
        findings.truncate(MAX_FINDINGS);
    }
    let score = if checked.is_empty() {
        notes.push(
            "Nothing could be compared: the design system and the subject share no kind of style value."
                .to_string(),
        );
        0.0
    } else {
        let shares: f64 = checked
            .values()
            .map(|tally| tally.matched / tally.total)
            .sum();
        (shares / checked.len() as f64 * 100.0)
            .round()
            .clamp(0.0, 100.0)
    };
    EnforceResult {
        findings,
        score,
        checked,
        notes,
    }
}

/// The token of a category nearest to a value, with its distance. Observed tokens are used only
/// when no named token exists. A tie goes to the name that sorts first.
pub fn nearest_token<'a>(
    category: TokenCategory,
    value: &str,
    tokens: impl IntoIterator<Item = &'a DesignToken>,
) -> Option<Nearest<'a>> {
    let (observed, named): (Vec<_>, Vec<_>) = tokens
        .into_iter()
        .filter(|t| t.category == category)
        .partition(|t| t.observed == Some(true));
    let candidates = if named.is_empty() { observed } else { named };
    candidates
        .into_iter()
        .filter_map(|token| {
            Some(Nearest {
                token,
                distance: distance(category, value, &token.value)?,
            })
        })
        .min_by(|a, b| {
            a.distance
                .total_cmp(&b.distance)
                .then_with(|| js::compare(&a.token.name, &b.token.name))
        })
}

/// A use with a real count. A bare "0" size is not a style decision, so it is ignored.
fn is_comparable(style: &StyleUse) -> bool {
    style.count.is_finite()
        && style.count > 0.0
        && !(is_numeric(style.category) && style.value == "0")
}

fn is_numeric(category: TokenCategory) -> bool {
    use TokenCategory::*;
    matches!(category, FontSize | FontWeight | Radius | Space)
}

/// A colour matches on its base hex, at any alpha; other values must be equal.
fn is_member(style: &StyleUse, tokens: &[&DesignToken]) -> bool {
    tokens.iter().any(|token| {
        if style.category == TokenCategory::Color {
            base_hex(&style.value) == base_hex(&token.value)
        } else {
            style.value == token.value
        }
    })
}

fn finding_for(style: &StyleUse, total: f64, tokens: &[&DesignToken]) -> Finding {
    let StyleUse {
        category,
        property,
        value,
        ..
    } = style;
    let place = style
        .samples
        .first()
        .map_or("unknown place", String::as_str);
    let mut finding = Finding {
        rule_id: format!("{}-token", category.id()),
        path: format!("{property} @ {place}"),
        severity: if style.count / total >= ERROR_SHARE {
            Severity::Error
        } else {
            Severity::Warning
        },
        message: format!("{property} uses {value}, which is not in the design system."),
        original: style.raw.clone(),
        disposition: "report",
        replacement: None,
        rationale: format!(
            "Every {} must be a design system token (ADSF token membership).",
            category.label()
        ),
        source: "enforcer",
        count: style.count,
    };
    if *category == TokenCategory::FontFamily && is_generic_font_family(value) {
        finding.severity = Severity::Warning;
        finding.message = format!(
            "{property} falls back to the generic family {value}; the design system's fonts did not load or were not set."
        );
    } else if let Some(near) = nearest_token(*category, value, tokens.iter().copied())
        && near.distance <= near_limit(*category)
    {
        let replacement = format!("{} ({})", near.token.name, near.token.raw);
        finding.disposition = "coerce";
        finding
            .message
            .push_str(&format!(" The nearest token is {replacement}."));
        finding.replacement = Some(replacement);
    }
    finding
}

/// The largest distance at which a near token is offered as a replacement.
fn near_limit(category: TokenCategory) -> f64 {
    match category {
        TokenCategory::Color => 32.0,
        TokenCategory::FontWeight => 100.0,
        _ => 2.0,
    }
}

/// The distance between two values of a category, or None when they cannot be compared.
fn distance(category: TokenCategory, a: &str, b: &str) -> Option<f64> {
    let distance = if category == TokenCategory::Color {
        color_distance(a, b)
    } else if is_numeric(category) {
        (a.parse::<f64>().ok()? - b.parse::<f64>().ok()?).abs()
    } else {
        return None;
    };
    distance.is_finite().then_some(distance)
}
