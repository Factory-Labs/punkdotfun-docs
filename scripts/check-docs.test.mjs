// Tests for check-docs.mjs over temp fixture sites. Run: node --test scripts/check-docs.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDocs } from './check-docs.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-docs.mjs');
// Built from parts so this file never holds the forbidden strings itself.
const DOTLESS = 'punk' + 'fun';
const SPACED = 'Punk' + ' Fun';
const HYPHENED = 'punk' + '-fun';
const EM = '\u2014';
const EN = '\u2013';
// Builds an HTML entity from parts, so the dash scan of this file stays clean.
const E = (body) => '&' + body;

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function page(body, css = 'styles.css') {
  return `<!doctype html>\n<html>\n<head><link rel="stylesheet" href="${css}"></head>\n<body>\n${body}\n</body>\n</html>\n`;
}

const BASE = 'https://docs.punk.fun/';
const addressOf = (rel) => BASE + rel.replace(/(^|\/)index\.html$/, '$1');
const sitemap = (...urls) => `<urlset>\n${urls.map((u) => `<url><loc>${u}</loc></url>\n`).join('')}</urlset>\n`;
const llms = (...urls) => `# Docs\n\n${urls.map((u) => `- [Page](${u}): A page.\n`).join('')}`;
const ldTag = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

/** Adds a page's own canonical link and JSON-LD on an existing line, unless the fixture has its own. */
function withHead(rel, html) {
  let tags = '';
  if (!html.includes('rel="canonical"')) tags += `<link rel="canonical" href="${addressOf(rel)}">`;
  if (!html.includes('application/ld+json')) tags += ldTag({ url: addressOf(rel) });
  return html.includes('</head>') ? html.replace('</head>', () => `${tags}</head>`) : html + tags;
}

/** Writes a small clean site, with overrides applied and every content page listed, and returns its root. */
function site(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  roots.push(root);
  const files = {
    'index.html': page(
      [
        '<h1 id="top">Home</h1>',
        '<a href="guide.html#start">Guide</a> <a href=\'guide.html\'>Guide</a> <a href="#top">Top</a>',
        '<a href="https://punk.fun">punk.fun</a> <a href="mailto:hi@example.com">Mail</a> <a href="tel:+100">Call</a>',
        '<a href="https://example.com/missing.html">External</a> <a href="sub/">Sub</a>',
        '<img src="img/a.png" srcset="img/a.png 1x, img/b.png 2x" alt="A">',
        '<!-- <a href="old.html">commented out</a> -->',
        '<p>See github.com/Factory-Labs/punkdotfun-docs - a plain hyphen.</p>',
      ].join('\n'),
    ),
    'guide.html': page('<h2 id="start">Start</h2>'),
    'sub/index.html': page('<a href="../index.html#top">Back</a>', '../styles.css'),
    'styles.css': "@import url('https://fonts.example.com/x.css');\nbody { background: url(\"img/a.png\"); }\n",
    'README.md': '# Docs for punk.fun\n\nPlain text - no fancy dashes.\n',
    CNAME: 'docs.punk.fun\n',
    'robots.txt': 'User-agent: *\nAllow: /\n\nSitemap: https://docs.punk.fun/sitemap.xml\n',
    'img/a.png': 'png',
    'img/b.png': 'png',
    ...overrides,
  };
  // As in the checker, a refresh with a target makes a page a redirect, which needs no listing.
  const pages = Object.keys(files).filter((rel) => /\.html?$/i.test(rel) && files[rel] !== null && !/http-equiv="?refresh"? content="?[\d.]+[^\d."]/.test(files[rel]));
  for (const rel of pages) files[rel] = withHead(rel, files[rel]);
  if (files['sitemap.xml'] === undefined) files['sitemap.xml'] = sitemap(...pages.map(addressOf));
  if (files['llms.txt'] === undefined) files['llms.txt'] = llms(...pages.map(addressOf), 'https://punk.fun/llms.txt');
  for (const [rel, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const checks = (failures) => failures.map((f) => f.check);

describe('clean input', () => {
  test('a clean site has no failures', () => {
    assert.deepEqual(checkDocs(site()), []);
  });

  test('the CLI exits 0 on a clean site', () => {
    const run = spawnSync(process.execPath, [SCRIPT, site()], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /all checks passed/);
  });
});

describe('git checkouts', () => {
  test('checks only tracked files, so local tool folders never fail the run', (t) => {
    const root = site();
    const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    if (git('init', '-q').status !== 0) return t.skip('git is not available');
    git('add', '.');
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, '.claude', 'notes.md'), `Local ${EM} notes\n`);
    assert.deepEqual(checkDocs(root), []);
    writeFileSync(join(root, 'new.html'), withHead('new.html', page('<h2 id="n">New</h2>')));
    writeFileSync(join(root, 'guide.html'), withHead('guide.html', page('<h2 id="start">Start</h2>\n<a href="new.html#n">New</a>')));
    assert.deepEqual(checkDocs(root).map((f) => f.file), ['llms.txt', 'sitemap.xml']);
    const urls = ['index.html', 'guide.html', 'sub/index.html', 'new.html'].map(addressOf);
    writeFileSync(join(root, 'sitemap.xml'), sitemap(...urls));
    writeFileSync(join(root, 'llms.txt'), llms(...urls));
    assert.deepEqual(checkDocs(root), []);
    git('add', '-f', '.claude/notes.md');
    assert.deepEqual(checks(checkDocs(root)), ['dash']);
    symlinkSync(join(root, 'img'), join(root, 'dir.html'));
    git('add', 'dir.html');
    assert.deepEqual(checks(checkDocs(root)), ['dash']);
  });
});

