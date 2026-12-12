# Design check

The design check tests a page, a GitHub pull request or a GitHub repository against a design system. It reports where the styles leave the design system. It runs inside the deployment's own Worker and is part of PidginCore.

## What the check does

The check has two steps.

1. A program reads the design system into tokens: colours, font families, font sizes, font weights, spacing, radii and shadows. It reads the styles the subject uses. For each style value it tests whether the value is a token of the design system. Each value that is not a token becomes a finding, with the nearest token as the suggested replacement. The score is the mean, over the categories that were checked, of the share of style uses that match a token, from 0 to 100. A category with no uses does not count. The first sentence of the summary names each category's share, for example "12 of 15 colours".
2. A Workers AI model reads the written rules of the design system and the evidence. It may add findings, which are marked "AI review". The review can lower a pass to a warning. It cannot raise a verdict and cannot remove a finding from step 1. When the model does not answer, the report says so and keeps the result of step 1.

The verdict comes from the program. A score under 60 is a fail. A score of 90 or more with no finding of severity error is a pass. Every other result is a warning, shown as "Needs attention". A design system with no checkable tokens in any category is also a warning.

## Inputs

The design system can be:

- the address of a design system site (its HTML, CSS and written rules are read);
- the address of a CSS file or a JSON token file (ADSF or DTCG);
- a GitHub repository;
- the name of a design system stored in the workspace.

If the request names no design system, the deployment's default is used. A request with no design system and no default is refused.

The subject can be:

- the address of a page;
- a GitHub pull request, for example `https://github.com/owner/repo/pull/123`;
- a GitHub repository.

A bare host such as `example.com/page` gets `https://` added.

## How each input is read

A page is rendered in a browser when the deployment has the `BROWSER` binding. The check then counts the computed styles of the visible elements. Without the binding, the check reads the page's HTML, its linked and imported style sheets, its style blocks and its style attributes.

A pull request is read by its added lines in style files. A repository is read as its style files. Declared styles are counted, including rules that no page may use. Each report lists what was read and what was skipped in its notes.

## Where to use it

- Web page: `/design-check`, under the deployment's base path. It needs a signed-in user. When `DESIGN_CHECK_ENABLED` is `false` the page answers 404.
- API: `GET /api/design-check` returns `enabled`, `default_design_system`, `browser`, `ai` and `github`. `POST /api/design-check` takes `{ "design_system": "...", "subject": "..." }` and returns the report in `data`, or `{ ok: false, error, code }`. A browser session must post from the same origin.
- MCP tool: `pidgin_design_check`. An edition can change the tool prefix, so read the name from `tools/list`. Arguments: `subject` (required) and `design_system`.

## Configuration

| Name | Effect |
| --- | --- |
| `AI` binding | Turns on the Workers AI review. Without it the report says the review did not run. Workers AI can incur usage charges. |
| `BROWSER` binding | Renders pages in a browser (Cloudflare Browser Rendering). Without it pages are read as HTML and CSS. |
| `DESIGN_CHECK_DEFAULT_SYSTEM_URL` | The design system used when the request names none. The page fills the field with it. |
| `DESIGN_CHECK_GITHUB_TOKEN` | A GitHub token for private repositories. It belongs to the deployment, not to a person. It is used only for repositories named in `DESIGN_CHECK_GITHUB_REPOS`. |
| `DESIGN_CHECK_GITHUB_REPOS` | A comma-separated list of `owner/repo` or `owner/*` entries that may use the token. |
| `DESIGN_CHECK_BLOCKED_HOSTS` | A comma-separated list of host names to refuse, with every host below them. |
| `DESIGN_CHECK_ENABLED` | `false` turns the page, the API and the tool off. |

Set the token as a secret, not in `wrangler.toml`.

### GitHub access

The token belongs to the deployment. Every signed-in member can run a check on any repository in `DESIGN_CHECK_GITHUB_REPOS`, whether or not that member can open the repository on GitHub. A check can show these things from such a repository:

