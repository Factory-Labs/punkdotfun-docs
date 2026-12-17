#!/usr/bin/env node
// Checks the docs site for broken links, missing assets, custom domain URLs, dashes and brand spelling.
// Usage: node scripts/check-docs.mjs [root]. Exits 1 and prints file:line:col for every failure.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Pages serves other dot folders (the site has .nojekyll), so skip only these.
const SKIP_DIRS = new Set(['node_modules', '.git', '.github']);
const TEXT_EXTS = ['.html', '.htm', '.css', '.md', '.svg', '.js', '.mjs', '.txt', '.json', '.xml'];

// U+2014 em dash, U+2013 en dash, and their entities (150 and 151 are the Windows-1252 forms).
const DASH_RE = /[\u2013\u2014]|&(?:mdash|ndash);|&#0*(?:8211|8212|150|151)(?!\d);?|&#x0*(?:201[34]|9[67])(?![0-9a-f]);?/gi;
// Rendered escapes: CSS "\2014" (up to 6 hex digits) and JS/JSON "\u2014" or "\u{2014}", in site files only (not .mjs).
// Group 1 is a run of escaped backslashes (literal text), so only an odd backslash starts an escape.
const CSS_ESCAPE_DASH_RE = /(?<!\\)((?:\\\\)*)\\(?:00201[34]|0?201[34](?![0-9a-f]))/gi;
const JS_ESCAPE_DASH_RE = /(?<!\\)((?:\\\\)*)\\(?:u201[34]|u\{0*201[34]\})/gi;
const MARKUP_ESCAPES = [CSS_ESCAPE_DASH_RE, JS_ESCAPE_DASH_RE];
const ESCAPE_DASH_EXTS = { '.css': [CSS_ESCAPE_DASH_RE], '.js': [JS_ESCAPE_DASH_RE], '.json': [JS_ESCAPE_DASH_RE], '.html': MARKUP_ESCAPES, '.htm': MARKUP_ESCAPES, '.svg': MARKUP_ESCAPES };
// Flag "punk" and "fun" joined by nothing or one space run, _, hyphen or entity ("punk.fun" and "punkdotfun" are
// correct). Tags and " - " do not join, as "Punk" and "Fun" are separate products on the site.
const SPACE = '\\s|&(?:nbsp|thinsp|ensp|emsp|#0*(?:32|160|8194|8195|8201)|#x0*(?:20|a0|2002|2003|2009));';
const JOIN = '[_\\u2010\\u2011\\u00ad\\u200b-]|&(?:shy|hyphen|dash|lowbar|#0*(?:45|95|173|8203|8208|8209)|#x0*(?:2d|5f|ad|200b|2010|2011));';
// A joiner with space on one side only still joins; a hyphen with space on both sides does not.
const BRAND_RE = new RegExp(`\\bpunk(?:(?:${SPACE})+|(?:${SPACE})*(?:${JOIN})|(?:${JOIN})(?:${SPACE})*)?fun\\b`, 'gi');
const LINK_ATTRS = new Set(['href', 'xlink:href', 'src', 'srcset', 'imagesrcset', 'poster', 'style', 'action', 'formaction', 'data']);
// SVG presentation attributes that take url(), as the site's diagrams use for markers.
const CSS_URL_ATTRS = new Set(['fill', 'stroke', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask', 'filter']);
// Elements whose src or data loads a page, so the .html fallback applies.
const FRAME_TAGS = new Set(['iframe', 'frame', 'embed', 'object']);
// <link rel> values that point at a page; every other <link href> is an asset.
const PAGE_RELS = new Set(['canonical', 'alternate', 'next', 'prev', 'help', 'author', 'license']);
// The site's own address, set by the root CNAME file. URLs on it are checked as local paths.
const DOMAIN = 'docs.punk.fun';
const SITE_URL = `https://${DOMAIN}/`;
const HOST = DOMAIN.replaceAll('.', '\\.');
const SITE_BASE_RE = new RegExp(`^https://${HOST}(?=[/?#]|$)/?`, 'i');
// The site's host in any form, so http, protocol-relative and port variants can be refused.
const SITE_HOST_RE = new RegExp(`^(?:https?:)?//${HOST}(?=[:/?#]|$)`, 'i');
// Likely typos of the site's address: a misspelt "docs" subdomain, or a docs page, image or project on the old host.
const NEAR_MISS_RE = /^(?:https?:)?\/\/(?:(?:doc|dos|dcs|dosc|dcos|odcs|docss)\.punk\.fun(?=[:/?#]|$)|factory-labs\.github\.io(?::\d+)?\/(?:img\/|(?!punkdotfun-docs(?![\w-]))punk[^/?#]*-do|[^/?#]+\.[a-z0-9]+(?=[?#]|$)))/i;
// The address before the custom domain, flagged anywhere in a site file (not .mjs, as this script names it).
const OLD_BASE_RE = /factory-labs\.github\.io(?::\d+)?(?:\\?\/)+punkdotfun-docs(?![\w-])/gi;
// The app's own address, the only other host that a JSON-LD "url" and llms.txt links may use.
const APP_URL = 'https://punk.fun/';
const SCRIPT_BLOCK_RE = /(<script(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/script\s*>/gi;
// JSON-LD keys that must hold a page or a file on this site ("url" may also be the app's); other keys are not checked.
const LD_PAGE_KEYS = new Set(['@id', 'item', 'url']);
const LD_ASSET_KEYS = new Set(['logo', 'image', 'contentUrl']);
const META_URL_PROPS = new Set(['og:image', 'og:url', 'twitter:image']);
// The entity-quoted forms only occur in style attributes, whose values are HTML-encoded.
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|&(?:quot|apos|#0*3[49]|#x0*2[27]);([\s\S]*?)&(?:quot|apos|#0*3[49]|#x0*2[27]);|((?:\\.|[^)'"\s\\])*))\s*\)/gi;
const STYLE_BLOCK_RE = /(<style(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/style\s*>/gi;
// A quoted URL runs to its closing quote or to the end, as browsers parse it.
const REFRESH_TARGET_RE = /^\s*[\d.]+\s*[;,]?\s*(?:url\s*=\s*)?(?:(['"])(.*?)(?:\1.*)?|()(.*?))\s*$/i;
const CSS_IMPORT_RE = /@import\s*(?:"([^"]*)"|'([^']*)')/gi;
// URLs, addresses and @handles, which the brand check skips: a real one cannot be respelled.
const URL_TOKEN_RE = /(?:\b(?:https?|mailto|tel|ftp):|\/\/(?=[a-z0-9])|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/|@)[^\s"'<>()]*/gi;
const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** In a git checkout, lists tracked and new files, so ignored files and local tool folders never count. */
function gitFiles(root) {
  let out;
  try {
    const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (realpathSync(top.trim()) !== realpathSync(root)) return null;
    const ls = (...args) => execFileSync('git', ['-C', root, 'ls-files', '-z', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    // Untracked new work counts too, except in top-level dot folders such as .claude (local tools).
    const untracked = ls('--others', '--exclude-standard').split('\0').filter((f) => !f.startsWith('.') || !f.includes('/'));
    out = [ls(), ...untracked].join('\0');
  } catch {
    return null;
  }
  const skip = (f) => f.split('/').slice(0, -1).some((d) => SKIP_DIRS.has(d));
  // Keep regular files inside the root only, as walk() does for symlinks.
  const real = realpathSync(root);
  const ok = (f) => {
    try {
      const p = realpathSync(join(root, f));
      return (p === real || p.startsWith(real + sep)) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  return out.split('\0').filter((f) => f && !skip(f) && ok(f));
}

/** Yields each quoted string at the top level of image-set(...), skipping ones inside url(), as match-like arrays. */
function* imageSetStrings(css) {
  for (const open of css.matchAll(/(?:-webkit-)?image-set\(/gi)) {
    let depth = 0;
    for (let i = open.index + open[0].length; i < css.length; i++) {
      const c = css[i];
      if (c === '"' || c === "'") {
        const end = css.indexOf(c, i + 1);
        if (end === -1) break;
        if (depth === 0) yield Object.assign([css.slice(i, end + 1), css.slice(i + 1, end)], { index: i });
        i = end;
      } else if (c === '(') depth++;
      else if (c === ')' && depth-- === 0) break;
    }
  }
}

/** Lists every file under root as a posix path relative to root, skipping SKIP_DIRS. */
function walk(root, dir = root, out = [], chain = [realpathSync(root)]) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    let stat = entry;
    if (entry.isSymbolicLink()) {
      // Follow symlinks only inside the root; skip broken ones and loops back to a parent.
      let real;
      try {
        real = realpathSync(full);
        stat = statSync(real);
      } catch {
        continue;
      }
      if (real !== chain[0] && !real.startsWith(chain[0] + sep)) continue;
      if (stat.isDirectory() && chain.includes(real)) continue;
    }
    if (stat.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, full, out, [...chain, realpathSync(full)]);
    } else if (stat.isFile()) {
      out.push(relative(root, full).split(sep).join('/'));
    }
  }
  return out;
}

function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1 };
  };
}

const blank = (m) => m.replace(/[^\n]/g, ' ');

/** Blanks comments and raw-text bodies (script, textarea, title, xmp), plus style and template unless kept. */
function markupOnly(html, { keepStyle = false, keepTemplate = false, keepJsonLd = false } = {}) {
  // One pass, so whichever starts first wins: "<!--" in a script string is not a comment.
  const re = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|(<(script|style|textarea|title|xmp|template)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(<\/\2\s*>|$)/gi;
  return html.replace(re, (m, open, name, body, close) => {
    if (!open) return blank(m);
    const tag = name.toLowerCase();
    if (tag === 'template' && keepTemplate) return open + markupOnly(body, { keepStyle, keepTemplate }) + close;
    return (tag === 'style' && keepStyle) || (tag === 'script' && keepJsonLd && isJsonLd(open)) ? m : open + blank(body) + close;
  });
}

/** Tokenises start tags as the HTML spec does, with each attribute's raw value, decoded value and offset. */
function* scanTags(html) {
  const ws = /[\t\n\f\r ]/;
  for (let i = html.indexOf('<'); i !== -1; i = html.indexOf('<', i + 1)) {
    if (!/[a-z]/i.test(html[i + 1] ?? '')) continue;
    let j = i + 1;
    while (j < html.length && !ws.test(html[j]) && html[j] !== '/' && html[j] !== '>') j++;
    const name = html.slice(i + 1, j).toLowerCase();
    const attrs = new Map();
    while (j < html.length && html[j] !== '>') {
      if (ws.test(html[j]) || html[j] === '/') {
        j++;
        continue;
      }
      const nameStart = j++;
      while (j < html.length && !ws.test(html[j]) && !'/>='.includes(html[j])) j++;
      const attr = html.slice(nameStart, j).toLowerCase();
      let k = j;
      while (ws.test(html[k] ?? '')) k++;
      let raw = '';
      let offset = j - i;
      if (html[k] === '=') {
        k++;
        while (ws.test(html[k] ?? '')) k++;
        const quote = html[k] === '"' || html[k] === "'" ? html[k] : null;
        const start = quote ? k + 1 : k;
        let end = quote ? html.indexOf(quote, start) : start;
        if (quote && end === -1) end = html.length;
        if (!quote) while (end < html.length && !ws.test(html[end]) && html[end] !== '>') end++;
        raw = html.slice(start, end);
        offset = start - i;
        j = quote ? end + 1 : end;
      }
      if (!attrs.has(attr)) attrs.set(attr, { raw, value: decodeEntities(raw), offset });
    }
    yield { index: i, name, attrs };
    i = j;
  }
}

/** True for a <script> start tag whose type is JSON-LD. */
function isJsonLd(openTag) {
  const [tag] = scanTags(openTag);
  return tag.attrs.get('type')?.value.trim().toLowerCase() === 'application/ld+json';
}

const relsOf = (attrs) => (attrs.get('rel')?.value ?? '').toLowerCase().split(/\s+/);
// A refresh with only a delay (content="30") reloads the same page, so it is not a redirect.
const isDelayOnly = (content) => /^\s*[\d.]*\s*$/.test(content);

const NAMED = Object.assign(Object.create(null), { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' });
// Latin-1 named entities, U+00A0 to U+00FF in order.
const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
LATIN1.split(' ').forEach((name, i) => (NAMED[name] = String.fromCodePoint(0xa0 + i)));

/** Resolves CSS escapes such as "\\ " or "\\20 " in a url() value. */
function cssUnescape(s) {
  return s.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex, ch) => {
    if (!hex) return ch;
    const code = parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

function decodeEntities(s) {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]*));/gi, (m, dec, hex, name) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? m;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

function collectIds(html) {
  const ids = new Set();
  for (const { name, attrs } of scanTags(html)) {
    if (attrs.has('id')) ids.add(attrs.get('id').value);
    if (name === 'a' && attrs.has('name')) ids.add(attrs.get('name').value);
  }
  return ids;
}

/** Splits a srcset value into its URLs, with each URL's offset inside the value. */
function srcsetUrls(value) {
  // As in the HTML spec: a URL runs to whitespace, and only a comma after it ends a candidate.
  const urls = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++;
    const start = i;
    while (i < value.length && !/\s/.test(value[i])) i++;
    let url = value.slice(start, i);
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else while (i < value.length && value[i] !== ',') i++;
    if (url && !/^data:/i.test(url)) urls.push({ url, offset: start });
  }
  return urls;
}

/** Checks the docs tree under root and returns a sorted list of failures. */
export function checkDocs(root) {
  root = resolve(root);
  const files = gitFiles(root) ?? walk(root);
  const fileSet = new Set(files);
  const failures = [];
  const texts = new Map();
  const idCache = new Map();
  const read = (rel) => {
    if (!texts.has(rel)) texts.set(rel, readFileSync(join(root, rel), 'utf8'));
    return texts.get(rel);
  };
  const idsOf = (rel) => {
    if (!idCache.has(rel)) idCache.set(rel, collectIds(markupOnly(read(rel))));
    return idCache.get(rel);
  };

  const pageTags = (rel) => [...scanTags(markupOnly(read(rel)))];
  const isRedirect = (rel) =>
    pageTags(rel).some(({ name, attrs }) => name === 'meta' && attrs.get('http-equiv')?.value.toLowerCase() === 'refresh' && !isDelayOnly(attrs.get('content')?.value ?? ''));
  const isNoindex = (rel) => pageTags(rel).some(({ name, attrs }) => name === 'meta' && attrs.get('name')?.value.toLowerCase() === 'robots' && /\bnoindex\b/i.test(attrs.get('content')?.value ?? ''));
  // Every HTML file to index: not a redirect, a "noindex" page, the 404 page or a Google verification file.
  const contentPages = new Set(files.filter((f) => /\.html?$/i.test(f) && !/^(?:404|google[0-9a-f]+)\.html$/.test(f) && !isRedirect(f) && !isNoindex(f)));
  const pageUrl = (rel) => SITE_URL + rel.replace(/(^|\/)index\.html$/, '$1');

  function checkRef(fromRel, rawRef, kind, pos) {
    // Callers pass refs with HTML entities already decoded.
    // Browsers drop tabs and newlines inside URLs.
    let ref = rawRef.replace(/[\t\n\r]/g, '').replace(/^[\f ]+|[\f ]+$/g, '');
    // A URL on the site's own base is a path from the docs root.
    const own = ref.match(SITE_BASE_RE);
    if (!own && (SITE_HOST_RE.test(ref) || NEAR_MISS_RE.test(ref))) {
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" must start with ${SITE_URL}` });
      return;
    }
    if (own) ref = ref.slice(own[0].length).replace(/^(?=[?#]|$)/, './');
    if (kind === 'asset' && /^[#?]/.test(ref)) {
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" is not a file` });
      return;
    }
    if (ref === '' || ref === '#' || (!own && EXTERNAL_RE.test(ref))) return;
    const hashAt = ref.indexOf('#');
    const fragment = hashAt === -1 ? null : ref.slice(hashAt + 1);
    let path = (hashAt === -1 ? ref : ref.slice(0, hashAt)).split('?')[0];
    try {
      path = decodeURIComponent(path);
    } catch {
      failures.push({ file: fromRel, ...pos, check: kind, message: `malformed URL "${rawRef}"` });
      return;
    }

    let target = fromRel;
    if (path.startsWith('/') && !own) {
      // "/x" works on the live domain but not when a page is opened from a local folder.
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" is root-absolute; use a relative path` });
      return;
    }
    if (path !== '') {
      target = posix.normalize(posix.join(own ? '' : posix.dirname(fromRel), path));
      if (target === '..' || target.startsWith('../')) {
        failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" points outside the docs root` });
        return;
      }
      // "x/", "." and ".." all name a folder, which GitHub Pages serves as its index.html.
      if (target === '.' || path.endsWith('/') || /(?:^|\/)\.\.?$/.test(path)) target = posix.join(target, 'index.html');
      else if (!fileSet.has(target) && kind === 'link') {
        // GitHub Pages serves page "x" as x.html or x/index.html; assets get no such fallback.
        const page = [`${target}.html`, posix.join(target, 'index.html')].find((t) => fileSet.has(t));
        if (page) target = page;
      }
      if (!fileSet.has(target)) {
        failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" not found (looked for ${target})` });
        return;
      }
    }

    if (fragment && /\.(?:html?|svg)$/i.test(target)) {
      // A text fragment (#id:~:text=...) keeps only the part before ":~:" as the id.
      let id = fragment.split(':~:')[0];
      if (id === '') return;
      try {
        id = decodeURIComponent(id);
      } catch {
        // Keep the raw fragment; the lookup below reports it if it is wrong.
      }
      // Browsers scroll "#top" to the top of the page even with no such id.
      // Browsers try the raw fragment first, then the percent-decoded one.
      const raw = fragment.split(':~:')[0];
      const isTop = id.toLowerCase() === 'top' && /\.html?$/i.test(target);
      if (!idsOf(target).has(id) && !idsOf(target).has(raw) && !isTop) {
        failures.push({ file: fromRel, ...pos, check: 'anchor', message: `"${rawRef}": no id="${id}" in ${target}` });
      }
    }
  }

  /** Checks a url(#id) in an HTML or SVG file against the ids in that same file. */
  function checkLocalId(rel, value, pos) {
    if (!/\.(?:html?|svg)$/i.test(rel)) return;
    const id = value.slice(1);
    if (!idsOf(rel).has(id)) failures.push({ file: rel, ...pos, check: 'anchor', message: `"url(${value})": no id="${id}" in ${rel}` });
  }

  /** Checks every url() in a CSS snippet that starts at offset start in the file. */
  function checkCssUrls(rel, css, start, at, htmlEncoded = false) {
    // Skip strings first, so "/*" inside one does not start a comment.
    const strings = [];
    const clean = css.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?(?:\*\/|$)/g, (m, i) => {
      if (m.startsWith('/*')) return blank(m);
      strings.push([i, i + m.length]);
      return m;
    });
    // A url() that starts inside a string, as in content: "url(x)", is text, not a request.
    const inString = (i) => strings.some(([a, b]) => i > a && i < b);
    for (const re of [CSS_URL_RE, CSS_IMPORT_RE, imageSetStrings(clean)]) {
      for (const m of re instanceof RegExp ? clean.matchAll(re) : re) {
        if (inString(m.index)) continue;
        // Only a style attribute is HTML-encoded; decode per match so offsets stay raw.
        const raw = m[1] ?? m[2] ?? m[3] ?? m[4];
        const value = cssUnescape(htmlEncoded ? decodeEntities(raw) : raw);
        // url(#id) points into the same document (SVG gradients, markers), not at a file.
        if (value.trim() === '' && re === CSS_URL_RE) failures.push({ file: rel, ...at(start + m.index), check: 'asset', message: 'empty url()' });
        else if (value.startsWith('#')) checkLocalId(rel, value, at(start + m.index));
        else if (!value.startsWith('data:')) checkRef(rel, value, 'asset', at(start + m.index));
      }
    }
  }

  for (const rel of files) {
    const ext = posix.extname(rel).toLowerCase();
    if (!TEXT_EXTS.includes(ext)) continue;
    const text = read(rel);
    const at = lineIndex(text);

    for (const m of text.matchAll(DASH_RE)) {
      const name = m[0] === '\u2014' || /2014|mdash|8212|151|x0*97/i.test(m[0]) ? 'em dash' : 'en dash';
      failures.push({ file: rel, ...at(m.index), check: 'dash', message: `${name} "${m[0]}" (use a plain hyphen)` });
    }
    for (const re of ESCAPE_DASH_EXTS[ext] ?? []) {
      for (const m of text.matchAll(re)) {
        const escape = m[0].slice(m[1].length);
        const name = escape.includes('2014') ? 'em dash' : 'en dash';
        failures.push({ file: rel, ...at(m.index + m[1].length), check: 'dash', message: `${name} escape "${escape}" (use a plain hyphen)` });
      }
    }
    if (ext !== '.mjs') {
      for (const m of text.matchAll(OLD_BASE_RE)) {
        failures.push({ file: rel, ...at(m.index), check: 'domain', message: `old address "${m[0]}" (use ${SITE_URL})` });
      }
    }
    const prose = text.replace(URL_TOKEN_RE, (u) => ' '.repeat(u.length));
    for (const m of prose.matchAll(BRAND_RE)) {
      failures.push({ file: rel, ...at(m.index), check: 'brand', message: `"${m[0].replace(/\s+/g, ' ')}" (write punk.fun)` });
    }

    if (ext === '.html' || ext === '.htm' || ext === '.svg') {
      // Template content is real markup to check, but its ids are not anchor targets.
      const html = markupOnly(text, { keepTemplate: true });
      for (const tag of scanTags(html)) {
        const { attrs } = tag;
        if (tag.name === 'meta') checkMeta(rel, attrs, tag.index, at);
        if (tag.name === 'base' && attrs.has('href')) {
          // A base href changes how every relative link resolves, which this checker does not model.
          failures.push({ file: rel, ...at(tag.index), check: 'link', message: '<base href> is not supported; use plain relative links' });
        }
        for (const [name, attr] of attrs) {
          if (CSS_URL_ATTRS.has(name)) checkCssUrls(rel, attr.raw, tag.index + attr.offset, at, true);
          if (LINK_ATTRS.has(name) && tag.name !== 'base') checkAttr(rel, name.replace('xlink:', ''), attr, tag.index + attr.offset, at, tag.name, attrs);
        }
      }
      for (const m of markupOnly(text, { keepStyle: true, keepTemplate: true }).matchAll(STYLE_BLOCK_RE)) checkCssUrls(rel, m[2], m.index + m[1].length, at);
    }
    if (ext === '.css') checkCssUrls(rel, text, 0, at);
    if (ext === '.html' || ext === '.htm') {
      checkJsonLd(rel, text, at);
      if (contentPages.has(rel) && !pageTags(rel).some((t) => t.name === 'link' && t.attrs.has('href') && relsOf(t.attrs).includes('canonical'))) {
        failures.push({ file: rel, line: 1, col: 1, check: 'domain', message: `no canonical link (use ${pageUrl(rel)})` });
      }
    }
  }
  checkDomainFiles();

  /** Checks that a URL is on the custom domain (or, if allowed, the app) and that its page ('link') or file ('asset') exists. */
  function checkSiteUrl(rel, url, kind, pos, { allowApp = false } = {}) {
    if (allowApp && url.startsWith(APP_URL)) return;
    if (!url.startsWith(SITE_URL)) {
      failures.push({ file: rel, ...pos, check: 'domain', message: `"${url}" must start with ${SITE_URL}` });
      return;
    }
    if (kind === 'asset' && /(?:^|\/|\.html?)$/i.test(url.slice(SITE_URL.length).split(/[?#]/)[0])) {
      failures.push({ file: rel, ...pos, check: kind, message: `"${url}" is a page, not a file` });
      return;
    }
    checkRef(rel, url, kind, pos);
  }

  /** Checks the URLs in each JSON-LD block, and that a top-level item on a content page has the page's own "url". */
  function checkJsonLd(rel, text, at) {
    const blocks = [...markupOnly(text, { keepJsonLd: true }).matchAll(SCRIPT_BLOCK_RE)].filter((m) => isJsonLd(m[1]));
    let hasOwnUrl = false;
    let parsed = true;
    for (const block of blocks) {
      const start = block.index + block[1].length;
      let data;
      try {
        data = JSON.parse(block[2]);
      } catch (e) {
        failures.push({ file: rel, ...at(start), check: 'domain', message: `JSON-LD does not parse: ${e.message.replace(/\s+/g, ' ')}` });
        parsed = false;
        continue;
      }
      const items = [data].flat().flatMap((d) => d?.['@graph'] ?? d);
      if (items.some((item) => item?.url === pageUrl(rel))) hasOwnUrl = true;
      const visit = (value, key) => {
        if (Array.isArray(value)) value.forEach((v) => visit(v, key));
        // The "url" of a nested logo or image object is the file itself.
        else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => visit(v, k === 'url' && LD_ASSET_KEYS.has(key) ? key : k));
        else if (typeof value === 'string' && (LD_PAGE_KEYS.has(key) || LD_ASSET_KEYS.has(key))) {
          // An "@id" fragment such as "#website" names an entity, not an id on the page.
          const url = key === '@id' && value.startsWith(SITE_URL) ? value.split('#')[0] : value;
          const pos = at(start + Math.max(0, block[2].indexOf(JSON.stringify(value))));
          checkSiteUrl(rel, url, LD_ASSET_KEYS.has(key) ? 'asset' : 'link', pos, { allowApp: key === 'url' });
        }
      };
      visit(data, '');
    }
    if (contentPages.has(rel) && parsed && !hasOwnUrl) {
      failures.push({ file: rel, ...at(blocks[0]?.index ?? 0), check: 'domain', message: `no JSON-LD item has this page's address as its "url" (${pageUrl(rel)})` });
    }
  }

  /** Checks a canonical or og:url, which must be the page's own address unless the page is a redirect. */
  function checkPageUrl(rel, url, pos) {
    const self = pageUrl(rel);
    if (!contentPages.has(rel) || url === self || !url.startsWith(SITE_URL)) checkSiteUrl(rel, url, 'link', pos);
    else failures.push({ file: rel, ...pos, check: 'domain', message: `"${url}" is not this page's address (${self})` });
  }

  /** Checks CNAME, robots.txt, sitemap.xml and llms.txt against the custom domain and the site's pages. */
  function checkDomainFiles() {
    const fail = (file, message, pos = { line: 1, col: 1 }) => failures.push({ file, ...pos, check: 'domain', message });
    const present = (file) => {
      if (!fileSet.has(file)) fail(file, 'missing from the docs root');
      return fileSet.has(file);
    };
    if (present('CNAME') && read('CNAME').replace(/\r?\n$/, '') !== DOMAIN) fail('CNAME', `must contain only ${DOMAIN}`);
    if (present('robots.txt')) {
      const maps = [...read('robots.txt').matchAll(/^[ \t]*sitemap[ \t]*:[ \t]*(.*?)[ \t\r]*$/gim)].map((m) => m[1]);
      if (maps.length !== 1 || maps[0] !== `${SITE_URL}sitemap.xml`) fail('robots.txt', `must have one line "Sitemap: ${SITE_URL}sitemap.xml"`);
      if (/^[ \t]*disallow[ \t]*:[ \t]*[^\s#]/im.test(read('robots.txt'))) fail('robots.txt', 'must not block any page');
    }
    const lists = [
      ['sitemap.xml', /<loc>\s*([^<]*?)\s*<\/loc>/g, false],
      // Reads only the address, so a link title or spaces cannot hide a link.
      ['llms.txt', /\]\(\s*<?([^)\s>]*)/g, true],
    ];
    for (const [file, re, allowApp] of lists) {
      if (!present(file)) continue;
      // A commented-out entry lists nothing.
      const text = read(file).replace(/<!--[\s\S]*?-->/g, blank);
      const at = lineIndex(text);
      const urls = [...text.matchAll(re)];
      const addresses = new Set([...contentPages].map(pageUrl));
      const listed = new Set(urls.map((m) => m[1]));
      for (const address of addresses) if (!listed.has(address)) fail(file, `does not list ${address}`);
      for (const m of urls) {
        const pos = at(m.index + m[0].indexOf(m[1]));
        const before = failures.length;
        checkSiteUrl(file, m[1], 'link', pos, { allowApp });
        if (failures.length > before || !m[1].startsWith(SITE_URL)) continue;
        // llms.txt may also link to a section of a page; both may list other files, such as a PDF.
        const address = file === 'llms.txt' ? m[1].split('#')[0] : m[1];
        const isFile = /\.(?!html?$)[a-z0-9]+$/i.test(address.slice(SITE_URL.length));
        if (!addresses.has(address) && !isFile) fail(file, `"${m[1]}" is not the canonical address of a page to index`, pos);
      }
    }
  }

  /** Checks one href, src, srcset, poster or style attribute found at offset index. */
  function checkAttr(rel, attr, { raw, value }, valueAt, at, tagName, attrs) {
    const rels = relsOf(attrs);
    const pageAttr =
      attr === 'action' || attr === 'formaction' || FRAME_TAGS.has(tagName) || (attr === 'href' && (tagName === 'a' || tagName === 'area' || (tagName === 'link' && rels.some((r) => PAGE_RELS.has(r)))));
    // An empty page link points at the page itself; an empty asset (src, <link rel=stylesheet>) loads nothing.
    if (attr !== 'style' && !pageAttr && value.trim() === '') {
      failures.push({ file: rel, ...at(valueAt), check: 'asset', message: `empty ${attr}` });
    } else if (attr === 'style') {
      checkCssUrls(rel, raw, valueAt, at, true);
    } else if (attr === 'srcset' || attr === 'imagesrcset') {
      // Decoded first, so entity spaces split candidates; offsets are then approximate.
      for (const { url, offset } of srcsetUrls(value)) checkRef(rel, url, 'asset', at(valueAt + Math.min(offset, raw.length)));
    } else {
      const path = value.split(/[?#]/)[0].toLowerCase();
      const folder = /(?:^|\/)\.\.?$/.test(path);
      const isPage = pageAttr && (folder || /\.html?$/i.test(path) || !posix.basename(path).includes('.'));
      // href="#id" on any element (such as SVG <use>) is a same-document reference.
      const local = attr === 'href' && value.trim().startsWith('#');
      if (tagName === 'link' && attr === 'href' && rels.includes('canonical')) {
        checkPageUrl(rel, value.trim(), at(valueAt));
        return;
      }
      checkRef(rel, value, isPage || local ? 'link' : 'asset', at(valueAt));
    }
  }

  /** Checks a meta refresh target and the site's own og:image, twitter:image and og:url. */
  function checkMeta(rel, attrs, index, at) {
    const content = attrs.get('content');
    if (!content) return;
    const pos = at(index + content.offset);
    const prop = (attrs.get('property') ?? attrs.get('name'))?.value.toLowerCase();
    if (META_URL_PROPS.has(prop)) {
      if (prop === 'og:url') checkPageUrl(rel, content.value.trim(), pos);
      else checkSiteUrl(rel, content.value.trim(), 'asset', pos);
    } else if (attrs.get('http-equiv')?.value.toLowerCase() === 'refresh') {
      checkRefresh(rel, content.value, pos);
    }
  }

  /** Checks the target of a meta refresh redirect, and fails one it cannot read. */
  function checkRefresh(rel, content, pos) {
    if (isDelayOnly(content)) return;
    const target = content.match(REFRESH_TARGET_RE);
    const url = target ? (target[2] ?? target[4]).trim() : null;
    if (url === '') failures.push({ file: rel, ...pos, check: 'link', message: 'meta refresh has an empty URL, so the page reloads itself' });
    else if (target) checkRef(rel, url, 'link', pos);
    else {
      failures.push({ file: rel, ...pos, check: 'link', message: `meta refresh content "${content}" has no readable URL` });
    }
  }

  return failures.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
}

function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(process.argv[2] ?? join(scriptDir, '..'));
  const started = Date.now();
  const failures = checkDocs(root);
  for (const f of failures) console.log(`${f.file}:${f.line}:${f.col}: [${f.check}] ${f.message}`);
  const ms = Date.now() - started;
  if (failures.length > 0) {
    console.log(`\ncheck-docs: ${failures.length} problem(s) found in ${ms} ms.`);
    process.exitCode = 1;
  } else {
    console.log(`check-docs: all checks passed in ${ms} ms.`);
  }
}

// Compare real paths, so running the script through a symlink still runs main().
function isMain() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (process.argv[1] && isMain()) main();
