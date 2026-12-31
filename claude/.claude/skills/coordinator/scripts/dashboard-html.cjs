'use strict';

// Small pieces of HTML shared by the server and the page. esc and loopSwitchHtml are also inlined
// into the page as source text, so they may use nothing but each other.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const KIND_LABELS = { html: 'HTML', video: 'Video', pdf: 'PDF', image: 'Image', svg: 'Image', text: 'Text' };

// It starts off and disabled until the loop's real state is known.
const loopSwitchHtml = (l) =>
  '<button class="lswitch" type="button" role="switch" aria-checked="false" aria-label="' + esc(l.name) + '" data-loop-switch="' + esc(l.id) + '" disabled></button>';

module.exports = { KIND_LABELS, esc, loopSwitchHtml };
