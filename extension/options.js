/* global chrome */
const form = document.getElementById('f');
const msg = document.getElementById('msg');
const say = (text, cls) => { msg.textContent = text; msg.className = `msg ${cls || ''}`; };

chrome.storage.local.get(['webhookUrl', 'token', 'sheetUrl']).then((s) => {
  form.webhookUrl.value = s.webhookUrl || '';
  form.token.value = s.token || '';
  form.sheetUrl.value = s.sheetUrl || '';
});

function readUrl() {
  try { return new URL(form.webhookUrl.value.trim()); } catch (e) { say('That webhook URL is not valid.', 'err'); return null; }
}

// localhost is allowed by the manifest; any other server (your VPS) needs permission once.
async function ensurePermission(url) {
  if (/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return true;
  const ok = await chrome.permissions.request({ origins: [`${url.origin}/*`] });
  if (!ok) say('Permission refused: the extension cannot reach this server.', 'err');
  return ok;
}

document.getElementById('test').addEventListener('click', async () => {
  const url = readUrl();
  if (!url || !(await ensurePermission(url))) return;
  say('Testing…');
  try {
    const r = await fetch(new URL('/healthz', url), { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    say('n8n is reachable.', 'ok');
  } catch (e) {
    say('Cannot reach n8n at this address. Is it running?', 'err');
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = readUrl();
  if (!url) return;
  if (!form.token.value.trim()) { say('The token is required.', 'err'); return; }
  if (!(await ensurePermission(url))) return;
  await chrome.storage.local.set({ webhookUrl: url.toString(), token: form.token.value.trim(), sheetUrl: form.sheetUrl.value.trim() });
  say('Saved.', 'ok');
});
