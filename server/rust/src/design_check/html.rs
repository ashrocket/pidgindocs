//! Reads the styles, links and visible text of an HTML document without building a tree.
//! Positions are byte offsets. Every delimiter is ASCII, so scanning bytes never splits a character.

use super::css_parse::import_targets;
use crate::js;
use serde::Serialize;
use url::Url;
use wasm_bindgen::prelude::*;

const MAX_STYLE_ATTRIBUTES: usize = 2_000;
const MAX_STYLESHEETS: usize = 12;
const MAX_TITLE: usize = 200;
const MAX_TEXT: usize = 8_000;
const MAX_TAG_NAME: usize = 40;
const MAX_TAGS: usize = 150_000;
const MAX_TAG_CHARS: usize = 8_000;
const MAX_ATTRIBUTES: usize = 60;
const MAX_LINKS: usize = 2_000;
const MAX_LINK_SCAN: usize = 300_000;
const MAX_LINK_TEXT: usize = 80;
/// Elements whose content is raw text: the scanner does not read tags inside them.
const RAW_TEXT_ELEMENTS: [&str; 3] = ["script", "style", "title"];
/// Elements whose content is left out of the visible text.
const SKIPPED_ELEMENTS: [&str; 7] = [
    "script", "style", "svg", "noscript", "template", "head", "title",
];

/// Page content taken from an HTML document, ready for the style checks.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlStyles {
    title: String,
    text: String,
    inline_css: Vec<String>,
    style_attributes: Vec<String>,
    /// True when the document had more style attributes than the limit.
    style_attributes_cut: bool,
    /// True when a limit ended the scan before the end of the HTML.
    scan_cut: bool,
    stylesheet_urls: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Link {
    href: String,
    text: String,
}

/// One tag. Comments are named "#comment", and "<!" and "<?" constructs "#declaration".
#[derive(Serialize)]
pub struct HtmlTag<'a> {
    /// Lower case.
    name: String,
    /// Raw attribute text between the tag name and the closing ">".
    attrs: &'a str,
    #[serde(skip)]
    start: usize,
    /// The offset after the tag.
    #[serde(skip)]
    end: usize,
    closing: bool,
}

#[wasm_bindgen(js_name = stylesFromHtml)]
pub fn styles_from_html_js(html: &str, base_url: &str) -> Result<JsValue, JsError> {
    js::to_js(&styles_from_html(html, base_url))
}

#[wasm_bindgen(js_name = linksInHtml)]
pub fn links_in_html_js(html: &str) -> Result<JsValue, JsError> {
    js::to_js(&links_in_html(html))
}

#[wasm_bindgen(js_name = htmlTags)]
pub fn html_tags_js(html: &str) -> Result<JsValue, JsError> {
    js::to_js(&Tags::new(html).collect::<Vec<_>>())
}

#[wasm_bindgen(js_name = attributes)]
pub fn attributes_js(attrs: &str) -> Result<JsValue, JsError> {
    js::to_js(&attributes(attrs))
}

/// The https URLs of @import statements in stylesheet text, resolved against `base_url`.
/// Returns at most `limit` distinct URLs.
#[wasm_bindgen(js_name = importUrls)]
pub fn import_urls(css: &str, base_url: &str, limit: usize) -> Vec<String> {
    let targets = import_targets(css);
    https_urls(
        targets.iter().filter(|t| !t.is_empty()),
        Url::parse(base_url).ok().as_ref(),
        limit,
    )
}

