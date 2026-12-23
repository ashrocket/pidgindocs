//! Colour parsing and normalisation. Every colour becomes "#rrggbb" or "#rrggbbaa", so tokens and
//! page styles can be compared as plain strings.

use crate::js;
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// Longer inputs are never colours.
const MAX_INPUT: usize = 200;
/// `extract_colors` reads at most this many characters of a value.
const MAX_EXTRACT: usize = 4000;
const NON_COLOURS: [&str; 5] = ["currentcolor", "inherit", "initial", "unset", "none"];
const COLOUR_FUNCTIONS: [&str; 7] = ["rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "color"];

/// The CSS named colours, sorted by name.
const NAMED_COLOURS: [(&str, &str); 148] = [
    ("aliceblue", "f0f8ff"),
    ("antiquewhite", "faebd7"),
    ("aqua", "00ffff"),
    ("aquamarine", "7fffd4"),
    ("azure", "f0ffff"),
    ("beige", "f5f5dc"),
    ("bisque", "ffe4c4"),
    ("black", "000000"),
    ("blanchedalmond", "ffebcd"),
    ("blue", "0000ff"),
    ("blueviolet", "8a2be2"),
    ("brown", "a52a2a"),
    ("burlywood", "deb887"),
    ("cadetblue", "5f9ea0"),
    ("chartreuse", "7fff00"),
    ("chocolate", "d2691e"),
    ("coral", "ff7f50"),
    ("cornflowerblue", "6495ed"),
    ("cornsilk", "fff8dc"),
    ("crimson", "dc143c"),
    ("cyan", "00ffff"),
    ("darkblue", "00008b"),
    ("darkcyan", "008b8b"),
    ("darkgoldenrod", "b8860b"),
    ("darkgray", "a9a9a9"),
    ("darkgreen", "006400"),
    ("darkgrey", "a9a9a9"),
    ("darkkhaki", "bdb76b"),
    ("darkmagenta", "8b008b"),
    ("darkolivegreen", "556b2f"),
    ("darkorange", "ff8c00"),
    ("darkorchid", "9932cc"),
    ("darkred", "8b0000"),
    ("darksalmon", "e9967a"),
    ("darkseagreen", "8fbc8f"),
    ("darkslateblue", "483d8b"),
    ("darkslategray", "2f4f4f"),
    ("darkslategrey", "2f4f4f"),
    ("darkturquoise", "00ced1"),
    ("darkviolet", "9400d3"),
    ("deeppink", "ff1493"),
    ("deepskyblue", "00bfff"),
    ("dimgray", "696969"),
    ("dimgrey", "696969"),
    ("dodgerblue", "1e90ff"),
    ("firebrick", "b22222"),
    ("floralwhite", "fffaf0"),
    ("forestgreen", "228b22"),
    ("fuchsia", "ff00ff"),
    ("gainsboro", "dcdcdc"),
    ("ghostwhite", "f8f8ff"),
    ("gold", "ffd700"),
    ("goldenrod", "daa520"),
    ("gray", "808080"),
    ("green", "008000"),
    ("greenyellow", "adff2f"),
    ("grey", "808080"),
    ("honeydew", "f0fff0"),
    ("hotpink", "ff69b4"),
    ("indianred", "cd5c5c"),
    ("indigo", "4b0082"),
    ("ivory", "fffff0"),
    ("khaki", "f0e68c"),
    ("lavender", "e6e6fa"),
    ("lavenderblush", "fff0f5"),
    ("lawngreen", "7cfc00"),
    ("lemonchiffon", "fffacd"),
    ("lightblue", "add8e6"),
    ("lightcoral", "f08080"),
    ("lightcyan", "e0ffff"),
    ("lightgoldenrodyellow", "fafad2"),
    ("lightgray", "d3d3d3"),
    ("lightgreen", "90ee90"),
    ("lightgrey", "d3d3d3"),
    ("lightpink", "ffb6c1"),
    ("lightsalmon", "ffa07a"),
    ("lightseagreen", "20b2aa"),
    ("lightskyblue", "87cefa"),
    ("lightslategray", "778899"),
    ("lightslategrey", "778899"),
    ("lightsteelblue", "b0c4de"),
    ("lightyellow", "ffffe0"),
    ("lime", "00ff00"),
    ("limegreen", "32cd32"),
    ("linen", "faf0e6"),
    ("magenta", "ff00ff"),
    ("maroon", "800000"),
    ("mediumaquamarine", "66cdaa"),
    ("mediumblue", "0000cd"),
    ("mediumorchid", "ba55d3"),
    ("mediumpurple", "9370db"),
    ("mediumseagreen", "3cb371"),
    ("mediumslateblue", "7b68ee"),
    ("mediumspringgreen", "00fa9a"),
    ("mediumturquoise", "48d1cc"),
    ("mediumvioletred", "c71585"),
    ("midnightblue", "191970"),
    ("mintcream", "f5fffa"),
    ("mistyrose", "ffe4e1"),
    ("moccasin", "ffe4b5"),
    ("navajowhite", "ffdead"),
    ("navy", "000080"),
    ("oldlace", "fdf5e6"),
    ("olive", "808000"),
    ("olivedrab", "6b8e23"),
    ("orange", "ffa500"),
    ("orangered", "ff4500"),
    ("orchid", "da70d6"),
    ("palegoldenrod", "eee8aa"),
    ("palegreen", "98fb98"),
    ("paleturquoise", "afeeee"),
    ("palevioletred", "db7093"),
    ("papayawhip", "ffefd5"),
    ("peachpuff", "ffdab9"),
    ("peru", "cd853f"),
    ("pink", "ffc0cb"),
    ("plum", "dda0dd"),
    ("powderblue", "b0e0e6"),
    ("purple", "800080"),
    ("rebeccapurple", "663399"),
    ("red", "ff0000"),
    ("rosybrown", "bc8f8f"),
    ("royalblue", "4169e1"),
    ("saddlebrown", "8b4513"),
    ("salmon", "fa8072"),
    ("sandybrown", "f4a460"),
    ("seagreen", "2e8b57"),
    ("seashell", "fff5ee"),
    ("sienna", "a0522d"),
    ("silver", "c0c0c0"),
    ("skyblue", "87ceeb"),
    ("slateblue", "6a5acd"),
    ("slategray", "708090"),
    ("slategrey", "708090"),
    ("snow", "fffafa"),
    ("springgreen", "00ff7f"),
    ("steelblue", "4682b4"),
    ("tan", "d2b48c"),
    ("teal", "008080"),
    ("thistle", "d8bfd8"),
    ("tomato", "ff6347"),
    ("turquoise", "40e0d0"),
    ("violet", "ee82ee"),
    ("wheat", "f5deb3"),
    ("white", "ffffff"),
    ("whitesmoke", "f5f5f5"),
    ("yellow", "ffff00"),
    ("yellowgreen", "9acd32"),
];

/// An sRGB colour: r, g and b are 0 to 255, and a is 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: f64,
}