describe('internal links', () => {
  test('flags a link to a missing page with file:line', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="nope.html">Broken</a>') });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['link']);
    assert.equal(failures[0].file, 'guide.html');
    assert.equal(failures[0].line, 6);
  });

  test('flags a missing fragment on another page and on the same page', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="index.html#nowhere">X</a> <a href="#gone">Y</a>') });
    assert.deepEqual(checks(checkDocs(root)), ['anchor', 'anchor']);
  });

  test('flags a link that leaves the docs root', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="../outside.html">Out</a>') });
    assert.deepEqual(checks(checkDocs(root)), ['link']);
  });

  test('flags root-absolute links, which break when a page is opened locally', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="/index.html">Home</a>') });
    assert.deepEqual(checks(checkDocs(root)), ['link']);
  });

  test('reads unquoted attributes and ignores data-* look-alikes', () => {
    const root = site({
      'guide.html': page('<h2 id=start>Start</h2>\n<a href=nope.html>X</a> <div data-id="ghost"></div> <a href="#ghost">Y</a> <a href=#start>Z</a>'),
    });
    assert.deepEqual(checks(checkDocs(root)), ['link', 'anchor']);
  });

  test('checks meta refresh redirect targets', () => {
    const redirect = (url) => `<!doctype html>\n<html><head><meta http-equiv="refresh" content="0; url=${url}"></head></html>\n`;
    assert.deepEqual(checkDocs(site({ 'old.html': redirect('guide.html#start') })), []);
    assert.deepEqual(checks(checkDocs(site({ 'old.html': redirect('guide.html#gone') }))), ['anchor']);
    assert.deepEqual(checks(checkDocs(site({ 'old.html': redirect('moved.html') }))), ['link']);
  });

  test('survives an out-of-range numeric entity', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="guide.html#q&#99999999;">X</a>') });
    assert.deepEqual(checks(checkDocs(root)), ['anchor']);
  });

  test('resolves extensionless links the way GitHub Pages does', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="index#top">Home</a> <a href="guide#start">Here</a> <a href="sub">Sub</a>') });
    assert.deepEqual(checkDocs(root), []);
    const broken = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="guide#gone">Here</a> <a href="nope">No</a>') });
    assert.deepEqual(checks(checkDocs(broken)), ['anchor', 'link']);
  });

  test('checks meta refresh targets with no url= prefix', () => {
    const root = site({ 'old.html': '<meta http-equiv="refresh" content="0; gone.html">\n' });
    assert.deepEqual(checks(checkDocs(root)), ['link']);
  });

  test('checks meta refresh with an unquoted content value', () => {
    const redirect = (url) => `<meta http-equiv=refresh content=0;url=${url}>\n`;
    assert.deepEqual(checkDocs(site({ 'old.html': redirect('guide.html') })), []);
    const failures = checkDocs(site({ 'old.html': redirect('gone.html') }));
    assert.deepEqual(checks(failures), ['link']);
    assert.match(failures[0].message, /gone\.html/);
  });

  test('reads an attribute that follows a closing quote with no space', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img alt="Chart"src="img/missing.webp">') });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });

  test('decodes entities in a ref only once', () => {
    const root = site({ 'guide.html': page('<h2 id="a&amp;amp;b">Start</h2>\n<h3 id="start">S</h3>\n<a href="#a&amp;amp;b">X</a>') });
    assert.deepEqual(checkDocs(root), []);
  });

  test('ignores markup inside textarea, title and style bodies', () => {
    const body = [
      '<textarea><b id="example">Sample</b><a href="nope.html">x</a></textarea>',
      '<style>a::after { content: "<img src=nope.png>"; }</style>',
      '<textarea><style>a { background: url(nope.png); }</style></textarea>',
      '<script>const s = "<style>a { background: url(nope.png); }</style>";</script>',
      '<a href="#example">Example</a>',
    ].join('\n');
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(checks(failures), ['anchor']);
  });

  test('treats "<!--" in a script string as text, not as a comment', () => {
    const body = '<script>var s = "<!--";</script>\n<a href="nope.html">X</a>\n<!-- c -->';
    assert.deepEqual(checks(checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }))), ['link']);
  });

  test('decodes Latin-1 named entities in ids and ignores template ids', () => {
    const body = '<h3 id="caf&eacute;">Cafe</h3>\n<a href="#caf%C3%A9">A</a>\n<template><b id="t"></b></template><a href="#t">T</a>';
    assert.deepEqual(checks(checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }))), ['anchor']);
  });

  test('reads only the id part of a text fragment', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="index.html#top:~:text=Home">A</a> <a href="#start:~:text=S">B</a>') });
    assert.deepEqual(checkDocs(root), []);
  });

  test('does not treat custom elements such as <title-bar> as raw text', () => {
    const body = '<title-bar>x</title-bar>\n<a href="nope.html">X</a>';
    assert.deepEqual(checks(checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }))), ['link']);
  });

  test('decodes named entities with digits, and refresh with no separator', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<h3 id="x&sup2;">X</h3><a href="#x%C2%B2">A</a>'),
      'old.html': '<meta http-equiv="refresh" content="0 url=index.html">\n',
    });
    assert.deepEqual(checkDocs(root), []);
  });

  test('checks links into dot folders, and links and images inside svg files', () => {
    const root = site({
      '.well-known/security.txt': 'Contact: x',
      'guide.html': page('<h2 id="start">Start</h2>\n<a href=".well-known/security.txt">S</a>'),
      'img/d.svg': '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="i"/><image href="missing.png"/><use href="#i"/></svg>',
    });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['asset']);
    assert.equal(failures[0].file, 'img/d.svg');
  });

  test('flags an image src of "#"', () => {
    assert.deepEqual(checks(checkDocs(site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img src="#" alt="">') }))), ['asset']);
  });

  test('treats <link rel=stylesheet>, src="?x", form action and object data correctly', () => {
    const body = [
      '<link rel="stylesheet" href="index">',
      '<link rel="alternate" href="index">',
      '<img src="?v=2" alt="">',
      '<form action="nope.html"></form><object data="nope.svg"></object>',
      '<a href="x.html?a=&constructor;">C</a>',
    ].join('\n');
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(checks(failures), ['asset', 'asset', 'link', 'asset', 'link']);
    assert.doesNotMatch(failures.at(-1).message, /native code/);
  });

  test('tokenises tags as browsers do: stray quotes, "/" separators', () => {
    const body = [
      '<a href="index.html"">x</a>',
      '<p>He said "hi"</p>',
      '<img alt=don\'t src=img/a.png>',
      '<img src="img/missing1.png">',
      '<img/src="img/missing2.png">',
      "<p>it's</p>",
    ].join('\n');
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(failures.map((f) => f.message.match(/missing\d/)?.[0]), ['missing1', 'missing2']);
  });

  test('handles iframe pages, empty form action, percent ids, nbsp in src and imagesrcset', () => {
    const body = [
      '<iframe src="index"></iframe>',
      '<form action=""></form>',
      '<h3 id="a%20b">P</h3><a href="#a%20b">P</a>',
      '<img src="img/a.png&#160;" alt="">',
      '<link rel="preload" as="image" imagesrcset="img/gone.png 1x">',
    ].join('\n');
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(checks(failures), ['asset', 'asset']);
  });

  test('checks links inside templates and formaction, and honours abrupt comments', () => {
    const body = '<template><a href="missing.html">x</a></template>\n<button formaction="gone.html">Go</button>\n<!--><a href="nope.html">y</a><!-- c -->';
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(checks(failures), ['link', 'link', 'link']);
  });

  test('checks nested template markup, CSS strings, SVG marker urls and svg image hrefs', () => {
    const tpl = '<template><!-- <img src="gone.png"> --><script>var s = \'<a href="nope.html">\';</script><img src="img/zz.png"></template>';
    const root = site({
      'guide.html': page(`<h2 id="start">Start</h2>\n${tpl}`),
      'styles.css': '.x { content: "/*"; } .y { background: url(img/c.png); } /* */\n',
      'img/d.svg': '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><path marker-end="url(missing.svg#arrow)"/><path fill="url(#g)"/><path marker-end="url(#gone)"/><image href="index"/></svg>',
    });
    const messages = checkDocs(root).map((f) => `${f.check} ${f.message}`);
    assert.equal(messages.length, 5, messages.join('\n'));
    assert.equal(messages.filter((m) => m.startsWith('asset')).length, 4, messages.join('\n'));
    assert.ok(messages.some((m) => m.startsWith('anchor') && m.includes('gone')), messages.join('\n'));
  });

  test('reads a meta refresh URL with no closing quote, and flags an empty one', () => {
    assert.deepEqual(checkDocs(site({ 'old.html': `<meta http-equiv="refresh" content="0; url='guide.html">\n` })), []);
    assert.deepEqual(checks(checkDocs(site({ 'old.html': '<meta http-equiv="refresh" content="0; url=">\n' }))), ['link']);
    assert.deepEqual(checkDocs(site({ 'old.html': '<meta http-equiv="refresh" content="30">\n' })), []);
  });

  test('resolves "." and ".." to the folder index.html', () => {
    const root = site({
      'sub/x/p.html': page('<a href="..">Up</a> <a href=".">Here</a> <a href="../..">Root</a>', '../../styles.css'),
      'sub/index.html': page('<h2 id="s">Sub</h2>', '../styles.css'),
    });
    const failures = checkDocs(root);
    assert.deepEqual(failures.map((f) => f.message), ['"." not found (looked for sub/x/index.html)']);
  });

  test('checks #id fragments in svg files and on upper-case page extensions', () => {
    const root = site({
      'img/s.svg': '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="ok"/><use href="#ok"/><use href="#gone"/></svg>',
      'B.HTML': page('<h2 id="b">B</h2>'),
      'guide.html': page('<h2 id="start">Start</h2>\n<a href="B.HTML#b">B</a> <a href="B.HTML#nope">N</a> <img src="img/s.svg#nope2" alt="">'),
    });
    const failures = checkDocs(root);
    assert.deepEqual(failures.map((f) => `${f.file} ${f.check} ${f.message.match(/no id="([^"]+)"/)?.[1]}`), [
      'guide.html anchor nope',
      'guide.html anchor nope2',
      'img/s.svg anchor gone',
    ]);
  });

  test('flags a base href, which the checker does not model', () => {
    const root = site({ 'guide.html': page('<base href="sub/">\n<h2 id="start">Start</h2>') });
    assert.deepEqual(checks(checkDocs(root)), ['link']);
  });

  test('follows symlinked files', { skip: process.platform === 'win32' }, () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="alias.html#start">A</a>') });
    symlinkSync(join(root, 'guide.html'), join(root, 'alias.html'));
    // The alias is a copy with another page's address, so only its 'domain' checks fail.
    assert.deepEqual(checkDocs(root).filter((f) => f.check !== 'domain'), []);
  });

  test('follows a symlinked folder without hiding the real one, and stays inside the root', { skip: process.platform === 'win32' }, () => {
    const root = site({ 'v2/index.html': page('<h2 id="x">V2</h2>', '../styles.css'), 'guide.html': page('<h2 id="start">Start</h2>\n<a href="v2/index.html#x">A</a> <a href="latest/#x">B</a>') });
    symlinkSync(join(root, 'v2'), join(root, 'latest'));
    symlinkSync(tmpdir(), join(root, 'outside'));
    symlinkSync(root, join(root, 'loop'));
    const failures = checkDocs(root);
    assert.deepEqual(failures.filter((f) => f.check !== 'domain'), []);
    assert.ok(failures.every((f) => `${f.file} ${f.message}`.includes('latest/')));
  });

  test('flags a missing stylesheet, an empty stylesheet href and an empty image src', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img src="" alt="Empty">\n<a href="">Self</a>', 'print.css') });
    assert.deepEqual(checks(checkDocs(root)), ['asset', 'asset']);
    const empty = site({ 'guide.html': page('<h2 id="start">Start</h2>', '') });
    assert.deepEqual(checks(checkDocs(empty)), ['asset']);
  });

  test('ignores tabs and newlines inside a URL, as browsers do', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="index\n.html">A</a>') });
    assert.deepEqual(checkDocs(root), []);
  });

  test('requires og:image and twitter:image to be files on this site', () => {
    for (const attr of ['property="og:image"', 'name="twitter:image"']) {
      const image = (url) => site({ 'guide.html': page(`<h2 id="start">Start</h2>\n<meta ${attr} content="${url}">`) });
      assert.deepEqual(checkDocs(image('https://docs.punk.fun/img/a.png')), []);
      assert.deepEqual(checks(checkDocs(image('https://docs.punk.fun/img/gone.png'))), ['asset']);
      for (const url of ['https://doc.punk.fun/img/a.png', 'https://cdn.example.com/card.png', 'img/a.png']) {
        assert.deepEqual(checks(checkDocs(image(url))), ['domain'], url);
      }
    }
  });

  test('checks .htm pages', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<a href="old.htm#x">Old</a>'),
      'old.htm': page('<h2 id="x">Old</h2>\n<a href="missing.html">M</a>'),
    });
    assert.deepEqual(checks(checkDocs(root)), ['link']);
  });

  test('reports a base href once', () => {
    const root = site({ 'guide.html': page('<base href="sub/">\n<h2 id="start">Start</h2>') });
    assert.equal(checkDocs(root).length, 1);
  });

  test('ignores link-like text in other attributes, script bodies and code samples', () => {
    const body = [
      '<img src="img/a.png" alt=\'Example src="missing.png"\'>',
      '<script>const s = \' id="ghost" src="x.png"\';</script>',
      '<pre><code>&lt;a href="your-page.html"&gt;</code></pre>',
      '<a href="#ghost">Ghost</a>',
    ].join('\n');
    const failures = checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${body}`) }));
    assert.deepEqual(checks(failures), ['anchor']);
    assert.match(failures[0].message, /ghost/);
  });

  test('checks absolute URLs on the site itself as local paths', () => {
    const good = [
      '<a href="https://docs.punk.fun/guide.html#start">A</a>',
      '<a href="https://docs.punk.fun/">B</a>',
      '<meta property="og:url" content="https://docs.punk.fun/guide.html">',
      '<meta property="og:image" content="https://docs.punk.fun/img/a.png">',
    ].join('\n');
    assert.deepEqual(checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${good}`) })), []);
    const bad = [
      '<a href="https://docs.punk.fun/missing.html">A</a>',
      '<a href="https://docs.punk.fun#nope">B</a>',
      '<meta property="og:image" content="https://docs.punk.fun/img/og.png">',
    ].join('\n');
    assert.deepEqual(checks(checkDocs(site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${bad}`) }))), ['link', 'anchor', 'asset']);
  });

  test('allows #top with no matching id', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="#top">Top</a>') });
    assert.deepEqual(checkDocs(root), []);
  });

  test('passes when the fragment exists', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<a href="index.html#top">Home</a>') });
    assert.deepEqual(checkDocs(root), []);
  });
});

describe('custom domain', () => {
  const OLD = 'https://factory-labs.github.io/punkdotfun-docs/';
  const guide = (extra) => site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${extra}`) });
  const at = (failures) => failures.map((f) => `${f.file} ${f.check}`);

  test('requires a root CNAME that holds only the domain', () => {
    assert.deepEqual(checkDocs(site({ CNAME: 'docs.punk.fun' })), []);
    const bad = [null, '', 'punk.fun\n', 'https://docs.punk.fun\n', 'docs.punk.fun\nwww.punk.fun\n', '\ndocs.punk.fun\n'];
    for (const CNAME of bad) assert.deepEqual(at(checkDocs(site({ CNAME }))), ['CNAME domain'], JSON.stringify(CNAME));
  });

  test('requires a robots.txt that points to the sitemap on the domain', () => {
    const bad = [null, 'User-agent: *\nAllow: /\n', `Sitemap: ${OLD}sitemap.xml\n`, '# Sitemap: https://docs.punk.fun/sitemap.xml\n', 'Sitemap: http://docs.punk.fun/sitemap.xml\n', 'User-agent: *\nDisallow: /\nSitemap: https://docs.punk.fun/sitemap.xml\n'];
    for (const robots of bad) assert.ok(at(checkDocs(site({ 'robots.txt': robots }))).includes('robots.txt domain'), String(robots));
  });

  test('requires sitemap.xml and llms.txt to list live pages on the domain', () => {
    const all = ['index.html', 'guide.html', 'sub/index.html'].map(addressOf);
    const map = (url) => site({ 'sitemap.xml': sitemap(...all, url) });
    const ai = (url) => site({ 'llms.txt': llms(...all, url) });
    for (const [file, make] of [['sitemap.xml', map], ['llms.txt', ai]]) {
      assert.deepEqual(checkDocs(make('https://docs.punk.fun/guide.html')), []);
      assert.deepEqual(at(checkDocs(make('https://docs.punk.fun/gone.html'))), [`${file} link`]);
      for (const url of ['https://doc.punk.fun/guide.html', 'http://docs.punk.fun/guide.html', 'guide.html']) {
        assert.deepEqual(at(checkDocs(make(url))), [`${file} domain`], url);
      }
      assert.deepEqual(at(checkDocs(site({ [file]: null }))), [`${file} domain`]);
      assert.deepEqual(at(checkDocs(site({ [file]: 'empty\n' }))), all.map(() => `${file} domain`));
    }
  });

  test('requires canonical and og:url to match the address of the page, except on redirects', () => {
    for (const tag of [(u) => `<link rel="canonical" href="${u}">`, (u) => `<meta property="og:url" content="${u}">`]) {
      assert.deepEqual(checkDocs(guide(tag('https://docs.punk.fun/guide.html'))), []);
      assert.deepEqual(at(checkDocs(guide(tag('https://docs.punk.fun/gone.html')))), ['guide.html domain']);
      for (const url of ['https://docs.punk.fun/', 'guide.html', 'https://punk.fun/guide.html', 'http://docs.punk.fun/guide.html', '']) {
        assert.deepEqual(at(checkDocs(guide(tag(url)))), ['guide.html domain'], url);
      }
    }
    const old = (url) => site({ 'old.html': `<meta http-equiv="refresh" content="0; url=guide.html">\n<link rel="canonical" href="${url}">\n` });
    assert.deepEqual(checkDocs(old('https://docs.punk.fun/guide.html')), []);
    assert.deepEqual(at(checkDocs(old('https://docs.punk.fun/gone.html'))), ['old.html link']);
    const sub = (url) => site({ 'sub/index.html': page(`<link rel="canonical" href="${url}">`, '../styles.css') });
    assert.deepEqual(checkDocs(sub('https://docs.punk.fun/sub/')), []);
    assert.deepEqual(at(checkDocs(sub('https://docs.punk.fun/sub/index.html'))), ['sub/index.html domain']);
  });

  test('requires JSON-LD URLs to be on the domain, and allows the app as a "url"', () => {
    const ld = (data) => guide(`<script type="application/ld+json">\n${JSON.stringify(data, null, 2)}\n</script>${ldTag({ url: `${BASE}guide.html` })}`);
    const good = { '@context': 'https://schema.org', '@id': 'https://docs.punk.fun/guide.html#page', url: 'https://punk.fun/', logo: 'https://docs.punk.fun/img/a.png', item: 'https://docs.punk.fun/' };
    assert.deepEqual(checkDocs(ld(good)), []);
    const bad = { '@id': 'https://punk.fun/#website', url: 'https://example.com/', logo: 'https://docs.punk.fun/img/gone.png', item: 'https://docs.punk.fun/gone.html' };
    const failures = checkDocs(ld(bad));
    assert.deepEqual(checks(failures), ['domain', 'domain', 'asset', 'link']);
    assert.deepEqual(failures.map((f) => f.line), [8, 9, 10, 11]);
    assert.deepEqual(checks(checkDocs(ld({ image: ['https://doc.punk.fun/a.png'], contentUrl: 'https://docs.punk.fun/img/gone.png', sameAs: ['https://x.com/a'], license: 'https://example.com/l' }))), ['domain', 'asset']);
    assert.deepEqual(at(checkDocs(guide('<script type="application/ld+json">{ "a": 1, }</script>'))), ['guide.html domain']);
  });

  test('requires every content page in sitemap.xml and llms.txt, but no redirect', () => {
    const all = ['index.html', 'guide.html', 'sub/index.html'].map(addressOf);
    const old = '<meta http-equiv="refresh" content="0; url=guide.html">\n';
    assert.deepEqual(checkDocs(site({ 'old.html': old, 'sitemap.xml': sitemap(...all), 'llms.txt': llms(...all) })), []);
    for (const [file, make] of [['sitemap.xml', sitemap], ['llms.txt', llms]]) {
      for (const url of all) {
        const failures = checkDocs(site({ [file]: make(...all.filter((u) => u !== url)) }));
        assert.deepEqual(at(failures), [`${file} domain`], url);
        assert.ok(failures[0].message.endsWith(`does not list ${url}`), failures[0].message);
      }
      // A commented-out entry, or the same page under another address, does not count.
      const rest = all.slice(1);
      assert.deepEqual(at(checkDocs(site({ [file]: `${make(...rest)}<!-- ${make(all[0])} -->\n` }))), [`${file} domain`]);
      assert.deepEqual(at(checkDocs(site({ [file]: make(...rest, `${BASE}index.html`) }))), [`${file} domain`, `${file} domain`]);
      // Redirects and second addresses of a page stay out of the lists; other files may be in them.
      for (const url of ['old.html', 'index.html', 'guide', 'sub', 'guide.html?a=1']) {
        assert.deepEqual(at(checkDocs(site({ 'old.html': old, [file]: make(...all, BASE + url) }))), [`${file} domain`], url);
      }
      assert.deepEqual(checkDocs(site({ [file]: make(...all, `${BASE}img/a.png`) })), []);
    }
    assert.deepEqual(checkDocs(site({ 'llms.txt': llms(...all, `${BASE}guide.html#start`) })), []);
    assert.deepEqual(at(checkDocs(site({ 'sitemap.xml': sitemap(...all, `${BASE}guide.html#start`) }))), ['sitemap.xml domain']);
    // A timed reload is still a content page.
    const timer = site({ 'timer.html': '<meta http-equiv="refresh" content="30">\n', 'sitemap.xml': sitemap(...all) });
    assert.deepEqual(at(checkDocs(timer)), ['sitemap.xml domain']);
  });

  test('exempts pages that must not be indexed', () => {
    const lists = { 'sitemap.xml': sitemap(...['index.html', 'guide.html', 'sub/index.html'].map(addressOf)) };
    lists['llms.txt'] = llms(...['index.html', 'guide.html', 'sub/index.html'].map(addressOf));
    const noindex = '<meta name="robots" content="noindex, follow">\n';
    const exempt = { '404.html': 'Not found\n', 'google12ab.html': 'google-site-verification: google12ab.html\n', 'draft.html': noindex };
    assert.deepEqual(checkDocs(site({ ...lists, ...exempt })), []);
    assert.deepEqual(at(checkDocs(site({ ...lists, 'google-guide.html': 'x\n' }))), ['llms.txt domain', 'sitemap.xml domain']);
    // A listed page cannot be turned off by accident.
    assert.deepEqual(at(checkDocs(site({ ...lists, 'guide.html': page(`${noindex}<h2 id="start">Start</h2>`) }))), ['llms.txt domain', 'sitemap.xml domain']);
  });

  test('requires a canonical link on every content page', () => {
    const html = page(`<!-- <link rel="canonical" href="${BASE}guide.html"> -->`);
    const failures = checkDocs(site({ 'guide.html': html, 'index.html': page('<h1 id="top">Home</h1>') }));
    assert.deepEqual(at(failures), ['guide.html domain']);
    assert.match(failures[0].message, /no canonical link/);
  });

  test('requires JSON-LD that parses and has the address of the page as its "url"', () => {
    const own = { '@type': 'TechArticle', url: `${BASE}guide.html`, isPartOf: { '@type': 'WebSite', url: BASE } };
    for (const data of [own, [own], { '@graph': [own, { '@type': 'BreadcrumbList' }] }]) assert.deepEqual(checkDocs(guide(ldTag(data))), []);
    const wrong = [{ ...own, url: BASE }, { ...own, url: 'https://punk.fun/' }, { ...own, url: undefined }, { url: BASE, mentions: own }, null, 'x'];
    for (const data of wrong) {
      const failures = checkDocs(guide(ldTag(data)));
      assert.deepEqual(at(failures), ['guide.html domain'], JSON.stringify(data));
      assert.match(failures[0].message, /no JSON-LD item has this page's address/);
    }
    const comma = checkDocs(guide(ldTag(own).replace('}</script>', ',}</script>')));
    assert.deepEqual(at(comma), ['guide.html domain']);
    assert.match(comma[0].message, /does not parse/);
    assert.deepEqual(at(checkDocs(guide(`<!-- ${ldTag(own)} -->`))), ['guide.html domain']);
  });

  test('reads JSON-LD only from live script tags', () => {
    const own = ldTag({ url: `${BASE}guide.html` });
    const bad = ldTag({ url: `${BASE}gone.html` });
    // A "<!--" in a script string does not hide the block after it.
    assert.deepEqual(at(checkDocs(guide(`<script>var s = "<!--";</script>\n${own}${bad}\n<!-- c -->`))), ['guide.html link']);
    assert.deepEqual(checkDocs(guide(`${own}\n<textarea>${bad}</textarea>\n<!-- ${bad} -->\n<script>var s = '${bad.replace('</script>', '')}';</script>`)), []);
    assert.deepEqual(at(checkDocs(guide(`<textarea>${own}</textarea>`))), ['guide.html domain']);
  });

  test('refuses a page address where an image file is needed', () => {
    const own = ldTag({ url: `${BASE}guide.html` });
    for (const url of [BASE, `${BASE}guide`, `${BASE}guide.html`, `${BASE}sub`, `${BASE}sub/`]) {
      for (const prop of ['og:image', 'twitter:image']) assert.deepEqual(at(checkDocs(guide(`<meta property="${prop}" content="${url}">`))), ['guide.html asset'], url);
      for (const data of [{ logo: url }, { image: [url] }, { contentUrl: url }, { logo: { '@type': 'ImageObject', url } }]) {
        assert.deepEqual(at(checkDocs(guide(own + ldTag(data)))), ['guide.html asset'], JSON.stringify(data));
      }
    }
    assert.deepEqual(checkDocs(guide(own + ldTag({ logo: { url: `${BASE}img/a.png` }, item: `${BASE}guide` }))), []);
  });

  test('flags a malformed path on the site, which is not an external URL', () => {
    for (const path of ['//gone.html', 'foo:bar', '/guide.html']) {
      assert.deepEqual(at(checkDocs(guide(`<a href="${BASE}${path}">A</a>`))), ['guide.html link'], path);
    }
  });

  test('accepts a CNAME with a Windows line ending', () => {
    assert.deepEqual(checkDocs(site({ CNAME: 'docs.punk.fun\r\n' })), []);
    assert.deepEqual(at(checkDocs(site({ CNAME: 'docs.punk.fun\r\n\r\n' }))), ['CNAME domain']);
  });

  test('reads llms.txt links that have a title, spaces or angle brackets', () => {
    const all = ['index.html', 'guide.html', 'sub/index.html'].map(addressOf);
    const forms = [(u) => `[X](${u} "Title")`, (u) => `[X](${u} 'Title')`, (u) => `[X]( ${u} )`, (u) => `[X](<${u}>)`, (u) => `[X](<${u}> "Title (x)")`];
    for (const form of forms) {
      assert.deepEqual(checkDocs(site({ 'llms.txt': all.map(form).join('\n') })), [], form('u'));
      const failures = checkDocs(site({ 'llms.txt': `${llms(...all)}${form(`${BASE}gone.html`)}\n` }));
      assert.deepEqual(at(failures), ['llms.txt link'], form('u'));
    }
  });

  test('flags the old GitHub address anywhere in site files, but not sibling projects', () => {
    const root = site({
      'guide.html': page(`<h2 id="start">Start</h2>\n<a href="${OLD}guide.html">A</a>\n<!-- ${OLD.toUpperCase()} -->`),
      'README.md': `See ${OLD.slice(8, -1)}.\n`,
      'app.js': `const u = "${OLD.replaceAll('/', '\\/')}";\n`,
      'styles.css': `/* ${OLD} */\n`,
      'sub/index.html': page('<a href="https://factory-labs.github.io/other-project/">B</a>', '../styles.css'),
    });
    assert.deepEqual(at(checkDocs(root)), ['app.js domain', 'guide.html domain', 'guide.html domain', 'README.md domain', 'styles.css domain']);
  });

  test('refuses other forms and near misses of the domain in links', () => {
    const urls = ['http://docs.punk.fun/guide.html', '//docs.punk.fun/guide.html', 'https://docs.punk.fun:443/guide.html', 'https://doc.punk.fun/guide.html', 'https://factory-labs.github.io/guide.html', 'https://factory-labs.github.io/punkdotfun-doc/guide.html', 'https://factory-labs.github.io/img/a.png'];
    const failures = checkDocs(guide(urls.map((u) => `<a href="${u}">x</a>`).join('\n')));
    assert.deepEqual(failures.map((f) => f.message.split('"')[1]), urls);
    assert.deepEqual(checkDocs(guide('<a href="https://status.punk.fun/">A</a> <a href="https://punk.fun/create">B</a>')), []);
  });
});