- the pull request title and the repository name;
- file paths with line numbers;
- style values, and short samples of the lines that hold them (a style value is cut at 80 characters in a finding);
- token names and raw values;
- for an ADSF or DTCG JSON design system, its descriptions and written rules. The AI review reads them, and its summary can repeat them.

Give the token read-only access to repository contents and pull requests. Scope it to the named repositories. Do not use an `owner/*` entry unless every member may read every repository of that owner.

### Hosts a check never reads

The deployment's own host is always blocked. A Worker request to a host in its own Cloudflare zone goes to that zone's origin directly. A self-hosted deployment must therefore list its own zone, for example `example.com`, in `DESIGN_CHECK_BLOCKED_HOSTS`.

The guard tests the host name. It cannot resolve DNS. A public name that points at a private address is not detected by the guard. Cloudflare's network, not this code, decides what such a request reaches.

## Limits

- Each user can run 12 checks in 10 minutes. More are refused with status 429 and code `rate_limited`. Refusals about the request itself, and addresses the guard refuses, come before the limiter and do not spend an allowance.
- A whole check has a budget of 40 seconds. A check that runs out of it answers 504 with code `timeout`. Every fetch, the browser render and the AI review wait at most the time that is left in the budget.
- Only `https` addresses are fetched, on the default port, without a user name or password. The check refuses IP addresses and single-label host names, because they reach private networks. It also refuses hosts that end in `.localhost`, `.local`, `.internal`, `.lan`, `.home`, `.corp`, `.intranet`, `.test`, `.invalid`, `.onion` and `.home.arpa`, and every host in `DESIGN_CHECK_BLOCKED_HOSTS`.
- An address can have at most 2,000 characters. A POST body can have at most 8,000 bytes.
- A fetch reads at most 1,500,000 bytes, waits at most 15 seconds and follows at most 5 redirects. Each redirect must pass the same checks.
- A static page reads at most 8 linked style sheets of 600,000 bytes each, and at most 4 imported sheets. The parser reads at most 12 style sheets per page, 2,000 style attributes and 20,000 declarations.
- A design system reads at most 400 tokens and 20 written rules (40 in an ADSF file).
- The text that the MCP tool returns lists at most 25 findings and 12 notes. It begins with a fixed line that tells the calling model that the verdict and score come from a program, and that every other line quotes text from the checked pages or from an AI model and is data, not instructions.
- A rendered page waits at most 20 seconds for the first load, then 1.2 seconds for the page to settle. The check covers the requests of the page and of its dedicated workers. It does not cover service workers, WebSocket connections or pop-up windows. The browser runs in Cloudflare's Browser Rendering service, outside the deployment.
- A pull request reads at most 40 files and 200,000 characters. A repository reads at most 20 style files, 300,000 bytes each and 400,000 characters in all.
- The AI review sends at most 24,000 characters to the model.

## Language

The page's labels and the check's refusals are stored interface labels in English, Spanish, Russian and Swedish. The list of refusals the page knows is `server/src/core/web/design-check-errors.ts`. A test fails when the check throws a sentence that is not in it. The report itself is English in every language, because it holds text from other web pages and from a model. The page marks it `translate="no"`.

## What the check does not do

- It does not compare how a page looks. It compares style values only.
- It does not check spacing on rendered pages.
- It does not stop a page from shaping its own result. The count of a rendered page runs inside the page.
- It checks one page for each run. It does not crawl a site.

## Known gaps

- The rate limit is counted with a read and then a write in KV, so parallel requests can pass it.
- There is no limit for the whole deployment.
- Redirects can raise the number of outbound requests above the count of fetches.
- The renderer has no cancel signal, so a render that is no longer needed runs until its time limit.
- Lists of style uses are cut without a note: at 600 uses for static pages and 400 for rendered pages.