impl Rgba {
    /// Rounds and clamps the channels. None when a number is not finite.
    pub fn new(r: f64, g: f64, b: f64, a: f64) -> Option<Self> {
        if ![r, g, b, a].iter().all(|v| v.is_finite()) {
            return None;
        }
        let channel = |v: f64| v.round().clamp(0.0, 255.0) as u8;
        Some(Self {
            r: channel(r),
            g: channel(g),
            b: channel(b),
            a: a.clamp(0.0, 1.0),
        })
    }

    /// "#rrggbb" when the colour is opaque, otherwise "#rrggbbaa".
    pub fn to_hex_alpha(self) -> String {
        let Self { r, g, b, a } = self;
        if a >= 0.999 {
            format!("#{r:02x}{g:02x}{b:02x}")
        } else {
            format!("#{r:02x}{g:02x}{b:02x}{:02x}", (a * 255.0).round() as u8)
        }
    }
}

#[wasm_bindgen(js_name = parseColor)]
pub fn parse_color_js(raw: &str) -> Result<JsValue, JsError> {
    js::to_js(&parse_color(raw))
}

/// Parses one CSS colour value. None for keywords that inherit or are unset, for var(),
/// gradients, url() and anything it does not recognise.
pub fn parse_color(raw: &str) -> Option<Rgba> {
    let value = js::trim(raw).to_lowercase();
    if value.is_empty()
        || js::length(&value) > MAX_INPUT
        || NON_COLOURS.contains(&value.as_str())
        || ["var(", "gradient(", "url("]
            .iter()
            .any(|call| value.contains(call))
    {
        return None;
    }
    if value == "transparent" {
        return Some(Rgba {
            r: 0,
            g: 0,
            b: 0,
            a: 0.0,
        });
    }
    if let Some(digits) = value.strip_prefix('#') {
        return parse_hex(digits);
    }
    if let Some((name, body)) = value
        .strip_suffix(')')
        .and_then(|call| call.split_once('('))
    {
        return parse_function(name, body);
    }
    named_colour(&value).and_then(parse_hex)
}

