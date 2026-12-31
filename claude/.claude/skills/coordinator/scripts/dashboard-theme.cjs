// Light is the default; the dark choice is remembered per browser and set before the first paint.
const THEME_KEY = 'agents.theme';

const themed = ({ light, dark }) => `:root{${light}}\n:root[data-theme=dark]{${dark}}`;

const themeHeadScript = `try{if(localStorage.getItem(${JSON.stringify(THEME_KEY)})==='dark')document.documentElement.dataset.theme='dark'}catch(_){}`;

const themeButtonHtml = '<button class="themebtn" type="button" data-theme-toggle title="Switch between light and dark" aria-label="Switch between light and dark"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg></button>';

const themeButtonCss = '.themebtn{display:inline-grid;place-items:center;width:32px;height:32px;border:0;border-radius:10px;background:none;color:var(--muted);cursor:pointer;flex:none}.themebtn:hover{background:var(--soft);color:var(--fg)}';

const themeScript = `
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-theme-toggle]')) return;
  const dark = document.documentElement.dataset.theme !== 'dark';
  if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem(${JSON.stringify(THEME_KEY)}, dark ? 'dark' : 'light'); } catch (_) {}
});
`;

module.exports = { themed, themeHeadScript, themeButtonHtml, themeButtonCss, themeScript };
