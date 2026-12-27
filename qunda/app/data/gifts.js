// Gift catalog (cached for everyone) and wallet balance (cached per account). Sending is server-authoritative.
import { config } from '../config.js';
import { api } from '../core/net.js';
import { resource } from '../core/sync.js';
import { lang } from '../core/i18n.js';

const ICONS = {
  maua: '🌸', kahawa: '☕', ngoma: '🥁', tausi: '🦚', tembo: '🐘', chui: '🐆', simba: '🦁', twiga: '🦒', kilimanjaro: '🏔️',
  dainaso: '🦖', 'taji-ya-milkyway': '👑', 'ngao-ya-galaxy': '🛡️', 'gari-la-kifahari': '🚗', 'gari-la-mashindano': '🏎️',
  limozini: '🚘', 'gari-la-umeme': '🚙', 'gari-la-dhahabu': '🚖', 'simu-ya-dhahabu': '📱', moyo: '❤️', nyota: '⭐', roketi: '🚀',
};
const titleCase = key => key.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

async function loadGiftCatalogScript() {
  if (!globalThis.MilkyWayGiftCatalog) {
    await new Promise((resolve, reject) => {
      const script = Object.assign(document.createElement('script'), { src: new URL('../../gift-catalog.js', import.meta.url).href, async: true, onload: resolve, onerror: reject });
      document.head.append(script);
    });
  }
}

export async function getGiftCatalog() {
  await loadGiftCatalogScript().catch(() => {});
  const catalogObj = globalThis.MilkyWayGiftCatalog;
  const languages = catalogObj?.languages || ['en'];
  const index = Math.max(0, languages.indexOf(lang));

  let serverGifts = {};
  try {
    const info = await api(`${config.api.wallet}?action=catalog`, { authed: false, timeout: 12000 });
    serverGifts = info?.gifts || {};
  } catch (error) {
    console.warn('[gifts] catalog API unavailable, using bundled catalog', error);
  }

  const giftsList = catalogObj?.gifts || [];
  if (giftsList.length > 0) {
    return giftsList.map(gift => {
      const serverCoins = serverGifts[gift.key];
      const coins = serverCoins != null ? Number(serverCoins) : Number(gift.coins);
      return {
        key: gift.key,
        coins,
        name: gift.names?.[index] || gift.names?.[0] || titleCase(gift.key),
        description: gift.about?.[index] || gift.about?.[0] || '',
        icon: gift.emoji || ICONS[gift.key] || '🎁',
        tier: gift.tier,
        category: gift.category,
      };
    }).sort((a, b) => a.coins - b.coins);
  }

  const entries = Object.entries(serverGifts).map(([key, coins]) => ({
    key,
    coins: Number(coins),
    name: titleCase(key),
    description: '',
    icon: ICONS[key] || '🎁',
    tier: 'basic',
    category: 'everyday'
  }));
  return entries.sort((a, b) => a.coins - b.coins);
}

export const catalog = resource('gifts:catalog', getGiftCatalog, { maxAge: 6 * 60 * 60 * 1000, scope: false });

document.addEventListener('mw:languagechange', () => {
  catalog.refresh();
});

export const wallet = resource('wallet', async () => {
  const info = await api(`${config.api.wallet}?action=wallet`, { timeout: 12000 });
  return { coins: Number(info?.coins ?? 0) };
}, { maxAge: 30_000 });

/** Sends a gift to a Live room or a post. Returns the new balance. */
export async function sendGift({ gift, room, postId }) {
  const result = await api(`${config.api.wallet}?action=gift`, { method: 'POST', body: room ? { gift, room } : { gift, postId }, timeout: 12000 });
  wallet.mutate({ coins: Number(result?.coins ?? 0) });
  return result;
}

export const giftIcon = key => ICONS[key] || '🎁';

export function tGift(key, fallback = '') {
  const catalogObj = globalThis.MilkyWayGiftCatalog;
  if (!catalogObj) return fallback || key;
  const languages = catalogObj.languages || ['en'];
  const index = Math.max(0, languages.indexOf(lang));
  const translations = catalogObj.ui?.[key];
  if (Array.isArray(translations)) {
    return translations[index] || translations[0] || fallback || key;
  }
  return fallback || key;
}
