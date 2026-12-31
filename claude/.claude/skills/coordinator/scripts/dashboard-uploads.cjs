'use strict';

// Files the user sends to an agent from the dashboard. They are saved in the private ledger folder of
// that task (or coordinator), and only their place is typed into the agent's prompt.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ActionError } = require('./dashboard-actions.cjs');

const MB = 1024 * 1024;
const MAX_FILE_BYTES = 20 * MB;
const MAX_FILES = 5;
const MAX_WAITING = 10;
const MAX_NAME_CHARS = 80;
const KEEP_DAYS = 30;
const DAY_MS = 86400000;
// An upload whose message never came. Five large files over a slow phone connection must fit in it.
const WAIT_MS = 30 * 60000;
const SNIFF_BYTES = 16;
const FOLDER = 'uploads';

const startsWith = (...signatures) => (head) => signatures.some((s) => head.subarray(0, s.length).equals(Buffer.from(s, 'latin1')));
const isWebp = (head) => head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP';
const isImage = (head) => startsWith('\x89PNG\r\n\x1a\n', '\xff\xd8\xff', 'GIF8')(head) || isWebp(head);
const isOldOffice = startsWith('\xd0\xcf\x11\xe0');
const isNewOffice = startsWith('PK\x03\x04');
const anything = () => true;
// A file that lies about its type is refused: a broken image can block an agent's whole conversation.
const TYPES = {
  png: isImage, jpg: isImage, jpeg: isImage, gif: isImage, webp: isImage,
  pdf: startsWith('%PDF-'),
  xlsx: isNewOffice, docx: isNewOffice, xls: isOldOffice, doc: isOldOffice,
  csv: anything, tsv: anything, txt: anything, log: anything, md: anything, json: anything,
};
const ACCEPT = Object.keys(TYPES).map((type) => `.${type}`).join(',');

const safeName = (name) => {
  const last = String(name || '').split(/[\\/]/).pop();
  const dot = last.lastIndexOf('.');
  const type = last.slice(dot + 1).toLowerCase();
  if (dot < 1 || !Object.hasOwn(TYPES, type)) throw new ActionError('This file type is not accepted. Send an image, PDF, CSV, Excel, Word, text, log or JSON file.');
  const base = last
    .slice(0, dot)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, MAX_NAME_CHARS - type.length - 1);
  return `${base || 'file'}.${type}`;
};

const SAVED_NAME = /^\d{8}-\d{6}-[0-9a-f]{6}-(.+)$/;
const PENDING_NAME = /^\.pending-[0-9a-f]{32}$/;
const savedName = (name, now) => `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${crypto.randomBytes(3).toString('hex')}-${name}`;

const attachmentNote = (files) => `[attached files: ${files.join(' | ')}]`;
const NOTE = /(?:^|\s)\[attached files: ([^\n]+)\]$/;
// For the page: the names only, because the folder is nobody's business there.
const splitAttachments = (text) => {
  const found = text.match(NOTE);
  const names = found ? found[1].split(' | ').map((file) => (path.basename(file).match(SAVED_NAME) || [])[1]) : [];
  return names.length && names.every(Boolean) ? { text: text.slice(0, found.index).trim(), files: names } : { text, files: [] };
};

const folderOf = ({ stateDir, id }) => (id ? path.join(stateDir, 'tasks', id, FOLDER) : path.join(stateDir, FOLDER));
const openFolder = (target) => {
  const dir = folderOf(target);
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new ActionError('The folder for files is not a real folder; nothing was saved.');
  return dir;
};

// Reads the request to its end even when the file is too large, so the browser gets the answer.
const receive = async (req, file) => {
  const out = await fs.promises.open(file, 'wx', 0o600);
  let size = 0;
  let head = Buffer.alloc(0);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (head.length < SNIFF_BYTES) head = Buffer.concat([head, chunk.subarray(0, SNIFF_BYTES)]);
      if (size <= MAX_FILE_BYTES) await out.writeFile(chunk);
    }
  } finally {
    await out.close();
  }
  return { size, head };
};