/// The normalised form of a colour, or None when it is not a colour or is fully transparent.
#[wasm_bindgen(js_name = normalizeColor)]
pub fn normalize_color(raw: &str) -> Option<String> {
    parse_color(raw)
        .filter(|c| c.a > 0.0)
        .map(Rgba::to_hex_alpha)
}

/// The "#rrggbb" part of a normalised colour.
pub fn base_hex(normalized: &str) -> &str {
    normalized.get(..7).unwrap_or(normalized)
}

/// Euclidean distance in sRGB between the base colours of two hex values (0 to 441.67).
/// NaN when a value is not a normalised colour.
#[wasm_bindgen(js_name = colorDistance)]
pub fn color_distance(a: &str, b: &str) -> f64 {
    let base = |hex: &str| base_hex(hex).strip_prefix('#').and_then(parse_hex);
    let (Some(a), Some(b)) = (base(a), base(b)) else {
        return f64::NAN;
    };
    let square = |x: u8, y: u8| (f64::from(x) - f64::from(y)).powi(2);
    (square(a.r, b.r) + square(a.g, b.g) + square(a.b, b.b)).sqrt()
}

/// Every colour in a CSS value, in order, normalised. Fully transparent colours are dropped.
/// Anything inside url() is skipped, and named colours count only outside parentheses, so
/// url(red.png) yields nothing.
#[wasm_bindgen(js_name = extractColors)]
pub fn extract_colors(value: &str) -> Vec<String> {
    let text = js::clip(value, MAX_EXTRACT);
    let calls = scan_calls(text);
    let in_url = |at: usize| {
        calls
            .iter()
            .any(|c| c.name == "url" && at >= c.open && c.close.is_none_or(|end| at <= end))
    };

    let mut found: Vec<(usize, &str)> = Vec::new();
    for call in &calls {
        if let Some(close) = call.close
            && COLOUR_FUNCTIONS.contains(&call.name.as_str())
            && !in_url(call.start)
        {
            found.push((call.start, &text[call.start..=close]));
        }
    }
    found.extend(hex_literals(text).filter(|(at, _)| !in_url(*at)));
    found.extend(
        top_level_words(text).filter(|(_, word)| named_colour(&word.to_lowercase()).is_some()),
    );
    found.sort_by_key(|(at, _)| *at);
    found
        .iter()
        .filter_map(|(_, colour)| normalize_color(colour))
        .collect()
}

/// The hex digits of a lower-case CSS colour name.
fn named_colour(name: &str) -> Option<&'static str> {
    let index = NAMED_COLOURS
        .binary_search_by_key(&name, |(known, _)| known)
        .ok()?;
    Some(NAMED_COLOURS[index].1)
}

/// A colour from 3, 4, 6 or 8 hex digits.
fn parse_hex(digits: &str) -> Option<Rgba> {
    let nibbles = digits
        .chars()
        .map(|c| c.to_digit(16).map(|d| d as u8))
        .collect::<Option<Vec<u8>>>()?;
    let bytes: Vec<u8> = match nibbles.len() {
        3 | 4 => nibbles.iter().map(|n| n * 17).collect(),
        6 | 8 => nibbles
            .chunks(2)
            .map(|pair| pair[0] * 16 + pair[1])
            .collect(),
        _ => return None,
    };
    let a = bytes.get(3).map_or(1.0, |a| f64::from(*a) / 255.0);
    Some(Rgba {
        r: bytes[0],
        g: bytes[1],
        b: bytes[2],
        a,
    })
}

