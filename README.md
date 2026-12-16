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
| `img/` | Screenshots of the punk.fun app (`.webp`) and diagrams (`.svg`) |
| `styles.css` / `app.js` | Shared styling and the mobile-nav script |

## Publishing on GitHub Pages

1. Create a repo (e.g. `punkdotfun-docs`) and push every file in this folder to it,
   including the hidden `.nojekyll` and `CNAME` files.
2. In the repo: **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*,
   pick your branch (`main`) and the `/ (root)` folder. Save.
4. Wait ~1 minute. The site goes live.

`.nojekyll` is included so GitHub serves the files exactly as-is (no Jekyll
processing). Leave it in place.

## Custom domain (you own punk.fun)

The `CNAME` file currently contains:

```
docs.punk.fun
```

**Change this to whatever subdomain you actually want** - e.g. `docs.punk.fun`
or `learn.punk.fun`. Then add a matching DNS record at your domain registrar:

- Type: `CNAME`
- Host/Name: the subdomain part (e.g. `docs`)
- Value/Target: `<your-github-username>.github.io`

After DNS propagates, GitHub Pages will detect the `CNAME` file and serve the
site at your subdomain. Tick **Enforce HTTPS** in Settings → Pages once it's
available.

The canonical links, `og:` tags, `application/ld+json` blocks, `sitemap.xml` and
`llms.txt` all hold the full `https://factory-labs.github.io/punkdotfun-docs/`
address, so change it in every one of them when the domain changes, along with
the address rules in `scripts/check-docs.mjs`.

> If you'd rather not use a subdomain, just delete the `CNAME` file and the site
> stays at `<username>.github.io/<repo>/`.

## Search engines

On the GitHub address there's no `robots.txt` we control, so submit `sitemap.xml`
by hand in Google Search Console and Bing Webmaster Tools.

## Linking from your landing page

Once live, link to it from your existing landing page with a simple anchor:

```html
<a href="https://docs.punk.fun">Docs</a>
```

(Use whatever subdomain you settled on above.)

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

Link to the home page as `./`, not `index.html`, so it only has one address.