const refusalOf = (name, { size, head }) => {
  if (!size) return 'The file is empty.';
  if (size > MAX_FILE_BYTES) return `The file is larger than ${MAX_FILE_BYTES / MB} MB.`;
  const type = path.extname(name).slice(1);
  return TYPES[type](head) ? null : `This is not a real ${type.toUpperCase()} file.`;
};

const createUploads = ({ now = Date.now } = {}) => {
  let waiting = new Map();
  let receiving = 0;
  const drop = (id) => {
    const upload = waiting.get(id);
    waiting = new Map([...waiting].filter(([key]) => key !== id));
    if (upload) fs.rmSync(upload.file, { force: true });
  };
  const dropExpired = () => [...waiting].filter(([, u]) => now() - u.at > WAIT_MS).forEach(([id]) => drop(id));

  // Keeps one file aside until the message that names it. target = { key, stateDir, id }.
  const save = async (req, target, rawName) => {
    const name = safeName(rawName);
    dropExpired();
    if (waiting.size + receiving >= MAX_WAITING) throw new ActionError('Too many files are waiting to be sent; try again in a few minutes.');
    receiving += 1;
    const id = crypto.randomBytes(16).toString('hex');
    let file = null;
    try {
      file = path.join(openFolder(target), `.pending-${id}`);
      const refusal = refusalOf(name, await receive(req, file));
      if (refusal) throw new ActionError(refusal);
      waiting = new Map([...waiting, [id, { file, name, key: target.key, at: now() }]]);
      return { upload: id, name };
    } catch (err) {
      if (file) fs.rmSync(file, { force: true });
      throw err;
    } finally {
      receiving -= 1;
    }
  };

  // Gives the files of one message their final names and calls send with them; a message that could
  // not be sent leaves no file behind.
  const sendWith = async (ids, target, send) => {
    if (ids === undefined) return send([]);
    if (!Array.isArray(ids) || ids.length > MAX_FILES || new Set(ids).size !== ids.length) throw new ActionError(`Send up to ${MAX_FILES} files with one message.`);
    dropExpired();
    const uploads = ids.map((id) => waiting.get(id));
    if (uploads.some((u) => !u || u.key !== target.key)) throw new ActionError('A file is not here any more; send the message again.');
    waiting = new Map([...waiting].filter(([id]) => !ids.includes(id)));
    const files = uploads.map((u) => path.join(path.dirname(u.file), savedName(u.name, now())));
    try {
      uploads.forEach((u, i) => fs.renameSync(u.file, files[i]));
      return await send(files);
    } catch (err) {
      [...uploads.map((u) => u.file), ...files].forEach((file) => fs.rmSync(file, { force: true }));
      throw err;
    }
  };
  return { save, sendWith };
};

const entriesOf = (dir) => {
  try {
    return fs.lstatSync(dir).isDirectory() ? fs.readdirSync(dir) : [];
  } catch {
    return [];
  }
};

// Deletes only names this module gives, so anything else put in the folder by hand stays.
const sweepUploads = (stateDirs, now = Date.now()) => {
  const folders = stateDirs.flatMap((stateDir) => [folderOf({ stateDir }), ...entriesOf(path.join(stateDir, 'tasks')).map((id) => folderOf({ stateDir, id }))]);
  for (const dir of folders) {
    for (const name of entriesOf(dir)) {
      const keepMs = SAVED_NAME.test(name) ? KEEP_DAYS * DAY_MS : PENDING_NAME.test(name) ? WAIT_MS : Infinity;
      try {
        if (now - fs.lstatSync(path.join(dir, name)).mtimeMs > keepMs) fs.unlinkSync(path.join(dir, name));
      } catch (err) {
        console.error('[dashboard] deleting an old sent file failed:', err.code || err.name);
      }
    }
  }
};

module.exports = { ACCEPT, DAY_MS, KEEP_DAYS, MAX_FILES, MAX_FILE_BYTES, attachmentNote, createUploads, safeName, splitAttachments, sweepUploads };
