const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderMarkdown } = require('./dashboard-markdown.cjs');

test('renders the parts agents use', () => {
  assert.equal(renderMarkdown('One **two** `x<y`'), '<p>One <b>two</b> <code>x&lt;y</code></p>');
  assert.equal(renderMarkdown('## Title\n- a\n- b\n\n1. c'), '<h4>Title</h4><ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>');
  assert.equal(renderMarkdown('```js\nconst a = "<b>";\n\n**no**\n```'), '<pre><code>const a = &quot;&lt;b&gt;&quot;;\n\n**no**</code></pre>');
  assert.equal(renderMarkdown('| A | B |\n|---|---|\n| 1 | **2** |'), '<div class="tw"><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><b>2</b></td></tr></table></div>');
});

test('links only http and https, and never lets markup through', () => {
  assert.equal(renderMarkdown('[site](https://a.test/x?a=1&b=2)'), '<p><a href="https://a.test/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a></p>');
  assert.match(renderMarkdown('see https://a.test/x.'), /href="https:\/\/a\.test\/x"/);
  assert.doesNotMatch(renderMarkdown('[x](javascript:alert(1))'), /<a /);
  assert.doesNotMatch(renderMarkdown('<img src=x onerror=alert(1)>'), /<img/);
  assert.doesNotMatch(renderMarkdown('[x](https://a.test/"onmouseover="alert(1))'), /"onmouseover/);
});

test('long hostile input stays fast', () => {
  const started = Date.now();
  renderMarkdown('**'.repeat(20000) + '['.repeat(20000) + '`'.repeat(20001));
  assert.ok(Date.now() - started < 1000);
});
