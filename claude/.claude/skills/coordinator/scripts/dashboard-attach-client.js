// Browser code, inlined before the chat script: the files waiting in a chat's message box. They stay
// in the browser until Send, and stay in the box when sending fails.
const ATTACH_HTML = '<div class="chips" hidden></div><button class="attach" type="button" aria-label="Add files" title="Add files">+</button><input type="file" multiple hidden accept="' + ATTACH.accept + '">';
const waitingFiles = new WeakMap();
const filesOf = (form) => waitingFiles.get(form) || [];
const sizeText = (bytes) => (bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB');

function setFiles(form, files) {
  const chips = form.querySelector('.chips');
  if (!chips) return;
  waitingFiles.set(form, files);
  chips.innerHTML = files.map((f, i) => '<span class="fchip"><b>' + esc(f.name) + '</b><small>' + sizeText(f.size) + '</small><button type="button" data-unattach="' + i + '" aria-label="Remove ' + esc(f.name) + '">×</button></span>').join('');
  chips.hidden = !files.length;
}

// Which of the new files fit, and what to tell the user about the others.
function pickFiles(current, added, { accept, maxFiles, maxBytes }) {
  const types = accept.split(',');
  const right = added.filter((f) => types.some((type) => f.name.toLowerCase().endsWith(type)));
  const fitting = right.filter((f) => f.size <= maxBytes);
  const problem = right.length < added.length ? 'This file type is not accepted.' : fitting.length < right.length ? 'A file can have up to ' + sizeText(maxBytes) + '.'
    : current.length + fitting.length > maxFiles ? 'Up to ' + maxFiles + ' files with one message.' : '';
  return { files: [...current, ...fitting].slice(0, maxFiles), problem };
}
const isSending = (form) => form.querySelector('button[type=submit]').disabled;
function addFiles(form, added) {
  if (!added.length || isSending(form)) return;
  const { files, problem } = pickFiles(filesOf(form), added, ATTACH);
  setFiles(form, files);
  if (problem) toast(problem, false);
}

async function uploadAll(form, files, target) {
  const button = form.querySelector('button[type=submit]');
  const label = button.textContent;
  const ids = [];
  try {
    for (const [i, file] of files.entries()) {
      button.textContent = 'Sending ' + (i + 1) + '/' + files.length;
      const { upload } = await jsonAnswer(fetch('/api/upload?' + target + '&name=' + encodeURIComponent(file.name), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-Dashboard-Token': CSRF }, body: file }));
      ids.push(upload);
    }
  } finally {
    button.textContent = label;
  }
  return ids;
}

const chatForm = () => document.querySelector('.chatview:not([hidden]) form.comp');
document.addEventListener('click', (e) => {
  const form = e.target.closest('form.comp');
  if (!form) return;
  if (e.target.closest('.attach')) return form.querySelector('input[type=file]').click();
  const remove = e.target.closest('[data-unattach]');
  if (remove && !isSending(form)) setFiles(form, filesOf(form).filter((_, i) => i !== Number(remove.dataset.unattach)));
});
document.addEventListener('change', (e) => {
  if (!e.target.matches('form.comp input[type=file]')) return;
  addFiles(e.target.form, [...e.target.files]);
  // So picking the same file again still counts as a change.
  e.target.value = '';
});
document.addEventListener('paste', (e) => {
  const form = chatForm();
  const files = [...((e.clipboardData && e.clipboardData.files) || [])];
  if (!form || !files.length || document.body.classList.contains('open')) return;
  // A copied table brings a picture of itself; its text is what the user means.
  if (e.clipboardData.getData('text/plain')) return;
  e.preventDefault();
  addFiles(form, files);
});
const draggingFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const showDropping = (on) => document.querySelector('.chatview').classList.toggle('dropping', on);
document.addEventListener('dragover', (e) => {
  if (!draggingFiles(e)) return;
  // Without this a file dropped anywhere would replace the page.
  e.preventDefault();
  const inChat = !!(chatForm() && e.target.closest('.chatview'));
  e.dataTransfer.dropEffect = inChat ? 'copy' : 'none';
  showDropping(inChat);
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) showDropping(false); });
document.addEventListener('drop', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  showDropping(false);
  const form = chatForm();
  if (form && e.target.closest('.chatview')) addFiles(form, [...e.dataTransfer.files]);
});