fn parse_function(name: &str, body: &str) -> Option<Rgba> {
    if name == "color" {
        let body = js::trim(body).strip_prefix("srgb")?;
        if !body.starts_with(js::is_space) {
            return None;
        }
        let ([r, g, b], a) = split_arguments(body)?;
        let channel = |token| Some(number_or_percent(token, 1.0)? * 255.0);
        return Rgba::new(channel(r)?, channel(g)?, channel(b)?, a);
    }
    let ([x, y, z], a) = split_arguments(body)?;
    match name {
        "rgb" | "rgba" => {
            let channel = |token| number_or_percent(token, 255.0);
            Rgba::new(channel(x)?, channel(y)?, channel(z)?, a)
        }
        "hsl" | "hsla" => {
            let part = |token| Some(number_or_percent(token, 1.0)?.clamp(0.0, 1.0));
            hsl_to_rgba(hue(x)?, part(y)?, part(z)?, a)
        }
        "oklch" => {
            let (l, c) = (number_or_percent(x, 1.0)?, number_or_percent(y, 0.4)?);
            let h = hue(z)? * std::f64::consts::PI / 180.0;
            oklab_to_rgba(l, c * h.cos(), c * h.sin(), a)
        }
        "oklab" => oklab_to_rgba(
            number_or_percent(x, 1.0)?,
            number_or_percent(y, 0.4)?,
            number_or_percent(z, 0.4)?,
            a,
        ),
        _ => None,
    }
}

