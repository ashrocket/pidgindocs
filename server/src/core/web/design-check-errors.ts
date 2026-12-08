// The refusals of the design check, word for word. The check's modules (core/design-check/*.ts) throw these
// sentences in English. The page shows a sentence from this list as a stored interface label, so the web
// translation process (docs/web-translation.md) stores it in every language. Any other error text is
// shown as it came, marked translate="no". The test design-check-error-labels.test.ts reads the check's
// source and fails when a sentence there is missing from this list.

export const DESIGN_CHECK_ERRORS: readonly string[] = [
  "A pull request cannot be the design system. Give a repository or a page.",
  "GitHub did not answer.",
  "GitHub did not find this repository or pull request, or this deployment has no access to it.",
  "GitHub refused the request because of its rate limit. Try again later.",
  "Give the address of the design system.",
  "Give the address of the page, pull request or repository to check.",
  "Give two addresses as text.",
  "No design tokens were found at the design system address.",
  "No stored design system has this name.",
  "No style values were found to check.",
  "Remove the user name and password from the address.",
  "The address did not answer.",
  "The address is too long.",
  "The address redirects to an invalid address.",
  "The address redirects too many times.",
  "The check took too long.",
  "The design check is off for this deployment.",
  "The design system address is not a web page, a stylesheet or a token file.",
  "The JSON at the design system address is not a token file.",
  "The page could not be rendered.",
  "The page took too long to render.",
  "The subject address is not a web page or a stylesheet.",
  "This host is not allowed here.",
  "Too many design checks. Try again in a few minutes.",
  "Use a full address that starts with https://.",
  "Use a host name with a dot, not an IP address.",
  "Use a host name, not a numeric address.",
  "Use a public host name.",
  "Use an address of 1 to 2000 characters.",
  "Use an https address.",
  "Use the default https port.",
];

/** Refusals with a value in them. {{value0}} stands for the value, as in the stored catalogs. */
export const DESIGN_CHECK_ERROR_TEMPLATES: readonly string[] = ["The address answered with status {{value0}}."];
