import {saveFile, standaloneBuild} from './host-api.js';
import {createCarveLicense, OFFLINE_ACTIVATION_URL} from './license.js';
import {keys as publicKeys} from './n0jcg-license-public-keys.json';

const TRIAL_STORAGE_KEY = 'com.bakstaaj.carve-studio.trial-started-at.v1';
const TRIAL_DURATION_MS = 14 * 24 * 60 * 60 * 1000;
const ACCOUNT_API = 'https://api.carve-studio.app/api/v1/carve';
const ACCOUNT_EMAIL_KEY = 'carve-studio-account-email-v1';

export function initRegistration(appVersion) {
  const get = id => document.getElementById(id);
  const pageNames = ['design','tool-library','registration'];
  const tabs = [get('editor-tab'), get('tool-library-tab'), get('registration-tab')];
  const panels = tabs.map(tab => get(tab.getAttribute('aria-controls')));
  const registrationPanel = get('registration-panel');
  const form = get('registration-form'), status = get('registration-message');
  const importButton = get('import-button'), fileInput = get('file-input');
  const client = createCarveLicense({
    keys: publicKeys,
    appVersion,
    storage: {
      getItem: key => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
    },
  });
  let registered = false;
  let trialStartedAt = 0;
  let account = null;
  let accountLoadState = standaloneBuild ? 'loading' : 'unused';
  let accountChangeHandler = () => {};
  let pendingEmail = '';

  async function accountRequest(path, body) {
    const response = await fetch(ACCOUNT_API + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: body === undefined ? {Accept: 'application/json'} : {'Content-Type': 'application/json', Accept: 'application/json'},
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(result.error || 'Account service request failed.');
    return result;
  }

  function setAccount(next, state = 'ready') {
    account = next;
    accountLoadState = state;
    accountChangeHandler(account);
    renderAccount();
  }

  function renderAccount() {
    if (!standaloneBuild) return;
    const signedIn = Boolean(account);
    get('account-summary').textContent = accountLoadState === 'loading' ? 'Checking sign-in…'
      : accountLoadState === 'error' ? 'Could not reach the account service. Try again when connected.'
        : signedIn ? (account.paid ? 'License active.' : account.trial_expires_at * 1000 > Date.now() ? 'Your trial is active.' : 'Your trial has ended.')
          : 'Sign in or create an account to start a 14-day trial.';
    get('account-email-form').hidden = signedIn || accountLoadState === 'loading' || Boolean(pendingEmail);
    get('account-code-form').hidden = signedIn || !pendingEmail;
    get('account-signed-in').hidden = !signedIn;
    if (signedIn) {
      get('account-email-label').textContent = account.email;
      get('account-license-form').hidden = Boolean(account.paid);
    }
    updateTrialStatus();
  }

  async function refreshAccount() {
    if (!standaloneBuild) return;
    try {
      const result = await accountRequest('/me');
      pendingEmail = '';
      setAccount(result.account);
    } catch (error) {
      if (/not signed in/i.test(error.message)) setAccount(null);
      else setAccount(null, 'error');
    }
  }

  function initializeTrial() {
    if (standaloneBuild) return;
    try {
      const stored = Number(window.localStorage.getItem(TRIAL_STORAGE_KEY));
      if (Number.isFinite(stored) && stored > 0) {
        trialStartedAt = stored;
        return;
      }
      trialStartedAt = Date.now();
      window.localStorage.setItem(TRIAL_STORAGE_KEY, String(trialStartedAt));
    } catch (error) {
      console.warn('Carve Studio could not save its local trial start:', error);
      trialStartedAt = Date.now();
    }
  }

  initializeTrial();

  function trialRemainingMs() {
    if (!trialStartedAt) return 0;
    return Math.max(0, trialStartedAt + TRIAL_DURATION_MS - Date.now());
  }

  function canGenerateGcode() {
    if (registered) return true;
    if (standaloneBuild) return Boolean(account?.paid || Number(account?.trial_expires_at) * 1000 > Date.now());
    return trialRemainingMs() > 0;
  }

  function updateTrialStatus() {
    if (registered) {
      get('registration-mode').textContent = 'Registered on this browser';
      return;
    }
    const mode = get('registration-mode');
    if (standaloneBuild) {
      if (accountLoadState === 'loading') mode.textContent = 'Checking account…';
      else if (accountLoadState === 'error') mode.textContent = 'Account service unavailable';
      else if (!account) mode.textContent = 'Sign in for a 14-day trial';
      else if (account.paid) mode.textContent = `Registered · code ending in ${account.license_suffix || '····'}`;
      else if (Number(account.trial_expires_at) * 1000 > Date.now()) {
        const remaining = Number(account.trial_expires_at) * 1000 - Date.now();
        const days = Math.max(1, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
        mode.textContent = `14-day trial · ${days} day${days === 1 ? '' : 's'} remaining`;
      } else mode.textContent = 'Trial ended · activate a license to generate G-code';
      get('registration-title').textContent = 'Carve Studio account';
      get('registration-trial-copy').textContent = 'Create an account or sign in with an emailed code. Your 14-day trial starts after the first verified sign-in. SVG and DXF import requires a registered license. Projects and tool libraries stay in this browser.';
      return;
    }
    get('registration-title').textContent = 'Carve Studio registration';
    get('registration-trial-copy').textContent = 'Generate toolpaths and G-code for 14 days in this gSender profile. SVG and DXF import requires registration.';
    const remaining = trialRemainingMs();
    if (remaining > 0) {
      const days = Math.max(1, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
      mode.textContent = `14-day trial · ${days} day${days === 1 ? '' : 's'} remaining`;
    } else {
      mode.textContent = 'Trial ended · register to generate G-code';
    }
  }

  window.setInterval(() => {
    updateTrialStatus();
    if (standaloneBuild) renderAccount();
  }, 60 * 1000);

  function show(index, focus = false) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    document.querySelector('.top-actions').hidden = index !== 0;
    if (focus) tabs[index].focus();
  }

  function showPage(name, focus = false) {
    const index = pageNames.indexOf(name);
    if (index !== -1) show(index, focus);
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => show(index));
    tab.addEventListener('keydown', event => {
      const next = {ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      show(next, true);
    });
  });

  function updateRegistration(lease) {
    registered = true;
    get('registration-mode').textContent = `Registered · code ending in ${lease.license_suffix.slice(-4)}`;
    importButton.textContent = '＋ Import SVG or DXF';
    get('drawing-import-hint').textContent = 'Imported vectors stay editable. Units are interpreted as millimeters.';
    fileInput.disabled = false;
    form.hidden = true;
    get('offline-registration').hidden = true;
    get('return-to-design').hidden = false;
    get('registration-code').value = '';
    get('registration-email').value = '';
  }

  if (standaloneBuild) {
    get('standalone-account').hidden = false;
    get('registration-tab').textContent = 'Account';
    get('registration-form').hidden = true;
    get('offline-registration').hidden = true;
    try { get('account-email').value = localStorage.getItem(ACCOUNT_EMAIL_KEY) || ''; } catch { /* optional convenience */ }
  }
  updateTrialStatus();

  get('return-to-design').addEventListener('click', () => show(0, true));

  const purchaseLink = get('purchase-link');
  const purchaseUrl = get('purchase-link-copy');
  const copyButton = get('copy-purchase-link');
  const purchaseStatus = get('purchase-link-status');
  purchaseUrl.value = purchaseLink.href;
  // gSender's plugin iframe does not allow popups or external navigation.
  if (window.self === window.top) {
    purchaseLink.hidden = false;
    copyButton.classList.remove('primary');
  }
  purchaseUrl.addEventListener('focus', () => purchaseUrl.select());
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(purchaseUrl.value);
      purchaseStatus.textContent = 'Checkout link copied. Paste it into your browser.';
    } catch {
      purchaseUrl.focus();
      purchaseUrl.select();
      purchaseStatus.textContent = 'Copy the selected link, then paste it into your browser.';
    }
  });

  const qrButton = get('toggle-purchase-qr'), qr = get('purchase-qr');
  qrButton.addEventListener('click', () => {
    const showCode = qr.hidden;
    qr.hidden = !showCode;
    qrButton.setAttribute('aria-expanded', String(showCode));
    qrButton.textContent = showCode ? 'Hide QR code' : 'Show QR code';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = get('activate-registration');
    if (registered || submit.disabled) return;
    submit.disabled = true;
    status.classList.remove('error');
    status.textContent = 'Checking registration…';
    try {
      const lease = await client.activate(get('registration-code').value, get('registration-email').value);
      updateRegistration(lease);
      status.textContent = 'Carve Studio is registered. SVG and DXF import is unlocked.';
      if (!registrationPanel.hidden) get('return-to-design').focus();
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });

  const offlineMessage = get('offline-message');
  const requestField = get('offline-request');
  const portalField = get('offline-portal-url');
  const responseField = get('offline-response');
  const responseFile = get('offline-response-file');
  portalField.value = OFFLINE_ACTIVATION_URL;

  function showOfflineMessage(message, error = false) {
    offlineMessage.classList.toggle('error', error);
    offlineMessage.textContent = message;
  }

  function copyOfflineField(button, field, name) {
    field.addEventListener('focus', () => field.select());
    get(button).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        showOfflineMessage(name + ' copied.');
      } catch {
        field.focus();
        field.select();
        showOfflineMessage('Copy the selected text.');
      }
    });
  }
  copyOfflineField('copy-offline-request', requestField, 'Activation request');
  copyOfflineField('copy-offline-portal', portalField, 'Activation page link');

  get('create-offline-request').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      requestField.value = await client.createOfflineRequest();
      get('offline-request-actions').hidden = false;
      showOfflineMessage('Activation request ready.');
    } catch (error) {
      showOfflineMessage(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  get('save-offline-request').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await saveFile({
        content: requestField.value,
        options: {defaultFileName: 'carve-studio-request.txt', title: 'Save activation request',
          filters: [{name: 'Text files', extensions: ['txt']}]},
      });
      if (result.success) showOfflineMessage('Activation request saved.');
    } catch {
      showOfflineMessage('Could not save the request. Use Copy request to transfer it.', true);
    } finally {
      button.disabled = false;
    }
  });

  responseFile.addEventListener('change', async () => {
    const selected = responseFile.files[0];
    responseFile.value = '';
    if (!selected) return;
    try {
      if (selected.size > 8220) throw Error('The response file is too large.');
      responseField.value = (await selected.text()).trim();
      showOfflineMessage('Response loaded. Select Activate offline.');
    } catch (error) {
      showOfflineMessage(error.message, true);
    }
  });

  get('offline-response-form').addEventListener('submit', async event => {
    event.preventDefault();
    const submit = get('apply-offline-response');
    if (registered || submit.disabled) return;
    submit.disabled = true;
    try {
      updateRegistration(await client.applyOffline(responseField.value));
      responseField.value = '';
      status.textContent = 'Carve Studio is registered. SVG and DXF import is unlocked.';
      if (!registrationPanel.hidden) get('return-to-design').focus();
    } catch (error) {
      showOfflineMessage(error.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  if (standaloneBuild) {
    const accountMessage = get('account-message');
    function accountNotice(message, error = false) {
      accountMessage.classList.toggle('error', error);
      accountMessage.textContent = message;
    }

    get('account-email-form').addEventListener('submit', async event => {
      event.preventDefault();
      const button = get('account-send-code');
      const email = get('account-email').value.trim().toLowerCase();
      button.disabled = true;
      accountNotice('Sending sign-in code…');
      try {
        await accountRequest('/auth/request', {email});
        pendingEmail = email;
        try { localStorage.setItem(ACCOUNT_EMAIL_KEY, email); } catch { /* optional convenience */ }
        get('account-code-email').textContent = email;
        get('account-code').value = '';
        renderAccount();
        accountNotice('Enter the six-digit code from your email.');
        get('account-code').focus();
      } catch (error) {
        accountNotice(error.message || 'Could not send a sign-in code.', true);
      } finally { button.disabled = false; }
    });

    get('account-code-form').addEventListener('submit', async event => {
      event.preventDefault();
      const button = get('account-verify-code');
      button.disabled = true;
      accountNotice('Verifying code…');
      try {
        const result = await accountRequest('/auth/verify', {email: pendingEmail, code: get('account-code').value.trim()});
        pendingEmail = '';
        setAccount(result.account);
        accountNotice('Signed in. Projects and tool libraries remain in this browser.');
      } catch (error) {
        accountNotice(error.message || 'Could not verify the sign-in code.', true);
      } finally { button.disabled = false; }
    });

    get('account-resend-code').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      accountNotice('Requesting another code…');
      try {
        await accountRequest('/auth/request', {email: pendingEmail});
        accountNotice('A new sign-in code is on its way.');
      } catch (error) { accountNotice(error.message || 'Could not resend the code.', true); }
      finally { button.disabled = false; }
    });

    get('account-change-email').addEventListener('click', () => {
      pendingEmail = '';
      get('account-code').value = '';
      renderAccount();
      accountNotice('');
      get('account-email').focus();
    });

    get('account-license-form').addEventListener('submit', async event => {
      event.preventDefault();
      const button = get('account-activate-license');
      button.disabled = true;
      accountNotice('Checking license…');
      try {
        await accountRequest('/license/activate', {license_code: get('account-license-code').value.trim()});
        get('account-license-code').value = '';
        await refreshAccount();
        accountNotice('License activated. G-code generation is unlocked for this account.');
      } catch (error) { accountNotice(error.message || 'Could not activate this license.', true); }
      finally { button.disabled = false; }
    });

    get('account-sign-out').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await accountRequest('/auth/logout', {});
        pendingEmail = '';
        setAccount(null);
        accountNotice('You have signed out.');
      } catch (error) { accountNotice(error.message || 'Could not sign out while offline.', true); }
      finally { button.disabled = false; }
    });

    void refreshAccount();
  }

  void client.restore().then(lease => {
    if (lease && !registered) updateRegistration(lease);
  });

  return {
    canImportDrawing: () => registered || (standaloneBuild && Boolean(account?.paid)),
    canGenerateGcode,
    trialMessage: () => {
      updateTrialStatus();
      if (standaloneBuild && !account) return accountLoadState === 'error'
        ? 'Sign in to verify your trial or license before generating G-code.'
        : 'Sign in or create an account to generate G-code.';
      return standaloneBuild ? 'The 14-day trial has ended. Activate a license to generate or export G-code.'
        : 'The 14-day trial has ended. Activate Carve Studio to generate or export G-code.';
    },
    onAccountChange(handler) { accountChangeHandler = handler; handler(account); },
    openRegistration: () => showPage('registration', true),
    showPage,
  };
}
