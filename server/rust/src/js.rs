//! Helpers that follow JavaScript's text rules, so results match the TypeScript core.

use serde::{Serialize, de::DeserializeOwned};
use std::cmp::Ordering;
use wasm_bindgen::{JsError, JsValue};

/// JavaScript's white space: Unicode white space plus the byte order mark, without U+0085.
pub fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `text.trim()`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `text.trim().split(/\s+/).filter(Boolean)`.
pub fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_space).filter(|word| !word.is_empty())
}

/// The words of a text with one space between them.
pub fn collapse(text: &str) -> String {
    words(text).collect::<Vec<_>>().join(" ")
}

/// `text.length`: the number of UTF-16 units.
pub fn length(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// `text.slice(0, max)`, but never cutting a character in half.
pub fn clip(text: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &text[..at];
        }
    }
    text
}

/// The order of `a < b` on strings.
pub fn compare(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Reads a function argument from a plain JavaScript value.
pub fn from_js<T: DeserializeOwned>(value: JsValue) -> Result<T, JsError> {
    Ok(serde_wasm_bindgen::from_value(value)?)
}

/// Returns a result as a plain JavaScript value: structs are objects and `None` is null.
pub fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsError> {
    Ok(value.serialize(&serde_wasm_bindgen::Serializer::json_compatible())?)
}

/// An error that a storage function throws to JavaScript.
pub struct Failure(JsValue);

impl From<worker::Error> for Failure {
    /// Keeps D1's own error, because callers read its text, such as "UNIQUE constraint failed".
    fn from(error: worker::Error) -> Self {
        Self(match error {
            worker::Error::D1(error) => AsRef::<JsValue>::as_ref(&error).clone(),
            other => other.into(),
        })
    }
}

impl From<JsError> for Failure {
    fn from(error: JsError) -> Self {
        Self(error.into())
    }
}

impl From<Failure> for JsValue {
    fn from(failure: Failure) -> Self {
        failure.0
    }
}