/// Reads the title, styles, visible text and linked stylesheets.
pub fn styles_from_html(html: &str, base_url: &str) -> HtmlStyles {
    let lower = html.to_ascii_lowercase();
    let mut title = None;
    let mut base_href = None;
    let mut inline_css = Vec::new();
    let mut style_attributes = Vec::new();
    let mut style_attributes_cut = false;
    let mut links = Vec::new();
    // Inside <template> the markup is inert: nothing in it applies to the page.
    let mut template_depth = 0usize;

    let mut tags = Tags::new(html);
    for tag in &mut tags {
        if tag.name == "template" {
            template_depth = if tag.closing {
                template_depth.saturating_sub(1)
            } else {
                template_depth + 1
            };
            continue;
        }
        if tag.closing || tag.name == "#comment" || template_depth > 0 {
            continue;
        }
        let attrs = attributes(tag.attrs);
        let attr = |name: &str| {
            attrs
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, value)| value.as_str())
        };
        let print_only = attr("media").is_some_and(|media| js::trim(media) == "print");
        match tag.name.as_str() {
            "base" if base_href.is_none() => base_href = attr("href").map(str::to_string),
            "title" if title.is_none() => {
                title = Some(plain_text(element_content(html, &lower, &tag)))
            }
            "style" if !print_only => {
                inline_css.push(element_content(html, &lower, &tag).to_string())
            }
            "link" if !print_only && is_stylesheet_rel(attr("rel").unwrap_or_default()) => {
                links.extend(attr("href").map(str::to_string));
            }
            _ => {}
        }
        let style = js::trim(attr("style").unwrap_or_default());
        if !style.is_empty() {
            if style_attributes.len() < MAX_STYLE_ATTRIBUTES {
                style_attributes.push(style.to_string());
            } else {
                style_attributes_cut = true;
            }
        }
    }

    let page = Url::parse(base_url).ok();
    let base = page
        .as_ref()
        .and_then(|page| page.join(base_href.as_deref()?).ok())
        .or(page);
    let (text, text_cut) = visible_text(html, &lower);
    HtmlStyles {
        title: js::clip(&title.unwrap_or_default(), MAX_TITLE).to_string(),
        text,
        inline_css,
        style_attributes,
        style_attributes_cut,
        scan_cut: tags.cut || text_cut,
        stylesheet_urls: https_urls(links.iter(), base.as_ref(), MAX_STYLESHEETS),
    }
}

/// Link addresses and their text, from the start of a document.
pub fn links_in_html(html: &str) -> Vec<Link> {
    let html = js::clip(html, MAX_LINK_SCAN);
    Tags::new(html)
        .filter(|tag| !tag.closing && tag.name == "a")
        .filter_map(|tag| {
            let (_, href) = attributes(tag.attrs)
                .into_iter()
                .find(|(name, _)| name == "href")?;
            let after = &html[tag.end..];
            let text = js::clip(after.split('<').next()?, MAX_LINK_TEXT);
            Some(Link {
                href: htmlize::unescape(&href).into_owned(),
                text: plain_text(text),
            })
        })
        .take(MAX_LINKS)
        .collect()
}

/// The attributes of a tag's raw attribute text. Names are lower case, and the first of a repeated
/// name wins.
pub fn attributes(attrs: &str) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    let mut rest = attrs;
    for _ in 0..MAX_ATTRIBUTES {
        rest = rest.trim_start_matches(|c| is_space(c) || c == '/');
        if rest.is_empty() {
            break;
        }
        let end = rest
            .find(|c| is_space(c) || c == '=' || c == '/')
            .unwrap_or(rest.len());
        let name = rest[..end].to_lowercase();
        rest = rest[end..].trim_start_matches(is_space);
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start_matches(is_space);
            let quote = after.chars().next().filter(|c| matches!(c, '"' | '\''));
            (value, rest) = match quote {
                Some(quote) => after[1..].split_once(quote).unwrap_or((&after[1..], "")),
                None => after.split_at(after.find(is_space).unwrap_or(after.len())),
            };
        }
        if !name.is_empty() && !found.iter().any(|(known, _)| *known == name) {
            found.push((name, htmlize::unescape_attribute(value).into_owned()));
        }
    }
    found
}

