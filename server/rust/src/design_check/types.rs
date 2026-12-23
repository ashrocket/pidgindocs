//! The parts of `design-check/types.ts` that the Rust modules read and write.

use serde::{Deserialize, Serialize};

/// In report order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TokenCategory {
    Color,
    FontFamily,
    FontSize,
    FontWeight,
    Radius,
    Space,
    Shadow,
    Other,
}

impl TokenCategory {
    /// The category's name in rule ids.
    pub fn id(self) -> &'static str {
        match self {
            Self::Color => "color",
            Self::FontFamily => "font-family",
            Self::FontSize => "font-size",
            Self::FontWeight => "font-weight",
            Self::Radius => "radius",
            Self::Space => "space",
            Self::Shadow => "shadow",
            Self::Other => "other",
        }
    }

    /// The category's name in text that people read.
    pub fn label(self) -> &'static str {
        match self {
            Self::Color => "colour",
            Self::FontFamily => "font family",
            Self::FontSize => "font size",
            Self::FontWeight => "font weight",
            Self::Radius => "corner radius",
            Self::Space => "spacing",
            Self::Shadow => "shadow",
            Self::Other => "other",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DesignToken {
    pub name: String,
    pub category: TokenCategory,
    pub value: String,
    pub raw: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StyleUse {
    pub category: TokenCategory,
    pub property: String,
    pub value: String,
    pub raw: String,
    pub count: f64,
    pub samples: Vec<String>,
}

/// In report order: errors come first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

#[derive(Clone, Debug, Serialize)]
pub struct Finding {
    pub rule_id: String,
    pub path: String,
    pub severity: Severity,
    pub message: String,
    pub original: String,
    pub disposition: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replacement: Option<String>,
    pub rationale: String,
    pub source: &'static str,
    pub count: f64,
}
