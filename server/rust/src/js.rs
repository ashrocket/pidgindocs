//! Helpers that follow JavaScript's text rules, so results match the TypeScript core.

use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, ser::Formatter};
use std::{cmp::Ordering, io};
use wasm_bindgen::{JsError, JsValue};
use worker::js_sys::JSON;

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

/// Reads a function argument of a known, flat shape. For JSON that a person or a web page wrote,
/// use `json_text`: this function's recursion has no limit, and running out of stack breaks the
/// module for every later request.
pub fn from_js<T: DeserializeOwned>(value: JsValue) -> Result<T, JsError> {
    Ok(serde_wasm_bindgen::from_value(value)?)
}

/// `JSON.stringify(value)`, with "null" for a value that has no JSON text. Half of a character that
/// was cut in two becomes U+FFFD, because Rust text cannot hold it. After this,
/// `serde_json::from_str` refuses the text only when it nests more than 127 levels deep.
pub fn json_text(value: &JsValue) -> String {
    let text = JSON::stringify(value)
        .ok()
        .and_then(|text| JsValue::from(text).as_string())
        .unwrap_or_else(|| "null".to_string());
    if text.contains(r"\ud") {
        replace_half_characters(&text)
    } else {
        text
    }
}

/// JSON.stringify writes an escape that starts with "\ud" only for half a character.
fn replace_half_characters(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    let mut rest = json;
    while let Some(at) = rest.find('\\') {
        let half = rest[at + 1..].starts_with("ud");
        let end = at + if half { 6 } else { 2 };
        out.push_str(&rest[..at]);
        out.push_str(if half { r"\ufffd" } else { &rest[at..end] });
        rest = &rest[end..];
    }
    out + rest
}

/// `JSON.stringify` for a JSON value that Rust holds.
pub fn stringify(value: &Value) -> String {
    let mut out = Vec::new();
    let mut serializer = serde_json::Serializer::with_formatter(&mut out, JsNumbers);
    value
        .serialize(&mut serializer)
        .expect("writing to memory does not fail");
    String::from_utf8(out).expect("JSON is UTF-8")
}

struct JsNumbers;

impl Formatter for JsNumbers {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(number(value).as_bytes())
    }
}

/// `String(value)` for a finite number.
pub fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_string();
    }
    let scientific = format!("{:e}", value.abs());
    let (digits, exponent) = scientific.split_once('e').expect("scientific notation");
    let digits = digits.replace('.', "");
    let exponent: i32 = exponent.parse().expect("a whole exponent");
    let sign = if value < 0.0 { "-" } else { "" };
    let text = match exponent {
        0..=20 => {
            let whole = exponent as usize + 1;
            if digits.len() <= whole {
                format!("{digits:0<whole$}")
            } else {
                format!("{}.{}", &digits[..whole], &digits[whole..])
            }
        }
        -6..0 => format!("0.{}{digits}", "0".repeat(-exponent as usize - 1)),
        _ => {
            let point = if digits.len() > 1 { "." } else { "" };
            format!("{}{point}{}e{exponent:+}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{text}")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_numbers_like_javascript() {
        for (value, text) in [
            (0.0, "0"),
            (-1.5, "-1.5"),
            (1200.0, "1200"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (0.000001, "0.000001"),
            (1.25e-7, "1.25e-7"),
        ] {
            assert_eq!(number(value), text);
        }
    }

    #[test]
    fn replaces_half_characters_but_not_escaped_backslashes() {
        let json = r#""a\\ud800\\\ud83d\n""#;
        assert_eq!(replace_half_characters(json), r#""a\\ud800\\\ufffd\n""#);
    }
}