/// OKLab to sRGB with the standard matrices and the sRGB transfer function.
#[allow(clippy::excessive_precision)]
fn oklab_to_rgba(l: f64, a: f64, b: f64, alpha: f64) -> Option<Rgba> {
    let long = (l + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let medium = (l - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let short = (l - 0.0894841775 * a - 1.291485548 * b).powi(3);
    let linear = [
        4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
        -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
        -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
    ];
    // Huge inputs overflow to infinity; clamping would turn them into white, so refuse them.
    if !linear.iter().all(|v| v.is_finite()) {
        return None;
    }
    let [r, g, b] = linear.map(|v| encode_srgb(v) * 255.0);
    Rgba::new(r, g, b, alpha)
}

fn encode_srgb(linear: f64) -> f64 {
    let x = linear.clamp(0.0, 1.0);
    if x <= 0.0031308 {
        12.92 * x
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    }
}

fn hsl_to_rgba(h: f64, s: f64, l: f64, alpha: f64) -> Option<Rgba> {
    let hue = ((h % 360.0) + 360.0) % 360.0;
    let chroma = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = chroma * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
    let (r, g, b) = match (hue / 60.0) as u8 {
        0 => (chroma, x, 0.0),
        1 => (x, chroma, 0.0),
        2 => (0.0, chroma, x),
        3 => (0.0, x, chroma),
        4 => (x, 0.0, chroma),
        _ => (chroma, 0.0, x),
    };
    let m = l - chroma / 2.0;
    Rgba::new((r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0, alpha)
}

/// The three arguments and the alpha of a colour function. Accepts "a b c / alpha",
/// "a, b, c, alpha" and either form without the alpha.
fn split_arguments(body: &str) -> Option<([&str; 3], f64)> {
    let slash: Vec<&str> = body.split('/').collect();
    let commas: Vec<&str> = body.split(',').map(js::trim).collect();
    let (parts, alpha) = if let [colour, alpha] = slash[..] {
        (js::words(colour).collect(), Some(js::trim(alpha)))
    } else if let [a, b, c, alpha] = commas[..] {
        (vec![a, b, c], Some(alpha))
    } else if commas.len() == 3 {
        (commas, None)
    } else {
        (js::words(body).collect(), None)
    };
    let alpha = alpha.map_or(Some(1.0), |token| number_or_percent(token, 1.0))?;
    Some((parts.try_into().ok()?, alpha))
}

/// A number, or a percentage scaled so that 100% is `full`.
fn number_or_percent(token: &str, full: f64) -> Option<f64> {
    match token.strip_suffix('%') {
        Some(percent) => number(percent).map(|n| n / 100.0 * full),
        None => number(token),
    }
}

/// A hue in degrees, with an optional "deg" suffix.
fn hue(token: &str) -> Option<f64> {
    number(token.strip_suffix("deg").unwrap_or(token))
}

/// A finite CSS number. Rust also reads words such as "inf" and "nan", which CSS does not have.
fn number(token: &str) -> Option<f64> {
    if !token
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.' | b'e'))
    {
        return None;
    }
    token.parse().ok().filter(|n: &f64| n.is_finite())
}

/// One parenthesised call. Positions are byte offsets.
struct Call {
    name: String,
    /// The first character of the name.
    start: usize,
    open: usize,
    /// None when the call is never closed.
    close: Option<usize>,
}

/// Every parenthesised call, found in one pass with a stack of open parentheses.
fn scan_calls(text: &str) -> Vec<Call> {
    let mut calls: Vec<Call> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut word_start = None;
    for (at, c) in text.char_indices() {
        if c == '(' {
            let start = word_start.unwrap_or(at);
            stack.push(calls.len());
            calls.push(Call {
                name: text[start..at].to_lowercase(),
                start,
                open: at,
                close: None,
            });
        } else if c == ')'
            && let Some(index) = stack.pop()
        {
            calls[index].close = Some(at);
        }
        word_start = (c.is_ascii_alphanumeric() || c == '-').then(|| word_start.unwrap_or(at));
    }
    calls
}

/// Every "#" that is followed by exactly 3, 4, 6 or 8 hex digits.
pub fn hex_literals(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.match_indices('#').filter_map(|(at, _)| {
        let digits = text[at + 1..]
            .bytes()
            .take_while(u8::is_ascii_hexdigit)
            .count();
        matches!(digits, 3 | 4 | 6 | 8).then(|| (at, &text[at..=at + digits]))
    })
}

/// The words outside every parenthesis, split on white space and commas.
fn top_level_words(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut words = Vec::new();
    let mut depth = 0usize;
    let mut start = None;
    for (at, c) in text.char_indices().chain([(text.len(), ' ')]) {
        match c {
            '(' => {
                depth += 1;
                start = None;
            }
            ')' => {
                depth = depth.saturating_sub(1);
                start = None;
            }
            _ if depth > 0 => {}
            ',' => words.extend(start.take().map(|from| (from, &text[from..at]))),
            _ if js::is_space(c) => words.extend(start.take().map(|from| (from, &text[from..at]))),
            _ => start = start.or(Some(at)),
        }
    }
    words.into_iter()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_colours_are_sorted() {
        assert!(NAMED_COLOURS.is_sorted());
    }

    #[test]
    fn normalises_each_notation() {
        for (input, expected) in [
            ("#abc", "#aabbcc"),
            ("rgb(26 20 48 / 50%)", "#1a143080"),
            ("hsl(0, 100%, 50%)", "#ff0000"),
            ("color(srgb 0 0 1 / 0.5)", "#0000ff80"),
            ("oklab(1 0 0)", "#ffffff"),
            (" Navy ", "#000080"),
        ] {
            assert_eq!(normalize_color(input).as_deref(), Some(expected), "{input}");
        }
        for input in [
            "inf",
            "rgb(inf 0 0)",
            "rgb(1,2)",
            "#12",
            "var(--x)",
            "transparent",
        ] {
            assert_eq!(normalize_color(input), None, "{input}");
        }
    }

    #[test]
    fn extracts_colours_in_order_and_skips_urls() {
        let value = "linear-gradient(#fff, rgb(0 0 0)), url(#abc) red";
        assert_eq!(extract_colors(value), ["#ffffff", "#000000", "#ff0000"]);
    }
}