describe('local assets', () => {
  test('flags a missing image src', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img src="img/missing.webp" alt="">') });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });

  test('flags a missing srcset candidate, image and CSS url()', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<img src="img/a.png" srcset="img/a.png 1x, img/gone.png 2x" alt="">'),
      'img/b.png': null,
      'styles.css': 'body { background: url(img/nope.svg); }\n',
    });
    const messages = checkDocs(root).map((f) => `${f.check} ${f.message}`);
    assert.equal(messages.length, 3, messages.join('\n'));
    assert.ok(messages.every((m) => m.startsWith('asset')));
    assert.ok(messages.some((m) => m.includes('img/gone.png')));
    assert.ok(messages.some((m) => m.includes('img/b.png')));
    assert.ok(messages.some((m) => m.includes('img/nope.svg')));
  });

  test('flags a missing url() in a style block and a style attribute', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<style>body { background: url(img/x.png); }</style>\n<div style="background: url(\'img/y.png\')"></div>'),
    });
    assert.deepEqual(checks(checkDocs(root)), ['asset', 'asset']);
  });

  test('decodes &quot; in style attributes and skips data: srcset candidates', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<div style="background:url(&quot;img/a.png&quot;)"></div>\n<img src="img/a.png" srcset="img/a.png 1x, data:image/png;base64,AAAA 2x" alt="">'),
    });
    assert.deepEqual(checkDocs(root), []);
    const broken = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<img src="img/a.png" srcset="data:image/png;base64,AAAA 1x, img/missing.png 2x" alt="">'),
    });
    const failures = checkDocs(broken);
    assert.deepEqual(checks(failures), ['asset']);
    assert.match(failures[0].message, /img\/missing\.png/);
  });

  test('flags a missing @import in string form', () => {
    const root = site({ 'styles.css': '@import "print.css";\n' });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });

  test('checks xlink:href and decodes entities in srcset', () => {
    const root = site({
      'guide.html': page('<h2 id="start">Start</h2>\n<img src="img/a.png" srcset="img/a.png&#32;1x, img/b.png 2x" alt="">\n<svg><use xlink:href="img/sprite.svg#i"></use></svg>'),
    });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['asset']);
    assert.match(failures[0].message, /sprite\.svg/);
  });

  test('reports url() in a style attribute at its real column', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<div style="a:url(&quot;img/a.png&quot;);b:url(&quot;img/zz.png&quot;)"></div>') });
    const [failure] = checkDocs(root);
    assert.equal(failure.col, '<div style="a:url(&quot;img/a.png&quot;);b:'.length + 1);
  });

  test('does not resolve an extensionless asset to a page', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img src="index" alt="">') });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });

  test('decodes entities only in style attributes, not in CSS files', () => {
    const root = site({
      'img/a&amp;b.png': 'png',
      'styles.css': 'a { background: url(img/a&amp;b.png); }\n',
      'guide.html': page('<h2 id="start">Start</h2>\n<div style="background:url(&quot;img/missing image.png&quot;)"></div>\n<div style="background:url(&#34;img/gone image.png&#34;)"></div>'),
    });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['asset', 'asset']);
    assert.match(failures[0].message, /missing image\.png/);
  });

  test('allows url(#id) references and flags an empty url()', () => {
    const root = site({
      'img/g.svg': '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{fill:url(#grad)}</style><defs><linearGradient id="grad"/></defs></svg>',
      'styles.css': '.b { fill: url(#g); }\n.c { background: url(); }\n@import"gone.css";\n',
      'guide.html': page('<h2 id="start">Start</h2>\n<div style="background:url(&apos;img/a.png&apos;)"></div>'),
    });
    assert.deepEqual(checks(checkDocs(root)), ['asset', 'asset']);
  });

  test('ignores url() text inside CSS strings and checks image-set() strings', () => {
    const root = site({ 'styles.css': '.a::after { content: "url(nope.png)"; }\n.b { background: image-set("img/a.png" 1x, "img/gone.webp" 2x); }\n' });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['asset']);
    assert.match(failures[0].message, /gone\.webp/);
  });

  test('checks quoted image-set() candidates that follow a url() candidate', () => {
    const root = site({ 'styles.css': '.b { background: image-set(url(img/a.png) 1x, "missing.png" 2x, url("img/b.png") 3x, \'gone.webp\' 4x); }\n' });
    const failures = checkDocs(root);
    assert.deepEqual(failures.map((f) => f.message.split('"')[1]), ['missing.png', 'gone.webp']);
  });

  test('survives an out-of-range CSS escape', () => {
    const root = site({ 'styles.css': 'a { background: url("\\110000.png"); }\n' });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });

  test('resolves CSS escapes in an unquoted url()', () => {
    const root = site({ 'styles.css': 'body { background: url(img/missing\\ file.png); }\na { background: url(img/a\\.png); }\n' });
    const failures = checkDocs(root);
    assert.deepEqual(checks(failures), ['asset']);
    assert.match(failures[0].message, /img\/missing file\.png/);
  });

  test('matches file names case-sensitively, as GitHub Pages does', () => {
    const root = site({ 'guide.html': page('<h2 id="start">Start</h2>\n<img src="img/A.png" alt="">') });
    assert.deepEqual(checks(checkDocs(root)), ['asset']);
  });
});

