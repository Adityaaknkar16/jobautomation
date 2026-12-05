import { normalizeApiBaseUrl } from './shared/atsExtractors.js';

const form = document.getElementById('optionsForm');
const apiBaseInput = document.getElementById('apiBaseUrl');
const tokenInput = document.getElementById('extensionToken');
const tokenHint = document.getElementById('tokenHint');
const autoOverlayInput = document.getElementById('autoOverlay');
const toggleRevealBtn = document.getElementById('toggleRevealBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const saveBtn = document.getElementById('saveBtn');
const statusBox = document.getElementById('statusBox');

function showStatus(kind, text) {
  statusBox.className = `alert ${kind === 'ok' ? 'alert-ok' : 'alert-err'}`;
  statusBox.textContent = text;
}

toggleRevealBtn.addEventListener('click', () => {
  const isPass = tokenInput.type === 'password';
  tokenInput.type = isPass ? 'text' : 'password';
  toggleRevealBtn.textContent = isPass ? 'Hide' : 'Show';
});

async function loadExisting() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  if (res?.ok) {
    apiBaseInput.value = res.apiBaseUrl || 'http://localhost:5000';
    autoOverlayInput.checked = Boolean(res.autoOverlay);
    tokenHint.textContent = res.hasToken
      ? 'A token is currently saved locally. Leave blank to keep it, or paste a new token to replace it.'
      : 'No token stored yet. Generate one in JobPilot → Security & Privacy.';
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  saveBtn.disabled = true;
  statusBox.className = 'alert hidden';

  try {
    const cleanBase = normalizeApiBaseUrl(apiBaseInput.value);
    const originPattern = `${new URL(cleanBase).origin}/*`;

    if (chrome.permissions?.request && !cleanBase.startsWith('http://localhost:5000') && !cleanBase.startsWith('http://127.0.0.1:5000')) {
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        throw new Error('Permission to access your configured API host was denied.');
      }
    }

    const saveRes = await chrome.runtime.sendMessage({
      type: 'SAVE_CONFIG',
      apiBaseUrl: cleanBase,
      extensionToken: tokenInput.value,
      autoOverlay: autoOverlayInput.checked,
    });

    if (!saveRes?.ok) {
      throw new Error(saveRes?.error || 'Could not save settings.');
    }

    tokenInput.value = '';
    const check = await chrome.runtime.sendMessage({ type: 'CHECK_STATUS' });
    if (!check?.ok) {
      throw new Error(check?.error || 'Connection test failed.');
    }

    const { user, scopes, tokenName } = check.data;
    showStatus(
      'ok',
      `Connected as ${user?.name || 'User'} via "${tokenName}" (scopes: ${(scopes || []).join(', ')}).`
    );
    await loadExisting();
  } catch (err) {
    showStatus('err', err.message || 'Verification failed.');
  } finally {
    saveBtn.disabled = false;
  }
});

disconnectBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'CLEAR_TOKEN' });
  tokenInput.value = '';
  showStatus('ok', 'Extension token removed from local Chrome storage.');
  await loadExisting();
});

loadExisting();
