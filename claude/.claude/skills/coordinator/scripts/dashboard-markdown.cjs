// The chat's small Markdown renderer. It runs in the browser (its source is inlined into the page),
// so it must stay self-contained. Everything is escaped first; only the tags written here come out.
function renderMarkdown(source) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const link = (href, label) => '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
  const words = (s) => esc(s)
    .replace(/\[([^\[\]\n]{1,300})\]\((https?:\/\/[^\s()<>&]*(?:&amp;[^\s()<>&]*)*)\)|(https?:\/\/[^\s<>&]*(?:&amp;[^\s<>&]*)*)/g, (all, label, href, bare) => {
      if (href) return link(href, label);
      const tail = (bare.match(/[.,;:!?)\]*]+$/) || [''])[0];
      const url = bare.slice(0, bare.length - tail.length);
      return link(url, url) + tail;
    })
    .replace(/\*\*([^*\n]{1,2000})\*\*/g, '<b>$1</b>');
  const inline = (s) => s.split(/(`[^`\n]+`)/).map((part, i) => (i % 2 ? '<code>' + esc(part.slice(1, -1)) + '</code>' : words(part))).join('');
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
  const row = (line, tag) => '<tr>' + cells(line).map((c) => '<' + tag + '>' + c + '</' + tag + '>').join('') + '</tr>';
  const BLOCK = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|```|\|)/;
  const lines = String(source).split('\n');
  const out = [];
  let i = 0;
  const take = (test) => { const got = []; while (i < lines.length && test(lines[i])) got.push(lines[i++]); return got; };
  const list = (tag, marker) => {
    const items = [];
    while (i < lines.length && (marker.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && !BLOCK.test(lines[i])))) {
      if (marker.test(lines[i])) items.push(lines[i].replace(marker, ''));
      else items[items.length - 1] += ' ' + lines[i].trim();
      i++;
    }
    out.push('<' + tag + '>' + items.map((t) => '<li>' + inline(t) + '</li>').join('') + '</' + tag + '>');
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) i++;
    else if (/^\s*```/.test(line)) {
      i++;
      out.push('<pre><code>' + esc(take((l) => !/^\s*```/.test(l)).join('\n')) + '</code></pre>');
      i++;
    } else if (/^#{1,6}\s/.test(line)) { out.push('<h4>' + inline(line.replace(/^#+\s+/, '')) + '</h4>'); i++; }
    else if (/^\s*[-*+]\s/.test(line)) list('ul', /^\s*[-*+]\s+/);
    else if (/^\s*\d+[.)]\s/.test(line)) list('ol', /^\s*\d+[.)]\s+/);
    else if (/^\s*\|/.test(line) && /^\s*\|[\s:|-]+$/.test(lines[i + 1] || '')) {
      const head = row(line, 'th');
      i += 2;
      out.push('<div class="tw"><table>' + head + take((l) => /^\s*\|/.test(l)).map((l) => row(l, 'td')).join('') + '</table></div>');
    } else {
      const text = [lines[i++], ...take((l) => l.trim() && !BLOCK.test(l))];
      out.push('<p>' + text.map(inline).join('<br>') + '</p>');
    }
  }
  return out.join('');
}

module.exports = { renderMarkdown };
