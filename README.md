# punk.fun documentation

Non-technical documentation site for punk.fun. Plain static HTML/CSS/JS - no build
step, no dependencies, no framework. It works the moment the files are served.

## Pages

| File | Purpose |
|------|---------|
| `index.html` | Overview / home |
| `how-it-works.html` | Full launch lifecycle |
| `punk.html` | Punk, coming soon |
| `use-with-ai.html` | Using punk.fun with an AI assistant or agent through `punk.fun/skill.md` |
| `buy-in-an-auction.html` | Buyer guide |
| `pricing.html` | Batches, growth, decay, reading the chart |
| `refunds.html` | When a sale doesn't sell out |
| `after-the-sale.html` | Claiming, the pool, trading |
| `launch-a-token.html` | Creator guide: the sale presets, Sale start and every Advanced setting |
| `fees.html` | Fees and who gets what |
| `the-pool.html` | The pool at sellout and the opening price |
| `sale-states.html` | Every sale badge explained |
| `glossary.html` | Term definitions |
| `faq.html` | Frequently asked questions |
| `changelog.html` | What's new on punk.fun, newest first |
| `fun-vs-punk.html` | Redirect to `punk.html`, kept so old links work |
| `batch-average.html` | Redirect to the one-price section of `pricing.html`; batch-average mode was removed from the contracts |
| `sitemap.xml` / `llms.txt` | Page lists for search engines and AI tools |
| `CNAME` | The custom domain, `docs.punk.fun` |
| `robots.txt` | Lets every search engine and AI crawler in, and points to the sitemap |
| `img/` | Screenshots of the punk.fun app (`.webp`) and diagrams (`.svg`) |
| `styles.css` / `app.js` | Shared styling and the mobile-nav script |

## Publishing on GitHub Pages

1. Create a repo (e.g. `punkdotfun-docs`) and push every file in this folder to it,
   including the hidden `.nojekyll` file. Leave `CNAME` out until you reach step 3
   of [Custom domain](#custom-domain).
2. In the repo: **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*,
   pick your branch (`main`) and the `/ (root)` folder. Save.
4. Wait ~1 minute. The site goes live.

`.nojekyll` is included so GitHub serves the files exactly as-is (no Jekyll
processing). Leave it in place.

## Custom domain

The site lives at `https://docs.punk.fun/`. To set it up, in this order:

1. Verify `punk.fun` under **Pages** in the Factory-Labs organisation settings, so
   no other GitHub account can claim `docs.punk.fun`.
2. Add a DNS record: type `CNAME`, name `docs`, target `factory-labs.github.io`.
3. Put a `CNAME` file in the root of this repo, holding only `docs.punk.fun`.
4. Set **Settings → Pages → Custom domain** to `docs.punk.fun`, and tick **Enforce
   HTTPS** once it's available.

The canonical links, `og:` tags, `application/ld+json` blocks, `sitemap.xml`,
`robots.txt` and `llms.txt` all hold the full `https://docs.punk.fun/` address. If
the domain ever changes, change it in every one of them and in `CNAME`, along with
`DOMAIN` in `scripts/check-docs.mjs` and the addresses in its test file.

Links between pages stay relative (`pricing.html`, `./`), so they work both on the
live site and when you open a page from your own computer.

## Search engines

`robots.txt` points crawlers to `sitemap.xml`. To get pages picked up sooner, also
submit `https://docs.punk.fun/sitemap.xml` in Google Search Console and Bing
Webmaster Tools.

## Linking from your landing page

Once live, link to it from your existing landing page with a simple anchor:

```html
<a href="https://docs.punk.fun">Docs</a>
```

## Editing

Every page is a standalone HTML file. To change wording, open the file and edit
the text directly. If you change a page's `<title>`, description or `<h1>`, update
the copies too: the `og:` tags, the `application/ld+json` block (`headline` or
`name` is the `<h1>`, and the last breadcrumb is the title without the
` | punk.fun docs` ending) and the page's line in `llms.txt`.

To add a page, copy an existing one, update the `<title>` and content, and then:

- update the description, canonical link, `og:` tags and `application/ld+json`
  block in its `<head>`
- add a `<a class="nav-link">` entry to the sidebar in **every** page (the sidebar
  is duplicated per page to keep the site dependency-free)
- add it to `sitemap.xml` and `llms.txt`

`node scripts/check-docs.mjs` fails if a page is missing from either list, or if its
canonical link or `application/ld+json` `url` isn't its own address. Redirects,
`noindex` pages, `404.html` and Google verification files are exempt, and must stay out
of both lists.

Link to the home page as `./`, not `index.html`, so it only has one address.
