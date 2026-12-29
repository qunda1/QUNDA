// Gift tray: catalog and balance come from the device cache instantly, then refresh. Works for posts and Lives.
import { lang } from '../core/i18n.js';
import { catalog, wallet, sendGift, tGift } from '../data/gifts.js';
import { Sheet } from './sheet.js';
import { formatNumber, h, toast } from './dom.js';

const FX_RATES = {
  TZS: { name: 'Tanzanian Shilling', symbol: 'TZS', rate: 1.0, decimals: 0 },
  USD: { name: 'US Dollar', symbol: '$', rate: 0.00038, decimals: 2 },
  KES: { name: 'Kenyan Shilling', symbol: 'KES', rate: 0.050, decimals: 0 },
  EUR: { name: 'Euro', symbol: '€', rate: 0.00035, decimals: 2 },
};

function getUserCurrency() {
  try {
    const override = localStorage.getItem('mw_user_currency');
    if (override && FX_RATES[override]) return override;
  } catch {}
  const lang = (navigator.language || '').toUpperCase();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (lang.endsWith('-KE') || /nairobi/i.test(tz)) return 'KES';
  if (lang.endsWith('-US') || /america|new_york/i.test(tz)) return 'USD';
  if (lang.endsWith('-DE') || lang.endsWith('-FR') || /europe/i.test(tz)) return 'EUR';
  return 'TZS'; // TZ -> TZS default
}

function formatCompactMoney(amount, currencyCode) {
  const curr = FX_RATES[currencyCode] || FX_RATES.TZS;
  const converted = Math.max(0.01, amount * curr.rate);
  const formatter = new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: converted >= 1000000 ? 1 : 0
  });
  const formattedNum = formatter.format(converted);
  if (currencyCode === 'TZS' || currencyCode === 'KES') return `${formattedNum} ${currencyCode}`;
  return `${curr.symbol}${formattedNum}`;
}

function getGiftTzsPrice(coins) {
  // Linear formula: 1,000 coins = 100 TZS (1 coin = 0.1 TZS), Flower = 100 TZS minimum
  const val = Number(coins) || 10;
  return Math.max(100, Math.round(val * 0.1));
}

function formatGiftMoney(coins) {
  const tzs = getGiftTzsPrice(coins);
  const currCode = getUserCurrency();
  return formatCompactMoney(tzs, currCode);
}

