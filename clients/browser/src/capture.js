// Runs in the page after Readability and Turndown. Its last value is what executeScript returns:
// the page's title, address, main text and selected text, as Markdown.
(() => {
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  converter.use(turndownPluginGfm.gfm);
  converter.remove(["script", "style", "noscript", "iframe", "form", "button"]);
  // Text such as "<script>" on a page must stay text in the saved document.
  const escapeMarkdown = converter.escape.bind(converter);
  converter.escape = (text) => escapeMarkdown(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;");

  const toMarkdown = (root) => {
    for (const link of root.querySelectorAll("a[href]")) {
      if (/^(https?|mailto):/.test(link.href)) link.setAttribute("href", link.href);
      else link.removeAttribute("href");
    }
    for (const image of root.querySelectorAll("img")) {
      if (/^https?:/.test(image.src)) image.setAttribute("src", image.src);
      else image.remove();
    }
    return converter.turndown(root).trim();
  };
  const container = (fill) => {
    const element = document.createElement("div");
    fill(element);
    return element;
  };

  const selection = getSelection();
  const selected = container((element) => {
    for (let index = 0; index < (selection?.rangeCount ?? 0); index++) element.append(selection.getRangeAt(index).cloneContents());
  });
  const article = new Readability(document.cloneNode(true)).parse();
  // An inert document: images and scripts in the copy never load.
  const inert = new DOMParser().parseFromString(article?.content ?? "", "text/html");
  return {
    title: document.title.trim() || location.hostname,
    url: location.href,
    page: toMarkdown(inert.body),
    selection: toMarkdown(selected),
  };
})();