describe('dashes', () => {
  // Built from parts, so this file never holds an escape sequence itself.
  const BS = '\\';

  test('flags every CSS and JS escape form of an em or en dash with file:line:col', () => {
    const root = site({
      'styles.css': `a::after { content: '${BS}2013'; }\nb::after { content: "${BS}2014 "; }\nc::after { content: '${BS}002013'; }\n`,
      'app.js': `x = '${BS}u2013';\ny = "${BS}u2014";\nz = \`${BS}u{2013}\`;\nw = '${BS}u{002014}';\n`,
      'data.json': `{ "a": "${BS}u2014" }\n`,
      'guide.html': page(`<h2 id="start">Start</h2>\n<div style="--x: '${BS}2014'"></div>`),
    });
    const got = checkDocs(root).map((f) => `${f.file}:${f.line}:${f.col} ${f.message.split(' "')[0]}`);
    assert.deepEqual(got, [
      'app.js:1:6 en dash escape',
      'app.js:2:6 em dash escape',
      'app.js:3:6 en dash escape',
      'app.js:4:6 em dash escape',
      'data.json:1:9 em dash escape',
      'guide.html:6:19 em dash escape',
      'styles.css:1:22 en dash escape',
      'styles.css:2:22 em dash escape',
      'styles.css:3:22 en dash escape',
    ]);
  });

  test('reads 6-digit CSS escapes and ignores escaped backslashes', () => {
    const root = site({
      'styles.css': `a::after { content: "${BS}002014a"; }\nb::after { content: "${BS}${BS}2014"; }\n`,
      'app.js': `x = "${BS}${BS}u2014";\ny = "${BS}${BS}${BS}u2013";\n`,
    });
    const got = checkDocs(root).map((f) => `${f.file}:${f.line}:${f.col} ${f.message.split(' "')[0]}`);
    assert.deepEqual(got, ['app.js:2:8 en dash escape', 'styles.css:1:22 em dash escape']);
  });

  test('allows the minus sign, longer hex escapes and escapes outside site files', () => {
    const root = site({
      'styles.css': `a::after { content: '${BS}2212'; }\nb::after { content: '${BS}20134'; }\n`,
      'tool.mjs': `const re = /${BS}u2013/;\n`,
      'README.md': `Write ${BS}u2014 in code samples.\n`,
    });
    assert.deepEqual(checkDocs(root), []);
  });

  test('flags raw and entity em and en dashes in html, css and md', () => {
    const root = site({
      'guide.html': page(`<h2 id="start">Start ${EM} here</h2>\n<p>A ${E('mdash;')} B ${E('#8212;')} C ${E('#x2014;')} D</p>\n<p>1${EN}2 ${E('ndash;')} ${E('#8211;')} ${E('#x2013;')}</p>`),
      'styles.css': `/* brand ${EM} green */\nbody { color: red; }\n`,
      'README.md': `# Docs\n\nOne ${EN} two.\n`,
    });
    const failures = checkDocs(root).filter((f) => f.check === 'dash');
    assert.equal(failures.length, 10);
    assert.equal(failures.filter((f) => f.message.startsWith('em dash')).length, 5);
    const readme = failures.find((f) => f.file === 'README.md');
    assert.deepEqual([readme.line, readme.col], [3, 5]);
  });

  test('flags entities with no semicolon and dashes in svg and js', () => {
    const root = site({
      'guide.html': page(`<h2 id="start">Start</h2>\n<p>A ${E('#8212')} B ${E('#x2013')} C</p>`),
      'img/d.svg': `<svg><text>Sale ${EM} sold out</text></svg>`,
      'app.js': `// menu ${EN} toggle\n`,
    });
    assert.deepEqual(checks(checkDocs(root)), ['dash', 'dash', 'dash', 'dash']);
  });

  test('flags the Windows-1252 dash references', () => {
    const root = site({ 'README.md': `# A ${E('#151;')} B ${E('#150;')} C ${E('#x97;')} D ${E('#x96;')}\n` });
    assert.deepEqual(checkDocs(root).map((f) => f.message.slice(0, 7)), ['em dash', 'en dash', 'em dash', 'en dash']);
  });

  test('the CLI exits 1 and prints file:line:col', () => {
    const root = site({ 'README.md': `# Docs ${EM} draft\n` });
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /^README\.md:1:8: \[dash\] em dash/m);
    assert.match(run.stdout, /1 problem\(s\) found/);
  });
});

