'use strict';

// Styles and script of the chat view: one agent's conversation, readable on the laptop and the phone.
const fs = require('fs');
const path = require('path');
const { PRIMARY_PROFILE } = require('./profiles.cjs');
const { renderMarkdown } = require('./dashboard-markdown.cjs');
const { sidebarScript } = require('./dashboard-sidebar-ui.cjs');

const CHAT_POLL_MS = 4000;
const { ACCEPT, MAX_FILES, MAX_FILE_BYTES } = require('./dashboard-uploads.cjs');
const CLIENT = fs.readFileSync(path.join(__dirname, 'dashboard-chat-client.js'), 'utf8');
const ATTACH_CLIENT = fs.readFileSync(path.join(__dirname, 'dashboard-attach-client.js'), 'utf8');

const chatScript = `
${renderMarkdown.toString()}
const CHAT = ${JSON.stringify({ pollMs: CHAT_POLL_MS, primary: PRIMARY_PROFILE })};
const ATTACH = ${JSON.stringify({ accept: ACCEPT, maxFiles: MAX_FILES, maxBytes: MAX_FILE_BYTES })};
${sidebarScript('openDrawer')}
${ATTACH_CLIENT}
${CLIENT}`;

const chatCss = `
.chatview{height:100%;display:flex;flex-direction:column;background:var(--surface)}
.chead{display:flex;align-items:center;gap:11px;padding:11px 18px;border-bottom:1px solid var(--line);flex:none}.ct{flex:1;min-width:0}.ct h2{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.facts{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;color:var(--muted);margin-top:3px}.facts a{color:var(--blue-glow);text-decoration:none}.facts a:hover{text-decoration:underline}
.chead .pill{border-color:transparent;background:var(--soft)}.pill.st-review{background:color-mix(in srgb,var(--blue-glow) 14%,transparent);color:var(--blue-glow)}.pill.st-blocked{background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--red)}.pill.st-working{background:var(--green-12);color:var(--green-ink)}
.chead .aspr{zoom:1;margin:-6px 0}body[data-view=chat] .toast,body[data-view=home] .toast{bottom:84px}.cseg{flex:none}.cseg button{padding:5px 13px;flex:none}.mini2{border:1px solid var(--line);border-radius:999px;padding:6px 13px;font:500 12px var(--body);color:var(--text);background:none;cursor:pointer;white-space:nowrap;text-decoration:none}.mini2:hover{border-color:var(--edge);color:var(--fg)}.mini2.armed{color:var(--red);border-color:var(--red)}
.backb{display:none}
.cbody{flex:1;min-height:0;overflow-y:auto}.msgs{max-width:760px;margin:0 auto;padding:24px 20px;display:flex;flex-direction:column;gap:16px;font-size:15px;line-height:1.6;overflow-wrap:anywhere}
.me{align-self:flex-end;max-width:82%;background:var(--soft);border-radius:18px 18px 5px 18px;padding:10px 15px;color:var(--fg);white-space:pre-wrap}.me.pending{opacity:.6}
.ai>*+*{margin-top:10px}.ai ul,.ai ol,.ask ul{padding-left:22px}.ai li{margin:4px 0}.ai b,.ai h4{color:var(--fg)}.ai h4{font:600 16px/1.4 var(--body)}.ai a{color:var(--blue-glow)}
.ai code{font:13px var(--mono);background:var(--soft);border-radius:5px;padding:1px 5px}.ai pre{font-size:13px;white-space:pre;overflow-x:auto}.ai pre code{background:none;padding:0}
.tw{overflow-x:auto}.tw table{border-collapse:collapse;min-width:100%;font-size:14px}.tw th,.tw td{text-align:left;vertical-align:top;padding:7px 12px 7px 4px;border-bottom:1px solid var(--line);overflow-wrap:normal}.tw th{color:var(--fg);font-weight:600}
.work{font-size:13px;color:var(--muted)}.work summary{cursor:pointer;padding:2px 0}.work ol{padding-left:26px;margin-top:6px}
.ask{border:1px solid var(--blue-glow);background:color-mix(in srgb,var(--blue-glow) 9%,transparent);border-radius:14px;padding:12px 16px;color:var(--fg)}.ask>b{font-size:13px;color:var(--blue-glow)}.ask small{color:var(--muted)}.ask.answered{border-color:var(--line);background:none}.ask.answered>b{color:var(--muted)}
.upd{display:block;border:1px solid var(--line);border-left-width:3px;border-radius:12px;padding:10px 14px;font-size:14px;color:var(--text);text-decoration:none}a.upd:hover{border-color:var(--edge)}.uh{display:block;font-size:12px;color:var(--muted)}.uh b{font-size:13.5px;color:var(--fg)}.ub{white-space:pre-wrap;display:-webkit-box;-webkit-line-clamp:8;-webkit-box-orient:vertical;overflow:hidden}
.u-question{border-left-color:var(--blue-glow)}.u-blocked{border-left-color:var(--red)}.u-done{border-left-color:#6fae1c}
.livenow{display:flex;align-items:center;gap:9px;font-size:13px;color:var(--muted)}.livenow i{width:8px;height:8px;border-radius:50%;background:#6fae1c;flex:none;animation:livenow 1.4s infinite}@keyframes livenow{50%{opacity:.25}}
.note{color:var(--muted);font-size:13px;text-align:center;padding:8px 14px}.cend{border-top:1px solid var(--line);padding:16px}.cerr{color:var(--red);font-size:13px;text-align:center;padding:6px}
.term{border:0;border-radius:0;min-height:100%;background:#10172a;color:#d7deee}
.reply.comp{width:calc(100% - 32px);max-width:760px;margin:8px auto 14px;padding:5px;border-radius:18px;background:var(--bg);flex:none;flex-wrap:wrap}.reply.comp input{font-size:14px}.reply.comp .btn{border:0;border-radius:13px;background:#2f5bff;color:#fff;padding:9px 18px}
.attach{border:0;background:none;color:var(--muted);width:36px;height:36px;border-radius:12px;font:400 24px/1 var(--body);cursor:pointer;flex:none}.attach:hover{color:var(--fg);background:var(--soft)}
.chips{flex:0 0 100%;display:flex;flex-wrap:wrap;gap:6px;padding:4px 4px 2px}.chips[hidden]{display:none}.fchip{display:inline-flex;align-items:center;gap:6px;max-width:100%;border:1px solid var(--line);border-radius:10px;padding:2px 2px 2px 10px;font-size:12.5px;background:var(--surface);color:var(--fg)}.fchip b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fchip small{color:var(--muted);white-space:nowrap}.fchip button{border:0;background:none;color:var(--muted);width:28px;height:28px;font-size:16px;cursor:pointer;flex:none}
.me .sent{display:block;width:fit-content;max-width:100%;border:1px solid var(--edge);border-radius:8px;padding:2px 9px;margin-top:6px;font-size:13px}.me .sent:first-child{margin-top:0}
body:has(.chatview:not([hidden]) form.comp) .toast{bottom:190px}
.chatview.dropping .cbody{outline:2px dashed #2f5bff;outline-offset:-10px}
@media (max-width:640px),(pointer:coarse){.attach,.fchip button{width:44px;height:44px}}
@media (max-width:640px){body[data-view=chat]{padding-bottom:0!important}body[data-view=chat] .tabbar{display:none}
body[data-view=chat] .main,.chatview{height:calc(100dvh - var(--banner,0px))}.chead{padding:8px 10px;gap:8px}.backb{display:grid;place-items:center;width:36px;height:44px;font-size:28px;color:var(--text);text-decoration:none;flex:none}
.chead .pill,.chead .desktop-only,.facts span:nth-child(n+2){display:none}.ct h2{font:600 15px/1.25 var(--body);white-space:normal;overflow-wrap:anywhere}.cseg button{padding:9px 10px;font-size:12px}.chead .mini2{padding:9px 10px}.chead .mini2[data-close],.cseg button.on{display:none}.chead .aspr{zoom:.5;margin:0}.msgs{padding:18px 15px}.reply.comp{width:calc(100% - 20px);margin:6px auto calc(10px + env(safe-area-inset-bottom))}.reply.comp input{font-size:16px}}
`;

module.exports = { chatCss, chatScript };