/// Walks the HTML once and yields each tag, comment and declaration in order. The content of raw
/// text elements is skipped. The work is bounded, so hostile input cannot make it quadratic.
struct Tags<'a> {
    html: &'a str,
    pos: usize,
    yielded: usize,
    /// Characters that may still be walked while looking for tag ends.
    steps: usize,
    /// The next ">" at or after the last search start. None before the first search.
    next_gt: Option<usize>,
    /// The longest tag in bytes. Its length in characters is checked while walking it.
    max_tag_bytes: usize,
    /// True when a limit ended the scan while markup remained.
    cut: bool,
}

impl<'a> Tags<'a> {
    fn new(html: &'a str) -> Self {
        Self {
            html,
            pos: 0,
            yielded: 0,
            steps: html.len() * 4 + 100_000,
            next_gt: None,
            max_tag_bytes: if html.is_ascii() {
                MAX_TAG_CHARS
            } else {
                MAX_TAG_CHARS * 3
            },
            cut: false,
        }
    }

    /// The offset after the first match at or after `from`, or the end of the document.
    fn after(&self, needle: &str, from: usize) -> usize {
        let rest = self.html.get(from..).unwrap_or_default();
        rest.find(needle)
            .map_or(self.html.len(), |at| from + at + needle.len())
    }

    fn element(&mut self, start: usize) -> Option<HtmlTag<'a>> {
        let html = self.html;
        let closing = html[start + 1..].starts_with('/');
        let name_start = start + 1 + usize::from(closing);
        let rest = &html.as_bytes()[name_start..];
        if !rest.first()?.is_ascii_alphabetic() {
            return None;
        }
        let is_name = |byte: &&u8| byte.is_ascii_alphanumeric() || **byte == b'-';
        let name_end = name_start + rest.iter().take(MAX_TAG_NAME).take_while(is_name).count();
        let end = self.tag_end(name_end, start)?;
        Some(HtmlTag {
            name: html[name_start..name_end].to_ascii_lowercase(),
            attrs: &html[name_end..end - 1],
            start,
            end,
            closing,
        })
    }

    /// The offset after the ">" that closes a tag. A ">" inside a quoted value does not count.
    fn tag_end(&mut self, from: usize, start: usize) -> Option<usize> {
        if self.next_gt.is_none_or(|at| at < from) {
            self.next_gt = Some(
                self.html[from..]
                    .find('>')
                    .map_or(usize::MAX, |at| from + at),
            );
        }
        // No ">" in reach: the tag cannot close, so do not walk it.
        if self.next_gt? >= start.saturating_add(self.max_tag_bytes) {
            return None;
        }
        let mut left = MAX_TAG_CHARS - (from - start);
        let mut quote = None;
        for (at, c) in self.html[from..].char_indices() {
            self.steps = self.steps.saturating_sub(1);
            if self.steps == 0 {
                self.cut = true;
                return None;
            }
            left = left.checked_sub(c.len_utf16())?;
            match quote {
                Some(open) if c == open => quote = None,
                Some(_) => {}
                None if matches!(c, '"' | '\'') => quote = Some(c),
                None if c == '>' => return Some(from + at + 1),
                None => {}
            }
        }
        None
    }
}

impl<'a> Iterator for Tags<'a> {
    type Item = HtmlTag<'a>;

    fn next(&mut self) -> Option<HtmlTag<'a>> {
        while !self.cut {
            let start = self.pos + self.html.get(self.pos..)?.find('<')?;
            if self.yielded >= MAX_TAGS {
                self.cut = true;
                break;
            }
            self.pos = start + 1;
            let markup = &self.html[start..];
            let special = |name: &str, end| {
                Some(HtmlTag {
                    name: name.to_string(),
                    attrs: "",
                    start,
                    end,
                    closing: false,
                })
            };
            let tag = if markup.starts_with("<!--") {
                special("#comment", self.after("-->", start + 4))
            } else if markup.starts_with("<!") || markup.starts_with("<?") {
                special("#declaration", self.after(">", start + 2))
            } else {
                self.element(start)
            };
            let Some(tag) = tag else { continue };
            self.yielded += 1;
            self.pos = tag.end;
            if !tag.closing && RAW_TEXT_ELEMENTS.contains(&tag.name.as_str()) {
                self.pos = closing_tag(self.html, &tag).unwrap_or(self.html.len());
            }
            return Some(tag);
        }
        None
    }
}