export class GiftTray {
  constructor({ onTopUp } = {}) {
    this.onTopUp = onTopUp;
    this.sheet = new Sheet({ title: tGift('gift', 'Gift'), className: 'gift-sheet' });
    this.balance = h('b', {}, '–');
    this.grid = h('div', { class: 'gift-grid' });
    this.currencySelect = h('select', {
      class: 'field gift-currency-select',
      style: 'padding: 2px 6px; font-size: 11px; margin-left: auto; background: rgba(255,255,255,0.08); border-radius: 6px; color: inherit;',
      onchange: event => {
        try { localStorage.setItem('mw_user_currency', event.target.value); } catch {}
        if (catalog.value) this.#render(catalog.value);
      }
    }, ...Object.keys(FX_RATES).map(code => h('option', { value: code, selected: code === getUserCurrency() }, code)));

    this.sendButton = h('button', { class: 'pill-btn hot wide gift-send', type: 'button', disabled: true, hidden: true, onclick: () => this.#sendSelected() }, tGift('send', 'Send'));
    this.topUpPrompt = h('div', { class: 'gift-topup-prompt', hidden: true },
      h('p', { class: 'muted center', role: 'status' }, `${tGift('giftFailed', 'Gift not sent')}: ${tGift('topUp', 'Top up')}`),
      h('button', { class: 'pill-btn wide', type: 'button', onclick: () => {
        this.sheet.close();
        if (this.onTopUp) this.onTopUp();
        else toast(tGift('topUp', 'Top up'));
      } }, tGift('topUp', 'Top up')));

    const headRow = h('div', { class: 'gift-head', style: 'display: flex; align-items: center;' },
      h('span', {}, '🪙 ', this.balance, ' ', tGift('coins', 'coins')),
      this.currencySelect);

    this.sheet.body.append(headRow, this.grid, this.topUpPrompt, this.sendButton);
    catalog.subscribe(items => this.#render(items));
    wallet.subscribe(value => { this.balance.textContent = value?.coins == null ? '–' : formatNumber(value.coins); });
    this.grid.addEventListener('click', event => {
      const button = event.target.closest('[data-gift]');
      if (button) this.#select(button.dataset.gift);
    });
    document.addEventListener('mw:languagechange', () => {
      this.sheet.title = this.target?.to?.name ? `${tGift('gift', 'Gift')} → ${this.target.to.name}` : tGift('gift', 'Gift');
      this.sendButton.textContent = tGift('send', 'Send');
      catalog.load();
    });
  }

  /** target: { postId } or { room, session } */
  open(target) {
    this.target = target;
    this.selectedGift = null;
    this.topUpPrompt.hidden = true;
    const recipientName = target.to?.name || target.recipientName || '';
    this.sheet.title = recipientName ? `${tGift('gift', 'Gift')} → ${recipientName}` : tGift('gift', 'Gift');
    this.currencySelect.value = getUserCurrency();
    catalog.load(); wallet.load(); wallet.refresh();
    this.#select(null);
    this.sheet.open();
  }

  #render(items) {
    this.currencySelect.value = getUserCurrency();
    this.grid.replaceChildren(...(items || []).map(item => {
      const moneyStr = formatGiftMoney(item.coins);
      return h('button', {
        class: `gift-item${item.key === this.selectedGift ? ' selected' : ''}`,
        type: 'button',
        'data-gift': item.key,
        'aria-pressed': item.key === this.selectedGift ? 'true' : 'false',
        title: `${item.name} - ${item.description || ''}`.trim(),
        style: 'display: flex; flex-direction: column; align-items: center; text-align: center; gap: 3px; padding: 8px 4px;'
      },
        h('span', { class: 'gift-icon', style: 'font-size: 26px;' }, item.icon || '🎁'),
        h('span', { class: 'gift-name', style: 'font-weight: 600; font-size: 11.5px; line-height: 1.15; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;' }, item.name),
        h('span', { class: 'gift-coins', style: 'font-size: 10.5px; opacity: 0.9;' }, `🪙 ${formatNumber(item.coins)}`),
        h('span', { class: 'gift-money', style: 'font-size: 10.5px; font-weight: 700; color: #facc15;' }, moneyStr));
    }));
  }

  #select(key) {
    this.selectedGift = key;
    this.topUpPrompt.hidden = true;
    this.sendButton.disabled = !key;
    this.sendButton.hidden = !key;
    this.grid.querySelectorAll('[data-gift]').forEach(button => {
      const selected = button.dataset.gift === key;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    if (key) this.sendButton.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async #sendSelected() {
    const key = this.selectedGift;
    if (!key || this.sendButton.disabled) return;
    const target = this.target;
    const item = catalog.value?.find(i => i.key === key);
    const button = [...this.grid.querySelectorAll('[data-gift]')].find(i => i.dataset.gift === key);
    this.sendButton.disabled = true;
    try {
      const ready = await import('./wallet-onboarding.js').then(m => m.ensureWalletProfile());
      if (!ready || !target) return;
      if (target.session) await target.session.gift(key);
      else await sendGift({ gift: key, postId: target.postId });
      button?.classList.add('sent');
      setTimeout(() => button?.classList.remove('sent'), 600);
      if (!target.session) toast(`${item?.icon || '🎁'} ${tGift('sent', 'sent')}`);
    } catch (error) {
      if (error?.status === 402 || /not enough coins/i.test(error?.message || '')) this.topUpPrompt.hidden = false;
      else toast(`${tGift('giftFailed', 'Gift not sent')}: ${error.message}`);
    } finally { this.sendButton.disabled = !this.selectedGift; }
  }
}
