const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createArtifactIndex } = require('./dashboard-files-index.cjs');
const { loadFilePolicy } = require('./dashboard-files-policy.cjs');

const world = () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-index-')));
  const add = (name) => {
    const file = path.join(home, 'workspace', 'twism', 'repo', '.claude', 'tmp', 'task-a', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    return file;
  };
  return { home, add, policy: loadFilePolicy({}, home) };
};
const names = (files) => files.map((f) => path.basename(f.real)).sort();

test('an old list is answered at once and refreshed behind it, one scan at a time', async () => {
  const { add, policy } = world();
  let now = 0;
  add('one.html');
  const index = createArtifactIndex(policy, { ttlMs: 1000, now: () => now });
  const [first, same] = await Promise.all([index.list(), index.list()]);
  assert.equal(first, same, 'both waited for one scan');
  add('two.html');
  now = 2000;
  assert.deepEqual(names(await index.list()), ['one.html']);
  await index.idle();
  assert.deepEqual(names(await index.list()), ['one.html', 'two.html']);
});

test('each folder is read once, however many roots share it', async () => {
  const { add, policy } = world();
  add('one.html');
  const read = fs.promises.readdir;
  const seen = [];
  fs.promises.readdir = (dir, ...rest) => { seen.push(dir); return read(dir, ...rest); };
  try {
    await createArtifactIndex(policy).list();
  } finally {
    fs.promises.readdir = read;
  }
  assert.ok(seen.length > 3 && new Set(seen).size === seen.length);
});

test('who owns each file is worked out once per refresh of the list', async () => {
  const { policy } = world();
  let now = 0;
  const index = createArtifactIndex(policy, { ttlMs: 1000, now: () => now });
  let built = 0;
  const build = () => { built += 1; return () => 'x'; };
  index.attribution(build);
  index.attribution(build);
  assert.equal(built, 1);
  now = 2000;
  index.attribution(build);
  assert.equal(built, 2);
});