/// The offset of the "</name" that follows a tag, in any case.
fn closing_tag(html: &str, tag: &HtmlTag) -> Option<usize> {
    let name = tag.name.as_bytes();
    html[tag.end..]
        .match_indices("</")
        .map(|(at, _)| tag.end + at)
        .find(|at| {
            let found = html.as_bytes().get(at + 2..at + 2 + name.len());
            found.is_some_and(|found| found.eq_ignore_ascii_case(name))
        })
}

/// The content of a raw text element, up to its closing tag or the end.
fn element_content<'a>(html: &'a str, lower: &str, tag: &HtmlTag) -> &'a str {
    let content = &lower[tag.end..];
    let length = content
        .find(&format!("</{}", tag.name))
        .unwrap_or(content.len());
    &html[tag.end..tag.end + length]
}

/// The text of a document without scripts, styles, head, comments and tags, and whether a limit cut
/// the scan. After a cut, the markup that follows is not read, so none of it is added as text.
fn visible_text(html: &str, lower: &str) -> (String, bool) {
    let mut out = String::new();
    let mut at = 0;
    let mut tags = Tags::new(html);
    for tag in &mut tags {
        if tag.start < at {
            continue;
        }
        out.push_str(&html[at..tag.start]);
        out.push(' ');
        at = tag.end;
        if !tag.closing && SKIPPED_ELEMENTS.contains(&tag.name.as_str()) {
            let close = lower[tag.end..].find(&format!("</{}", tag.name));
            let end = close
                .and_then(|close| Some(tag.end + close + html[tag.end + close..].find('>')? + 1));
            at = end.unwrap_or(html.len());
        }
    }
    if !tags.cut {
        out.push_str(&html[at..]);
    }
    (js::clip(&plain_text(&out), MAX_TEXT).to_string(), tags.cut)
}

/// Text with its entities decoded and its white space collapsed.
fn plain_text(text: &str) -> String {
    js::collapse(&htmlize::unescape(text))
}

/// True when the rel tokens include "stylesheet" and not "alternate".
fn is_stylesheet_rel(rel: &str) -> bool {
    let rel = rel.to_lowercase();
    let has = |token| js::words(&rel).any(|word| word == token);
    has("stylesheet") && !has("alternate")
}

/// The distinct https URLs among some references.
fn https_urls<'a>(
    references: impl Iterator<Item = &'a String>,
    base: Option<&Url>,
    limit: usize,
) -> Vec<String> {
    let Some(base) = base else { return Vec::new() };
    let mut urls = Vec::new();
    for reference in references {
        if urls.len() >= limit {
            break;
        }
        if let Ok(url) = base.join(reference)
            && url.scheme() == "https"
            && !urls.iter().any(|known| known == url.as_str())
        {
            urls.push(url.to_string());
        }
    }
    urls
}

/// White space inside a tag.
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_page() {
        let html = "<base href='/s/'><TITLE>A &amp; B</title><link rel=stylesheet href=a.css>\
            <style>p{}</STYLE><template><style>no</style></template><p style='x:1' title='>'>Hé &lt;";
        let styles = styles_from_html(html, "https://e.test/page");
        assert_eq!(styles.title, "A & B");
        assert_eq!(styles.text, "Hé <");
        assert_eq!(styles.inline_css, ["p{}"]);
        assert_eq!(styles.style_attributes, ["x:1"]);
        assert_eq!(styles.stylesheet_urls, ["https://e.test/s/a.css"]);
        assert!(!styles.scan_cut);
    }

    #[test]
    fn reads_links() {
        let links = links_in_html("<a>x</a><A HREF=/rules>Design\n rules</a>");
        assert_eq!(links.len(), 1);
        assert_eq!(
            (links[0].href.as_str(), links[0].text.as_str()),
            ("/rules", "Design rules")
        );
    }
}
