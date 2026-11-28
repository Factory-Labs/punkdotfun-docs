#!/usr/bin/env node
// Checks the docs site for broken links, missing assets, dashes and brand spelling.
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
// The site's own absolute base (the GitHub project page), checked as local paths. docs/CNAME is not
// at the root, so the custom domain does not resolve and links to it fail (see CUSTOM_DOMAIN_RE).
const CUSTOM_DOMAIN_RE = /^(?:https?:)?\/\/docs\.punk\.fun(?=[:/?#]|$)/i;
const SITE_BASE_RE = /^(?:(?:https:)?\/\/factory-labs\.github\.io(?::443)?|(?:http:)?\/\/factory-labs\.github\.io(?::80)?)\/punkdotfun-docs(?=[/?#]|$)\/?/i;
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

/** Levenshtein distance, used to spot typos of the site's own project path. */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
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
function markupOnly(html, { keepStyle = false, keepTemplate = false } = {}) {
  // One pass, so whichever starts first wins: "<!--" in a script string is not a comment.
  const re = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|(<(script|style|textarea|title|xmp|template)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(<\/\2\s*>|$)/gi;
  return html.replace(re, (m, open, name, body, close) => {
    if (!open) return blank(m);
    const tag = name.toLowerCase();
    if (tag === 'template' && keepTemplate) return open + markupOnly(body, { keepStyle, keepTemplate }) + close;
    return tag === 'style' && keepStyle ? m : open + blank(body) + close;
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
  const topDirs = new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/')[0]));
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

  function checkRef(fromRel, rawRef, kind, pos) {
    // Callers pass refs with HTML entities already decoded.
    // Browsers drop tabs and newlines inside URLs.
    let ref = rawRef.replace(/[\t\n\r]/g, '').replace(/^[\f ]+|[\f ]+$/g, '');
    // A URL on the site's own base is a path from the docs root.
    const own = ref.match(SITE_BASE_RE);
    // Hosts ignore case, but the project path does not; near misses of the base are typos.
    const slug = ref.match(/^(?:https?:)?\/\/factory-labs\.github\.io(?::\d+)?\/([^/?#]*)/i)?.[1];
    if (CUSTOM_DOMAIN_RE.test(ref)) {
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}": docs.punk.fun is not live; use a relative link` });
      return;
    }
    // A typo of the project path, or a site page with the project path dropped.
    const dropped = !!slug && (topDirs.has(slug) || [slug, `${slug}.html`, `${slug}/index.html`].some((f) => fileSet.has(f)));
    // Compare the slug without an extension, so "punkdotfun-docs.html" counts as a near miss.
    const bare = (slug ?? '').toLowerCase().replace(/\.[a-z0-9]+$/, '');
    // A slug with a file extension (pricing.html) is a page, so the project path is missing.
    const pageSlug = !!slug && /\.[a-z0-9]+$/i.test(slug);
    const nearMiss = slug !== undefined && (editDistance(bare, 'punkdotfun-docs') <= 2 || dropped || pageSlug);
    if (nearMiss && !(own && own[0].includes('/punkdotfun-docs'))) {
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" looks like this site but is not its base URL` });
      return;
    }
    if (own) ref = ref.slice(own[0].length).replace(/^(?=[?#]|$)/, './');
    if (kind === 'asset' && /^[#?]/.test(ref)) {
      failures.push({ file: fromRel, ...pos, check: kind, message: `"${rawRef}" is not a file` });
      return;
    }
    if (ref === '' || ref === '#' || EXTERNAL_RE.test(ref)) return;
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
      // The site is served from a sub-path (a GitHub project page), so "/x" skips the base.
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
  }

  /** Checks one href, src, srcset, poster or style attribute found at offset index. */
  function checkAttr(rel, attr, { raw, value }, valueAt, at, tagName, attrs) {
    const rels = (attrs.get('rel')?.value ?? '').toLowerCase().split(/\s+/);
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
      checkRef(rel, value, isPage || local ? 'link' : 'asset', at(valueAt));
    }
  }

  /** Checks a meta refresh target and the site's own og:image and og:url. */
  function checkMeta(rel, attrs, index, at) {
    const content = attrs.get('content');
    if (!content) return;
    const pos = at(index + content.offset);
    const prop = (attrs.get('property') ?? attrs.get('name'))?.value.toLowerCase();
    if (META_URL_PROPS.has(prop)) {
      // checkRef checks this site's URLs, fails near misses of its base, and lets real external hosts through.
      checkRef(rel, content.value, prop === 'og:url' ? 'link' : 'asset', pos);
    } else if (attrs.get('http-equiv')?.value.toLowerCase() === 'refresh') {
      checkRefresh(rel, content.value, pos);
    }
  }

  /** Checks the target of a meta refresh redirect, and fails one it cannot read. */
  function checkRefresh(rel, content, pos) {
    // A delay alone (content="30") is a timed reload of the same page, which is valid.
    if (/^\s*[\d.]*\s*$/.test(content)) return;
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