describe('brand spelling', () => {
  test('flags the dotless brand name in any case and spacing', () => {
    const root = site({
      'guide.html': page(`<h2 id="start">Welcome to ${DOTLESS.toUpperCase()}</h2>`),
      'styles.css': `/* ${DOTLESS} theme */\n`,
      'README.md': `# ${SPACED} docs\n\nAlso ${HYPHENED}.\n`,
      'index.html': page(`<p>Welcome to ${SPACED.replace(' ', '\n    ')} and ${HYPHENED.replace('-', '&nbsp;')}</p>`),
      'about.html': page(`<p>${SPACED.replace(' ', '&#32;')}</p>`),
    });
    const failures = checkDocs(root);
    assert.equal(failures.length, 7);
    assert.ok(failures.every((f) => f.check === 'brand'));
    const entity = site({ 'README.md': `# ${HYPHENED.replace('-', '&#45;')} and ${HYPHENED.replace('-', '&shy;')} and ${SPACED.replace(' ', '&nbsp; ')} and ${HYPHENED.replace('-', '- ')}\n` });
    assert.deepEqual(checks(checkDocs(entity)), ['brand', 'brand', 'brand', 'brand']);
  });

  test('does not join words across tags or a spaced hyphen', () => {
    const labels = '<span class="pill">Punk</span> <span class="pill">Fun</span>\n<table><tr><td>Punk</td></tr>\n<tr><td>Fun</td></tr></table>\n<p>Launch on ' + ['Punk', 'fun'].join(' - ') + ' comes later.</p>';
    const root = site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${labels}`) });
    assert.deepEqual(checkDocs(root), []);
  });

  test('skips external URLs, where a handle cannot be respelled', () => {
    const links = [
      `<a href="https://x.com/${DOTLESS}">X</a>`,
      `<a href="mailto:hi@${DOTLESS}.com">Mail</a>`,
      `<a href="//x.com/${DOTLESS}">Y</a>`,
      `<p>Follow x.com/${DOTLESS} or @${DOTLESS}.</p>`,
    ].join('\n');
    const root = site({ 'guide.html': page(`<h2 id="start">Start</h2>\n${links}`) });
    assert.deepEqual(checkDocs(root), []);
  });

  test('allows punk.fun, punkdotfun and words that only start with fun', () => {
    const root = site({ 'README.md': '# punk.fun docs\n\nRepo: punkdotfun-docs. A punk fundraiser.\n' });
    assert.deepEqual(checkDocs(root), []);
  });
});
