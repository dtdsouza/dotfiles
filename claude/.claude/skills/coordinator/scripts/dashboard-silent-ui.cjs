// The bell in the sidebar's header: switches silent mode, and follows it when another screen does.
const silentButtonHtml = (on) =>
  `<button class="themebtn silentbtn" type="button" role="switch" aria-checked="${Boolean(on)}" aria-label="Silent mode" title="Silent mode: stop the sound alerts" data-silent-toggle><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/><path class="slash" d="M4 3l16 18"/></svg><span>Silent</span></button>`;

const silentCss = `
.shead b{flex:1}.silentbtn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:600 12px var(--body)}.silentbtn span,.silentbtn .slash{display:none}
.silentbtn[aria-checked=true]{width:auto;padding:0 10px;color:var(--amber);background:var(--soft)}.silentbtn[aria-checked=true] span,.silentbtn[aria-checked=true] .slash{display:inline}.silentbtn:disabled{opacity:.5}
@media (max-width:640px){.shead .themebtn{min-width:44px;height:44px}}
`;

const silentScript = `
const silentButton = document.querySelector('[data-silent-toggle]');
function paintSilent(on) { if (typeof on === 'boolean') silentButton.setAttribute('aria-checked', String(on)); }
silentButton.addEventListener('click', () => {
  const on = silentButton.getAttribute('aria-checked') !== 'true';
  run(silentButton, '/api/silent', { on }, () => paintSilent(on));
});
`;

module.exports = { silentButtonHtml, silentCss, silentScript };
