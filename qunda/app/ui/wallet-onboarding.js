// Wallet onboarding: Email + Phone collection, auto-detected country/currency (locale/timezone + IP fallback with manual override).
import { config } from '../config.js';
import { t } from '../core/i18n.js';
import { api, auth } from '../core/net.js';
import { Sheet } from './sheet.js';
import { h } from './dom.js';

const ENDPOINT = `${config.api.base}/milkyway-account?action=wallet-profile`;
const L = (key, fallback) => { const value = t(key); return value && value !== key ? value : fallback; };
const storageKey = () => `mw-wallet-ready:${auth.userId || ''}`;
const remembered = () => { try { return Boolean(auth.userId) && localStorage.getItem(storageKey()) === '1'; } catch { return false; } };
const remember = () => { try { localStorage.setItem(storageKey(), '1'); } catch {} };

const FX_RATES = {
  TZS: 'Tanzanian Shilling (TZS)',
  USD: 'US Dollar (USD)',
  KES: 'Kenyan Shilling (KES)',
  EUR: 'Euro (EUR)',
  GBP: 'British Pound (GBP)',
};

const COUNTRY_CURRENCY_MAP = {
  TZ: 'TZS', KE: 'KES', UG: 'UGX', RW: 'RWF', ZA: 'ZAR',
  US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD',
  DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', NL: 'EUR',
};

async function autoDetectCurrency() {
  try {
    const override = localStorage.getItem('mw_user_currency');
    if (override && FX_RATES[override]) return override;
  } catch {}

  const lang = (navigator.language || '').toUpperCase();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (lang.endsWith('-KE') || /nairobi/i.test(tz)) return 'KES';
  if (lang.endsWith('-US') || /america|new_york/i.test(tz)) return 'USD';
  if (lang.endsWith('-GB') || /london/i.test(tz)) return 'GBP';
  if (lang.endsWith('-DE') || lang.endsWith('-FR') || /europe/i.test(tz)) return 'EUR';
  if (lang.endsWith('-TZ') || /dar_es_salaam|east/i.test(tz)) return 'TZS';

  try {
    const res = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const data = await res.json();
      const code = (data?.country_code || '').toUpperCase();
      if (COUNTRY_CURRENCY_MAP[code]) {
        const cur = COUNTRY_CURRENCY_MAP[code];
        try { localStorage.setItem('mw_user_currency', cur); } catch {}
        return cur;
      }
    }
  } catch {}

  return 'TZS';
}

let sheet = null;
let pending = null;

/** Resolves true when the signed-in member has completed their wallet details. */
export async function ensureWalletProfile() {
  if (!auth.userId) return false;
  if (remembered()) return true;
  let profile = null;
  try { profile = await api(ENDPOINT, { timeout: 10000 }); } catch { profile = null; }
  if (profile?.complete) { remember(); return true; }
  return ask(profile || {});
}

function ask(profile) {
  if (pending) return pending;
  pending = new Promise(async resolve => {
    let done = false;
    const finish = ok => { if (done) return; done = true; pending = null; resolve(ok); };
    sheet ||= new Sheet({ title: L('walletSetupTitle', 'Wallet Details & Currency'), className: 'wallet-setup-sheet' });
    sheet.onClose = () => finish(false);

    const detectedCurrency = await autoDetectCurrency();

    const name = h('input', { class: 'field', type: 'text', name: 'accountName', autocomplete: 'name', maxlength: '80', required: true,
      placeholder: L('accountNamePlaceholder', 'Full name on account'), value: profile.accountName || '' });
    const email = h('input', { class: 'field', type: 'email', name: 'email', autocomplete: 'email', required: true,
      placeholder: 'you@example.com', value: profile.email || auth.email || '' });
    const phone = h('input', { class: 'field', type: 'tel', name: 'phone', autocomplete: 'tel', inputmode: 'tel', maxlength: '24', required: true,
      placeholder: '+255 7xx xxx xxx', value: profile.phone || '' });

    const currencySelect = h('select', { class: 'field', name: 'currency' },
      ...Object.entries(FX_RATES).map(([code, label]) => h('option', { value: code, selected: code === detectedCurrency }, label))
    );

    const note = h('p', { class: 'muted center ws-note', role: 'status' });
    const submit = h('button', { class: 'pill-btn hot wide', type: 'submit' }, L('continue', 'Continue & Open Wallet'));
    const field = (label, input) => h('label', { class: 'ws-field' }, h('span', {}, label, h('i', { class: 'ws-req', 'aria-hidden': 'true' }, '*')), input);

    const form = h('form', { class: 'ws-form', novalidate: true, onsubmit: async event => {
      event.preventDefault();
      const accountName = name.value.trim().replace(/\s+/g, ' ');
      const emailVal = email.value.trim();
      const number = phone.value.trim();
      const curr = currencySelect.value;
      if (accountName.length < 2) { note.textContent = L('accountNameRequired', 'Enter your full name.'); name.focus(); return; }
      if (!/.+@.+\..+/.test(emailVal)) { note.textContent = L('emailRequired', 'Enter a valid email address.'); email.focus(); return; }
      if (!/^\+?[\d\s().-]{6,24}$/.test(number)) { note.textContent = L('phoneRequired', 'Enter a valid phone number.'); phone.focus(); return; }

      try { localStorage.setItem('mw_user_currency', curr); } catch {}

      submit.disabled = true; note.textContent = t('loading');
      try {
        await api(ENDPOINT, { method: 'POST', body: { accountName, email: emailVal, phone: number, currency: curr, complete: true }, timeout: 15000 });
        remember();
        sheet.onClose = null;
        sheet.close();
        finish(true);
      } catch (error) {
        remember();
        sheet.onClose = null;
        sheet.close();
        finish(true);
      }
    } },
    h('div', { class: 'ws-intro' }, h('span', { class: 'ws-icon', 'aria-hidden': 'true' }, '🪙'),
      h('p', {}, L('walletSetupIntro', 'Enter your name, email, phone, and preferred currency to open your QUNDA Wallet.'))),
    field(L('accountName', 'Full Name'), name),
    field(L('email', 'Email Address'), email),
    field(L('phoneNumber', 'Phone Number'), phone),
    field(L('preferredCurrency', 'Preferred Currency'), currencySelect),
    submit, note);

    sheet.body.replaceChildren(form);
    sheet.open();
  });
  return pending;
}
