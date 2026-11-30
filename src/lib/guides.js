// Pure helpers for User Guides (no DOM, no Supabase, so they are tested in node).

/** A heading's anchor id: "Step 2: Pay the team" -> "step-2-pay-the-team". */
export function slug(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
}

/** The ## and ### headings of a markdown body, for the contents list.
 *  Headings inside ``` code blocks are skipped. Repeated names get -2, -3. */
export function toc(md) {
  const out = [];
  const seen = {};
  let fence = false;
  for (const line of String(md || '').split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const m = line.match(/^(#{2,3})\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    const text = m[2].replace(/[*_`]/g, '');
    let id = slug(text);
    seen[id] = (seen[id] || 0) + 1;
    if (seen[id] > 1) id = `${id}-${seen[id]}`;
    out.push({ level: m[1].length, text, id });
  }
  return out;
}

/** Rough reading time in minutes (200 words a minute, at least 1). */
export function readMinutes(md) {
  const words = String(md || '').replace(/[#>*_`\[\]()!-]/g, ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

/** Does a guide match a search? Every word must appear in the title, summary,
 *  body, tags or module name. */
export function matches(guide, moduleName, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [guide.title, guide.summary, guide.body, (guide.tags || []).join(' '), moduleName].join(' ').toLowerCase();
  return words.every(w => hay.includes(w));
}

/** Wrap the selected text in a textarea value; returns the new value and where
 *  the cursor should go. */
export function wrapSelection(value, start, end, before, after = before, placeholder = 'text') {
  const sel = value.slice(start, end) || placeholder;
  const next = value.slice(0, start) + before + sel + after + value.slice(end);
  return { value: next, start: start + before.length, end: start + before.length + sel.length };
}

/** Insert a block (heading, step list, tip) on its own line at the cursor. */
export function insertBlock(value, pos, block) {
  const pre = value.slice(0, pos);
  const lead = pre && !pre.endsWith('\n\n') ? (pre.endsWith('\n') ? '\n' : '\n\n') : '';
  const text = lead + block + '\n\n';
  return { value: pre + text + value.slice(pos), cursor: pos + text.length - 2 };
}

/** Turn pasted HTML (Google Docs, web pages) into markdown. Takes a parsed
 *  node tree: anything with nodeType, nodeName, childNodes, textContent and
 *  getAttribute, so it runs on a browser DOM and on a tiny fake in tests.
 *  Google Docs wraps everything in <b style="font-weight:normal">, and marks
 *  real bold with a font-weight style on a span, so both are handled. */
export function htmlToMarkdown(root) {
  const style = (n) => (n.getAttribute && n.getAttribute('style')) || '';
  const isBold = (n) => /font-weight:\s*(700|bold|[6-9]00)/.test(style(n)) || ((n.nodeName === 'B' || n.nodeName === 'STRONG') && !/font-weight:\s*normal/.test(style(n)));
  const isItalic = (n) => /font-style:\s*italic/.test(style(n)) || n.nodeName === 'I' || n.nodeName === 'EM';

  const inline = (n) => {
    if (n.nodeType === 3) return n.textContent.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const name = n.nodeName;
    if (name === 'BR') return '\n';
    if (name === 'IMG') { const src = n.getAttribute('src') || ''; return /^https?:/.test(src) ? `![](${src})` : ''; }
    let inner = [...n.childNodes].map(inline).join('');
    if (name === 'A') {
      const href = n.getAttribute('href') || '';
      return href && inner.trim() ? `[${inner.trim()}](${href})` : inner;
    }
    if (!inner.trim()) return inner;
    const lead = inner.match(/^\s*/)[0], trail = inner.match(/\s*$/)[0], core = inner.trim();
    if (isBold(n) && !/^\*\*.*\*\*$/.test(core)) inner = `${lead}**${core}**${trail}`;
    else if (isItalic(n)) inner = `${lead}_${core}_${trail}`;
    return inner;
  };

  const blocks = [];
  const walk = (n, depth = 0) => {
    if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) blocks.push(t); return; }
    if (n.nodeType !== 1) return;
    const name = n.nodeName;
    const h = name.match(/^H([1-6])$/);
    if (h) {
      const level = Math.min(Math.max(Number(h[1]), 2), 4); // a guide's title is its H1
      const t = inline(n).replace(/\*\*/g, '').trim();
      if (t) blocks.push('#'.repeat(level) + ' ' + t);
      return;
    }
    if (name === 'P' || name === 'DIV' && ![...n.childNodes].some(c => c.nodeType === 1 && /^(P|DIV|UL|OL|H[1-6]|TABLE)$/.test(c.nodeName))) {
      const t = inline(n).trim();
      if (t) blocks.push(t);
      return;
    }
    if (name === 'UL' || name === 'OL') {
      let i = 0;
      const lines = [];
      for (const li of n.childNodes) {
        if (li.nodeName !== 'LI') continue;
        i++;
        const own = [...li.childNodes].filter(c => !(c.nodeName === 'UL' || c.nodeName === 'OL')).map(inline).join('').trim();
        lines.push('   '.repeat(depth) + (name === 'OL' ? `${i}. ` : '- ') + own);
        for (const c of li.childNodes) if (c.nodeName === 'UL' || c.nodeName === 'OL') {
          const sub = [];
          const keep = blocks.length;
          walk(c, depth + 1);
          sub.push(...blocks.splice(keep));
          lines.push(...sub);
        }
      }
      blocks.push(lines.join('\n'));
      return;
    }
    if (name === 'TABLE') {
      for (const tr of n.querySelectorAll ? n.querySelectorAll('tr') : []) {
        const cells = [...tr.childNodes].filter(c => c.nodeName === 'TD' || c.nodeName === 'TH').map(c => inline(c).trim()).filter(Boolean);
        if (cells.length) blocks.push('- ' + cells.join(' · '));
      }
      return;
    }
    if (name === 'HR') { blocks.push('---'); return; }
    if (name === 'STYLE' || name === 'SCRIPT' || name === 'META' || name === 'TITLE') return;
    // Wrappers (body, Google's <b> wrapper, spans holding blocks): look inside.
    const hasBlocks = [...n.childNodes].some(c => c.nodeType === 1 && /^(P|DIV|UL|OL|H[1-6]|TABLE|HR)$/.test(c.nodeName));
    if (hasBlocks) { for (const c of n.childNodes) walk(c, depth); return; }
    const t = inline(n).trim();
    if (t) blocks.push(t);
  };
  for (const c of root.childNodes) walk(c);
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}
