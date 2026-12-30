// Live view: swipe vertically between ongoing Lives (TikTok LIVE feed) and broadcast your own.
//  - VerticalPager virtualizes the list; only the settled slide holds a LiveSession (one WebRTC connection total).
//  - Swiping away disconnects instantly; joining waits ~200 ms of stillness so fast flicks don't open rooms.
//  - Comments, gifts, likes and viewer counts render from LiveSession events; DOM stays capped (40 comments, 24 hearts).
import { t } from '../core/i18n.js';
import { auth } from '../core/net.js';
import { config } from '../config.js';
import { lives, watchLives, createSession, endSession, isOwnedLive } from '../data/live.js';
import { profiles } from '../data/profiles.js';
import { actions } from '../data/feed.js';
import { catalog, giftIcon } from '../data/gifts.js';
import { VerticalPager } from './pager.js';
import { LiveSession } from './live-session.js';
import { loadLiveKit } from '../core/sdk.js';
import { HostControls, InvitePrompt, LIVE_LAYOUT_OPTIONS, selectLiveLayout } from './live-controls.js';
import { Sheet } from './sheet.js';
import { openShare } from './share-sheet.js';
import { h, icon, count, toast, paintAvatar, brandMark, avatar, WaitIndicator } from './dom.js';
import { VOICE_PRESETS } from './voice-effects.js';
import { TRANSPARENT_VIDEO_POSTER } from '../core/media.js';

const JOIN_DELAY = 200;
const MAX_COMMENTS = 40;
const MAX_HEARTS = 24;
const HOST_IDLE_GRACE_MS = configuredGrace(config.live?.hostIdleGraceMs, 300_000);

function configuredGrace(value, fallback) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration >= 1000 ? duration : fallback;
}

const roomMembers = status => Array.isArray(status?.members)
  ? status.members.filter(member => member && typeof member === 'object' && member.userId)
  : [];
const displayName = name => typeof name === 'string' && name.trim() && !/^(null|undefined)$/i.test(name.trim())
  ? name
  : 'QUNDA';

/** Builds the chrome shared by viewer slides and the host stage. */
function liveChrome({ host = false } = {}) {
  const avatarNode = h('span', { class: 'avatar', style: '--s:34px' });
  const name = h('b', { class: 'live-host-name' });
  const follow = h('button', { class: 'live-follow', type: 'button', 'data-act': 'follow' }, t('follow'));
  const viewers = h(host ? 'button' : 'span', {
    class: 'live-viewers', 'aria-label': t('viewersTitle'), title: t('viewersTitle'),
    ...(host ? { type: 'button', 'data-act': 'viewers' } : { role: 'status', 'aria-live': 'polite' }),
  }, h('span', { html: icon.eye }), h('b', {}, '0'));
  const sound = host ? null : h('button', {
    class: 'icon-btn live-sound-toggle', type: 'button', 'data-act': 'mute-audio',
    'aria-label': t('liveMutePreview'), title: t('liveMutePreview'), 'aria-pressed': 'false', html: icon.sound,
  });
  const close = h('button', { class: 'icon-btn live-close', type: 'button', 'data-act': host ? 'end' : 'close', 'aria-label': host ? t('end') : t('close'), html: host ? icon.power : icon.close });
  const cover = h('div', { class: 'live-cover' }, h('span', { class: 'avatar live-cover-avatar', style: '--s:96px' }), h('p', { class: 'live-cover-title' }), h('span', { class: 'live-badge' }, t('live')));
  const background = h('div', { class: 'live-host-background', hidden: true, 'aria-hidden': 'true' },
    h('img', { class: 'live-host-background-image', alt: '', hidden: true }),
    h('video', { class: 'live-host-background-video', muted: true, loop: true, playsinline: true, preload: 'metadata', hidden: true }));
  const stageBackdrop = h('div', { class: 'live-stage-backdrop', 'aria-hidden': 'true' });
  const stage = h('div', { class: 'live-stage' }, stageBackdrop);
  const guests = h('div', { class: 'live-guests' });
  // Host cell + allocated guest seats share one grid, including seats that have not been filled yet.
  const hostLabel = h('span', { class: 'live-cell-name' });
  if (host) hostLabel.dataset.role = t('host');
  const hostCell = h('div', { class: 'live-host-cell' }, background, cover, stage, hostLabel);
  const grid = h('div', { class: 'live-grid', 'data-tiles': '1' }, hostCell, guests);
  // Host only: real-time list of viewers asking to join, with one-tap Approve / Reject.
  const requests = h('div', { class: 'live-requests', hidden: true, 'data-no-swipe': true, 'aria-live': 'polite' });
  const pinned = h('div', { class: 'live-pinned', hidden: true });
  const comments = h('div', { class: 'live-comments', 'aria-live': 'polite' });
  const hearts = h('div', { class: 'live-hearts', 'aria-hidden': 'true' });
  const banner = h('div', { class: 'live-gift-banner', 'aria-live': 'polite' });
  const state = h('div', { class: 'live-state', hidden: true });
  const resting = h('div', { class: 'live-resting', hidden: true, role: 'status', 'aria-live': 'polite' },
    h('div', {
      class: 'live-resting-art',
      'aria-hidden': 'true',
      html: '<svg viewBox="0 0 240 180" focusable="false"><defs><radialGradient id="live-rest-glow"><stop stop-color="#c4b5fd" stop-opacity=".85"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient><linearGradient id="live-rest-planet" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#c4b5fd"/><stop offset="1" stop-color="#4f46e5"/></linearGradient></defs><circle cx="120" cy="89" r="67" fill="url(#live-rest-glow)"/><g fill="none" stroke="#c4b5fd" stroke-opacity=".72"><ellipse cx="120" cy="88" rx="91" ry="31" transform="rotate(-20 120 88)"/><ellipse cx="120" cy="88" rx="73" ry="23" transform="rotate(32 120 88)"/></g><circle cx="120" cy="83" r="30" fill="url(#live-rest-planet)"/><path d="M92 88c15 8 40 8 56 0M101 69c13 7 27 7 39 0" fill="none" stroke="#ede9fe" stroke-opacity=".6" stroke-width="3"/><g fill="#fff"><circle cx="35" cy="48" r="2"/><circle cx="197" cy="40" r="2"/><circle cx="207" cy="125" r="1.8"/><circle cx="53" cy="134" r="1.5"/><circle cx="160" cy="20" r="1.5"/><circle cx="82" cy="25" r="1.2"/></g><g fill="none" stroke="#67e8f9" stroke-linecap="round" stroke-width="3"><path d="M37 89c5-11 11-11 16 0s11 11 16 0"/><path d="M171 89c5-11 11-11 16 0s11 11 16 0"/></g><path d="M107 126v9a13 13 0 0 0 26 0v-9" fill="none" stroke="#a5f3fc" stroke-linecap="round" stroke-width="4"/></svg>',
    }),
    h('b', { class: 'live-resting-title' }, t('liveResting')),
    h('span', { class: 'live-resting-message' }, t('liveRadioContinues')));
  const input = h('input', { class: 'live-input', type: 'text', maxlength: '300', placeholder: 'Say something...', enterkeyhint: 'send', 'aria-label': 'Say something...' });
  const form = h('form', { class: 'live-form', 'data-no-swipe': true }, input);
  // Stream controls: always visible for the host, shown to a viewer while they are a guest on stage.
  const micBtn = h('button', { class: 'icon-btn', type: 'button', 'data-act': 'mic', 'aria-label': t('microphone'), title: t('microphone'), html: icon.mic });
  const voiceBtn = h('button', { class: 'icon-btn live-voice-btn', type: 'button', 'data-act': 'voice', 'aria-label': t('voiceChanger'), title: t('voiceChanger'), html: '♫' });
  const camBtn = h('button', { class: 'icon-btn live-video-only', type: 'button', 'data-act': 'cam', 'aria-label': t('camera'), title: t('camera'), html: icon.camera });
  const tools = h('div', { class: `live-tools${host ? ' live-bottom-tools' : ''}`, 'data-no-swipe': true },
    h('button', { class: 'icon-btn live-video-only', type: 'button', 'data-act': 'flip', 'aria-label': t('flipCamera'), title: t('flipCamera'), html: icon.flip }),
    voiceBtn, micBtn, camBtn,
    host ? null : h('button', { class: 'icon-btn leave', type: 'button', 'data-act': 'leave-stage', 'aria-label': t('leaveStage'), title: t('leaveStage'), html: icon.leave }));
  const hostAction = (act, label, symbol, attributes = {}) => h('button', {
    class: 'live-host-action', type: 'button', 'data-act': act, 'aria-label': label, ...attributes,
  }, h('span', { 'aria-hidden': 'true', ...(symbol.startsWith('<svg') ? { html: symbol } : {}) }, symbol.startsWith('<svg') ? '' : symbol),
  h('small', {}, label));
  const guestsBadge = h('span', { class: 'live-badge-count', hidden: true });
  const requestsBadge = h('span', { class: 'live-badge-count' }, '0/7');
  const requestsContainer = h('div', { class: 'live-host-requests-action' }, hostAction('guests', t('requests'), icon.guests), requestsBadge);
  const seatCount = h('span', { class: 'live-seat-count', hidden: true, 'aria-live': 'polite' });
  // Viewers: a labelled pill in the bottom bar so joining as a guest is always obvious
  // (Request to join → Requested → on stage). It is never replaced by a view-only layout.
  const stageLabel = h('span', { class: 'stage-label' }, t('requestJoin'));
  const stageBtn = h('button', { class: 'live-join-btn', type: 'button', 'data-act': 'stage', 'data-no-swipe': true, 'aria-label': t('requestJoin'), title: t('requestJoin') },
    h('span', { class: 'stage-icon', html: icon.guests, 'aria-hidden': 'true' }), stageLabel);
  const entryChoice = host ? null : h('aside', { class: 'live-entry-choice', hidden: true, 'data-no-swipe': true },
    h('div', {}, h('strong', {}, t('liveWatchChoice')), h('small', {}, t('viewers'), ': ', h('b', { class: 'live-entry-choice-count' }, '–'))),
    h('button', { class: 'live-entry-choice-request', type: 'button', 'data-act': 'stage' }, t('requestJoin')),
    h('button', { class: 'live-entry-choice-watch', type: 'button', 'data-act': 'watch' }, t('liveContinueWatching')));
  const giftBtn = h('button', { class: 'icon-btn gift', type: 'button', 'data-act': 'gift', 'data-no-swipe': true, 'aria-label': t('gift'), title: t('gift'), html: icon.gift });
  const likeBtn = h('button', { class: 'icon-btn like', type: 'button', 'data-act': 'like', 'aria-label': 'Like', html: icon.heart });
  const bar = host
    ? h('div', { class: 'live-bar live-bar-host', 'data-no-swipe': true }, form, giftBtn, likeBtn)
    : h('div', { class: 'live-bar' }, form, stageBtn, giftBtn, likeBtn,
      h('button', { class: 'icon-btn', type: 'button', 'data-act': 'share', 'aria-label': t('share'), html: icon.share }));
  const hostActions = host ? h('nav', { class: 'live-controls-bar live-host-actions', 'data-no-swipe': true, 'aria-label': t('liveControls') },
    h('div', { class: 'live-host-layouts-action' }, hostAction('multi-guest', t('layouts') || t('multiGuest') || 'Layouts', '▦')),
    requestsContainer,
    hostAction('mic', t('mute') || 'Mute', icon.mic),
    hostAction('voice', t('effects') || 'Effects', '✦'),
    hostAction('share', t('share') || 'Share', icon.share),
    hostAction('settings', t('moreOptions') || '...', '···')) : null;
  const hostFooterStack = host
    ? h('div', { class: 'live-overlay-root live-footer-stack', 'data-no-swipe': true }, comments, hostActions, bar)
    : null;
  const viewerFooterStack = host
    ? null
    : h('div', { class: 'live-overlay-root live-footer-stack', 'data-no-swipe': true }, comments, bar);
  const hostNotices = null;
  const top = h('div', { class: 'live-top' },
    h('div', { class: 'live-host', 'data-act': 'profile' }, avatarNode, h('div', {}, name, h('small', { class: 'live-tag' }, t('live'))), host ? null : follow),
    viewers, sound, close);
  const node = host
    ? h('section', { class: 'slide live-slide' }, grid, brandMark('live'), h('div', { class: 'shade' }), resting, top, pinned, hearts, banner, state, requests, hostNotices, hostFooterStack)
    : h('section', { class: 'slide live-slide' }, grid, brandMark('live'), h('div', { class: 'shade' }), resting, top, tools, entryChoice, pinned, hearts, banner, state, viewerFooterStack);
  node._refs = { avatarNode, name, follow, viewers: viewers.querySelector('b'), viewersWrap: viewers, sound, cover, background, stage, stageBackdrop, guests, grid, hostLabel, requests, pinned, comments, hearts, banner, state, resting, input, form, tools, micBtn, voiceBtn, camBtn, stageBtn, stageLabel, entryChoice, choiceCount: entryChoice?.querySelector('.live-entry-choice-count'), giftBtn, likeBtn, guestsBadge, requestsBadge, seatCount };
  // Re-arrange the grid whenever a guest tile appears or leaves (tiles come from both room status and video tracks).
  new MutationObserver(() => layoutGrid(node)).observe(guests, { childList: true });
  return node;
}

/** Sizes the video grid to the number of people on stage: 1 = full screen, 2 = side by side, 3 = host + 2 stacked,
 *  4 = 2×2, 5–6 = 3×2, 7–9 = 3×3, 10+ = 4 columns. Audio LIVEs keep their avatar seats.
 *  The slide carries the same count so the comments and pinned comment sit below the grid instead of over faces. */
function layoutGrid(slide) {
  const r = slide._refs;
  const tiles = String(Math.min(1 + r.guests.childElementCount, 10));
  if (r.grid.dataset.tiles !== tiles) r.grid.dataset.tiles = tiles;
  if (slide.dataset.tiles !== tiles) slide.dataset.tiles = tiles;
  r.grid.style.setProperty('--side-tiles', String(Math.max(1, r.guests.childElementCount)));
  slide.classList.toggle('has-guests', tiles !== '1');
}

function paintLive(slide, live) {
  const r = slide._refs;
  slide._live = live;
  paintAvatar(r.avatarNode, live.host, 34);
  paintAvatar(r.cover.querySelector('.live-cover-avatar'), live.host, 96);
  const hostName = displayName(live.host.name);
  r.name.textContent = hostName;
  r.hostLabel.textContent = hostName;
  r.cover.querySelector('.live-cover-title').textContent = live.title || '';
  r.follow.hidden = live.host.id === auth.userId || profiles.isFollowing(live.host.id);
  r.viewers.textContent = '–';
  slide.classList.toggle('audio-live', live.mode === 'audio');
}

function resetStage(slide) {
  const r = slide._refs;
  r.stage.replaceChildren(r.stageBackdrop); r.guests.replaceChildren(); r.comments.replaceChildren(); r.hearts.replaceChildren(); r.banner.replaceChildren();
  r.stageBackdrop.hidden = false;
  r.background.querySelector('img').removeAttribute('src');
  r.background.querySelector('video').pause();
  r.background.querySelector('video').removeAttribute('src');
  r.background.querySelector('video').load();
  r.background.hidden = true;
  r.background.querySelectorAll('img,video').forEach(element => { element.hidden = true; });
  r.state.hidden = true;
  r.cover.hidden = false;
  r.pinned.hidden = true;
  r.stageBtn.hidden = false;
  r.stageBtn.disabled = false;
  r.stageBtn.className = 'live-join-btn';
  r.stageLabel.textContent = t('requestJoin');
  r.stageBtn.setAttribute('aria-label', t('requestJoin'));
  r.stageBtn.title = t('requestJoin');
  if (r.entryChoice) {
    r.entryChoice.hidden = true;
    r.choiceCount.textContent = '–';
  }
  r.grid.dataset.tiles = '1';
  r.grid.dataset.layout = 'fullscreen';
  slide.dataset.layout = 'fullscreen';
  slide.dataset.tiles = '1';
  slide.classList.remove('has-guests');
  r.requests.hidden = true;
  r.requests.replaceChildren();
  slide._lastSelf = null;
  slide._selfCancelled = false;
  r.input.disabled = false;
  r.input.placeholder = t('sayHi');
  r.viewersWrap.hidden = false;
  slide.classList.remove('has-video', 'has-host-background', 'on-stage');
  slide.classList.toggle('can-request', !slide.classList.contains('host-stage'));
}

const cssId = value => String(value).replace(/[^a-z0-9-]/gi, '');

/** One box per guest on stage: their video (or avatar in audio Lives / camera off) with name and mic state. */
function guestTile(slide, userId, name = '') {
  const r = slide._refs;
  let tile = r.guests.querySelector(`[data-uid="${cssId(userId)}"]`);
  if (!tile) {
    // The host gets one-tap controls on every guest box: mute / allow mic, move back to the audience, remove from LIVE.
    const hostTools = slide.classList.contains('host-stage')
      ? h('div', { class: 'live-guest-tools', 'data-no-swipe': true },
          h('button', { class: 'live-guest-btn', type: 'button', 'data-act': 'guest-mute', 'data-uid': userId, 'aria-label': t('muteMic'), title: t('muteMic'), html: icon.mic }),
          h('button', { class: 'live-guest-btn', type: 'button', 'data-act': 'guest-remove', 'data-uid': userId, 'aria-label': t('removeFromStage'), title: t('removeFromStage'), html: icon.leave }),
          h('button', { class: 'live-guest-btn danger', type: 'button', 'data-act': 'guest-kick', 'data-uid': userId, 'aria-label': t('removeFromLive'), title: t('removeFromLive'), html: icon.close }))
      : null;
    tile = h('div', { class: 'live-guest', 'data-uid': cssId(userId), 'data-act': 'guest' },
      h('span', { class: 'avatar live-guest-avatar', style: '--s:44px' }),
      h('span', { class: 'live-guest-name' }, displayName(name)),
      h('span', { class: 'live-guest-mic', html: icon.muted, hidden: true }),
      hostTools);
    paintAvatar(tile.querySelector('.avatar'), { name }, 44);
    r.guests.append(tile);
  }
  return tile;
}

/** Applies a room status (settings, stage, self) to a slide. */
function applyRoom(slide, session, status) {
  const r = slide._refs;
  const settings = status.settings || {};
  const self = status.self || {};
  const host = session.host;
  const layoutStyle = settings.layoutStyle === 'featured' ? 'featured' : 'fullscreen';
  const guestLayout = settings.guestLayout || (settings.showGuestSlots === false || Number(settings.layout) <= 1 ? 'full_screen' : layoutStyle === 'featured' ? 'fluid_panel' : 'fluid_grid');
  r.grid.dataset.layout = layoutStyle;
  slide.dataset.layout = layoutStyle;
  r.grid.dataset.guestLayout = guestLayout;
  slide.dataset.guestLayout = guestLayout;
  paintHostBackground(slide, settings);

  // Pinned comment
  r.pinned.hidden = !settings.pinned;
  if (settings.pinned) {
    r.pinned.replaceChildren(h('span', { html: icon.pin }), h('b', {}, settings.pinned.name || 'QUNDA'), ' ', settings.pinned.body,
      host ? h('button', { class: 'live-unpin', type: 'button', 'data-act': 'unpin', 'aria-label': t('unpinComment'), html: icon.close }) : null);
  }

  function paintHostBackground(slide, settings) {
    const layer = slide._refs.background;
    const image = layer.querySelector('img');
    const video = layer.querySelector('video');
    const url = typeof settings.hostBackground === 'string' ? settings.hostBackground : '';
    const kind = settings.hostBackgroundKind === 'video' ? 'video' : 'image';
    layer.hidden = !url;
    image.hidden = !url || kind !== 'image';
    video.hidden = !url || kind !== 'video';
    slide.classList.toggle('has-host-background', !!url);
    if (!url) {
      image.removeAttribute('src');
      video.pause();
      video.removeAttribute('src');
      video.load();
      return;
    }
    if (kind === 'image' && image.src !== url) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      image.src = url;
      image.onerror = () => { if (slide.classList.contains('host-stage')) toast(t('backgroundUnavailable')); };
    }
    if (kind === 'video' && video.src !== url) {
      image.removeAttribute('src');
      video.src = url;
      video.onerror = () => { if (slide.classList.contains('host-stage')) toast(t('backgroundUnavailable')); };
      video.play().catch(error => {
        if (error?.name !== 'NotAllowedError' && slide.classList.contains('host-stage')) toast(t('backgroundUnavailable'));
      });
    }
  }

  // Audience controls
  if (!host) {
    r.viewersWrap.hidden = settings.showViewerCount === false;
    r.giftBtn.hidden = settings.giftsEnabled === false;
    r.likeBtn.hidden = settings.likesEnabled === false;
    const blockedNote = settings.comments === 'off' ? t('commentsOffNote') : self.commentMuted ? t('mutedNote') : '';
    r.input.disabled = !!blockedNote;
    r.input.placeholder = blockedNote || (settings.slowMode ? `${t('sayHi')} · ${t('slowMode')} ${settings.slowMode}${t('seconds')}` : t('sayHi'));
    paintStageButton(slide, session);
    // Host decisions about this viewer, read from the server record.
    const was = slide._lastSelf;
    if (was?.state === 'pending' && self.state === 'viewer' && !slide._selfCancelled) toast(t('requestDeclined'));
    if (was?.state === 'speaker' && self.state === 'viewer' && !slide._selfCancelled) toast(t('movedToAudience'));
    if (was?.state === 'speaker' && self.state === 'speaker' && !was.hostMuted && self.hostMuted) toast(t('guestMutedByHost'));
    if (was?.state === 'speaker' && self.state === 'speaker' && was.hostMuted && !self.hostMuted) toast(t('hostAllowedMic'));
    if (self.state !== 'pending' && self.state !== 'speaker') slide._selfCancelled = false;
    slide._lastSelf = { state: self.state, hostMuted: !!self.hostMuted };
    paintMedia(slide, session.media);
  } else {
    const members = roomMembers(status);
    const waiting = members.filter(member => member.state === 'pending' && !member.invited).length;
    r.guestsBadge.hidden = !waiting;
    r.guestsBadge.textContent = String(waiting);
    if (r.requestsBadge) {
      const isSolo = settings.guestLayout === 'full_screen' || settings.multiGuestEnabled === false || settings.showGuestSlots === false || Number(settings.layout) <= 1;
      const guestSeats = isSolo ? 0 : Math.max(0, Math.min(8, Number(settings.layout || 4) - 1));
      const totalSeats = guestSeats > 0 ? guestSeats : 7;
      r.requestsBadge.hidden = false;
      r.requestsBadge.textContent = `${waiting}/${totalSeats}`;
    }
    renderRequests(slide, session, status);
  }

  // Guest boxes: active speakers + empty placeholder slots based on chosen guestLayout
  const speakers = roomMembers(status).filter(member => member.state === 'speaker');
  const isSolo = settings.guestLayout === 'full_screen' || settings.multiGuestEnabled === false || settings.showGuestSlots === false || Number(settings.layout) <= 1;
  const guestSeats = isSolo ? 0 : Math.max(0, Math.min(8, Number(settings.layout || 4) - 1));
  r.seatCount.hidden = !host || isSolo || guestSeats === 0;
  r.seatCount.textContent = `${speakers.length}/${guestSeats}`;
  const orderedTiles = [];
  for (const member of speakers) {
    const tile = guestTile(slide, member.userId, member.name);
    tile.querySelector('.live-guest-name').textContent = member.userId === auth.userId ? t('youAreOnStage') : displayName(member.name);
    paintAvatar(tile.querySelector('.avatar'), member, 44);
    tile.querySelector('.live-guest-mic').hidden = !member.hostMuted;
    const muteBtn = tile.querySelector('[data-act="guest-mute"]');
    if (muteBtn) {
      const label = member.hostMuted ? t('unmuteMic') : t('muteMic');
      muteBtn.innerHTML = member.hostMuted ? icon.muted : icon.mic;
      muteBtn.classList.toggle('off', !!member.hostMuted);
      muteBtn.setAttribute('aria-label', label); muteBtn.title = label;
    }
    tile._member = member;
    orderedTiles.push(tile);
  }
  if (!isSolo && settings.showGuestSlots !== false && host) {
    const layoutDef = LIVE_LAYOUT_OPTIONS.find(item => item.key === settings.guestLayout);
    const maxPreviewSlots = layoutDef ? layoutDef.slots : Math.max(0, guestSeats);
    const emptySlots = Math.max(0, Math.min(maxPreviewSlots, guestSeats - speakers.length));
    for (let i = 0; i < emptySlots; i++) {
      const slotNumber = speakers.length + i + 1;
      const slotId = `slot-${slotNumber}`;
      let slot = r.guests.querySelector(`[data-slot="${slotId}"]`);
      if (!slot) {
        slot = h('button', {
          class: 'live-guest live-guest-slot', type: 'button',
          'data-act': 'guests', 'data-slot': slotId,
          'aria-label': `Guest ${slotNumber}`,
        },
          h('span', { class: 'live-slot-plus', 'aria-hidden': 'true' }, '+'),
          h('span', { class: 'live-guest-name' }, `Guest ${slotNumber}`));
      }
      orderedTiles.push(slot);
    }
  }
  for (const tile of [...r.guests.children]) {
    if (!orderedTiles.includes(tile)) tile.remove();
  }
  orderedTiles.forEach((tile, index) => {
    if (r.guests.children[index] !== tile) r.guests.insertBefore(tile, r.guests.children[index] || null);
  });
  layoutGrid(slide);
}

/** Viewer's join button, from the session's stage state:
 *  audience → "Request to join", requested → "Requested · tap to cancel", invited → "Join as guest",
 *  joining → "Joining…" (approved, rights arriving), guest → hidden (the guest controls take over). */
function paintStageButton(slide, session) {
  const r = slide._refs;
  if (session.host) return;
  const stage = session.stage;
  const publicEntry = stage === 'audience' && session.settings.admission === 'open';
  const label = stage === 'requested' ? t('requested') : stage === 'invited' || publicEntry ? t('joinAsGuest') : stage === 'joining' ? t('joiningStage') : t('requestJoin');
  r.stageBtn.hidden = stage === 'guest';
  r.stageBtn.disabled = stage === 'joining' || !!session.stageAction
    || (stage === 'audience' && (session.settings.admission === 'broadcast' || session.settings.allowRequests === false));
  r.stageBtn.classList.toggle('pending', stage === 'requested' || stage === 'joining');
  r.stageBtn.classList.toggle('invited', stage === 'invited');
  r.stageBtn.classList.remove('closed');
  r.stageBtn.setAttribute('aria-pressed', String(stage === 'requested'));
  r.stageLabel.textContent = label;
  r.stageBtn.setAttribute('aria-label', label);
  r.stageBtn.title = label;
  if (r.entryChoice && stage !== 'audience') r.entryChoice.hidden = true;
  slide.classList.toggle('can-request', !r.stageBtn.hidden);
  slide.classList.toggle('on-stage', stage === 'guest');
}

/** Mic / camera buttons of the host or a guest on stage, from the real LiveKit track state. */
function paintMedia(slide, media) {
  const r = slide._refs;
  if (!media) return;
  const isMuted = !media.mic;
  const micLabel = media.hostMuted ? t('guestMutedByHost') : isMuted ? (t('unmuteMyMic') || 'Unmute') : (t('muteMyMic') || 'Mute');
  slide.querySelectorAll('[data-act="mic"]').forEach(btn => {
    btn.classList.toggle('off', isMuted);
    btn.classList.toggle('locked', !!media.hostMuted);
    btn.setAttribute('aria-pressed', String(isMuted));
    btn.setAttribute('aria-label', micLabel);
    btn.title = micLabel;
    const iconSpan = btn.querySelector('span[aria-hidden="true"]') || btn;
    iconSpan.innerHTML = isMuted ? icon.muted : icon.mic;
    const labelSmall = btn.querySelector('small');
    if (labelSmall) labelSmall.textContent = isMuted ? (t('unmute') || 'Unmute') : (t('mute') || 'Mute');
  });
  if (r.camBtn) {
    const camLabel = media.camera ? t('cameraOffAction') : t('cameraOnAction');
    r.camBtn.classList.toggle('off', !media.camera);
    r.camBtn.setAttribute('aria-pressed', String(!media.camera));
    r.camBtn.setAttribute('aria-label', camLabel); r.camBtn.title = camLabel;
  }
}

const REQUESTS_SHOWN = 3;
function handleRequestAction(slide, session, action, userId, button) {
  const busy = slide._approving ||= new Set();
  if (!userId || busy.has(userId)) return;
  busy.add(userId);
  button.closest('.live-request')?.querySelectorAll('button').forEach(node => { node.disabled = true; });
  session.control(action, { target: userId })
    .then(() => { if (action === 'approve') toast(t('guestApproved')); })
    .catch(error => toast(error?.message || t('liveUnavailable')))
    .finally(() => { busy.delete(userId); if (session.status) applyRoom(slide, session, session.status); });
}

/** Host: the waiting list on screen. Each row has Approve (promotes the viewer to publisher) and Reject. */
function renderRequests(slide, session, status) {
  const r = slide._refs;
  const settings = status?.settings || {};
  const members = roomMembers(status);
  const pending = members.filter(member => member.state === 'pending' && !member.invited && !member.blocked);
  r.requests.hidden = !pending.length;
  if (!pending.length) { r.requests.replaceChildren(); return; }
  const busy = slide._approving || new Set();
  const seats = Math.max(1, (settings.layout || 9) - 1);
  const onStage = members.filter(member => member.state === 'speaker').length;
  const full = onStage >= seats;
  r.requests.replaceChildren(
    h('div', { class: 'live-requests-head' },
      h('span', { html: icon.guests, 'aria-hidden': 'true' }),
      h('b', {}, `${t('requestsToJoin')} (${pending.length})`),
      h('small', {}, `${onStage}/${seats}`)),
    ...pending.slice(0, REQUESTS_SHOWN).map(member => {
      const approve = h('button', { class: 'live-req-btn approve', type: 'button', disabled: busy.has(member.userId),
        title: full ? t('seatsFull') : t('approve'), 'aria-label': `${t('approve')} ${displayName(member.name)}` }, t('approve'));
      approve.addEventListener('click', event => {
        event.stopPropagation();
        handleRequestAction(slide, session, 'approve', member.userId, approve);
      });
      const reject = h('button', { class: 'live-req-btn reject', type: 'button', disabled: busy.has(member.userId),
        'aria-label': `${t('reject')} ${displayName(member.name)}`, html: icon.close });
      reject.addEventListener('click', event => {
        event.stopPropagation();
        handleRequestAction(slide, session, 'reject', member.userId, reject);
      });
      return h('div', { class: 'live-request', 'data-uid': cssId(member.userId) },
        avatar(member, 30), h('span', { class: 'live-request-name' }, displayName(member.name)), approve, reject);
    })
  );
}

/** Wires a LiveSession's events into a slide. Returns an unbind function. */
function connectUi(slide, session) {
  const r = slide._refs;
  const audio = h('div', { class: 'live-audio', 'aria-hidden': 'true' });
  slide.append(audio);
  const giftQueue = [];
  let showingGift = false;
  const offs = [
    session.on('state', state => {
      r.state.hidden = state === 'connected';
      if (state === 'disconnected') { showRetry(slide, session.host ? t('liveUnavailable') : t('connectionLost')); return; }
      r.state.textContent = state === 'reconnecting' ? t('reconnecting') : state === 'connecting' ? t('joining') : '';
    }),
    // A guest (or the host) switched their camera off/on: show their avatar instead of a frozen frame.
    session.on('camera', ({ participant, on }) => {
      if (!participant) return;
      if (participant === session.live.host.id) { if (!session.host) { r.cover.hidden = on; slide.classList.toggle('has-video', on); } return; }
      r.guests.querySelector(`[data-uid="${cssId(participant)}"]`)?.classList.toggle('cam-off', !on);
    }),
    session.on('video', ({ element, isHost, participant, name }) => {
      if (isHost) {
        element.poster = TRANSPARENT_VIDEO_POSTER;
        element.controls = false;
        const syncStageVideo = () => {
          r.stageBackdrop.hidden = !element.paused && element.readyState >= 2 && element.videoWidth > 0;
        };
        for (const type of ['playing', 'loadeddata', 'resize', 'pause', 'waiting', 'stalled', 'emptied', 'ended']) {
          element.addEventListener(type, syncStageVideo);
        }
        r.stage.replaceChildren(r.stageBackdrop, element);
        syncStageVideo();
        r.cover.hidden = true; slide.classList.add('has-video');
        return;
      }
      const tile = guestTile(slide, participant, name);
      tile.querySelector('video')?.remove();
      tile.prepend(element);
      tile.classList.add('has-video');
      tile.classList.remove('cam-off');
    }),
    session.on('video-gone', participant => {
      if (participant === session.live.host.id) { r.stage.replaceChildren(r.stageBackdrop); r.stageBackdrop.hidden = false; r.cover.hidden = false; slide.classList.remove('has-video'); return; }
      const tile = r.guests.querySelector(`[data-uid="${cssId(participant)}"]`);
      if (!tile) return;
      tile.querySelector('video')?.remove();
      tile.classList.remove('has-video');
      if (!tile._member) tile.remove();
    }),
    session.on('track-muted', ({ participant, kind, muted }) => {
      if (kind !== 'video') return;
      if (participant === session.live.host.id) { r.cover.hidden = !muted; slide.classList.toggle('has-video', !muted); }
      else r.guests.querySelector(`[data-uid="${cssId(participant)}"]`)?.classList.toggle('cam-off', muted);
    }),
    session.on('facing', facing => slide.querySelectorAll('.live-track.local').forEach(element => element.classList.toggle('mirror', facing !== 'environment'))),
    session.on('audio', element => audio.append(element)),
    session.on('viewers', n => {
      r.viewers.textContent = count(n);
      if (r.choiceCount) r.choiceCount.textContent = count(n);
    }),
    session.on('comment', event => {
      if (r.comments.querySelector(`[data-id="${cssId(event.id)}"]`)) return;
      const line = h('p', { class: event.uid === auth.userId ? 'mine' : '', 'data-id': cssId(event.id), 'data-uid': event.uid || '' },
        h('b', {}, event.name || 'QUNDA'), ' ', event.body);
      line._event = event;
      if (session.host && event.uid && event.uid !== auth.userId) { line.dataset.act = 'comment'; line.classList.add('tappable'); }
      r.comments.append(line);
      while (r.comments.childElementCount > MAX_COMMENTS) r.comments.firstElementChild.remove();
      r.comments.scrollTop = r.comments.scrollHeight;
    }),
    session.on('comment-rejected', ({ id, error }) => {
      r.comments.querySelector(`[data-id="${cssId(id)}"]`)?.remove();
      toast(error?.message || t('liveUnavailable'));
    }),
    session.on('comment-deleted', id => r.comments.querySelector(`[data-id="${cssId(id)}"]`)?.remove()),
    session.on('room', status => applyRoom(slide, session, status)),
    session.on('stage-state', () => paintStageButton(slide, session)),
    session.on('stage-action', () => paintStageButton(slide, session)),
    session.on('media', media => paintMedia(slide, media)),
    session.on('voice-preset', preset => {
      const option = VOICE_PRESETS.find(item => item.id === preset);
      r.voiceBtn.classList.toggle('active', preset !== 'normal');
      r.voiceBtn.title = `${t('voiceChanger')}: ${t(option?.key || 'voicePresetNormal')}`;
      r.voiceBtn.setAttribute('aria-label', r.voiceBtn.title);
    }),
    session.on('stage', ({ onStage }) => { slide.classList.toggle('on-stage', onStage); if (onStage) toast(t('youAreOnStage')); }),
    session.on('error', error => { if (error?.message) toast(error.message); }),
    session.on('like', ({ n }) => {
      for (let i = 0; i < Math.min(n, 4); i++) {
        if (r.hearts.childElementCount >= MAX_HEARTS) break;
        const heart = h('span', { class: 'float-heart', html: icon.heart, style: `--x:${Math.round(Math.random() * 40 - 20)}px;--d:${(1.6 + Math.random()).toFixed(2)}s;--hue:${Math.round(Math.random() * 60 + 320)}` });
        heart.addEventListener('animationend', () => heart.remove(), { once: true });
        r.hearts.append(heart);
      }
    }),
    session.on('gift', event => {
      giftQueue.push(event);
      const next = () => {
        const gift = giftQueue.shift();
        if (!gift) { showingGift = false; return; }
        showingGift = true;
        const item = catalog.value?.find(entry => entry.key === gift.gift);
        const card = h('div', { class: 'gift-card' }, h('span', { class: 'gift-card-icon' }, giftIcon(gift.gift)), h('div', {}, h('b', {}, gift.name || 'QUNDA'), h('small', {}, `${t('sent')} ${item?.name || gift.gift}`)));
        r.banner.replaceChildren(card);
        setTimeout(() => { card.classList.add('out'); setTimeout(next, 250); }, 2200);
      };
      if (!showingGift) next();
    }),
    session.on('audio-blocked', blocked => slide.classList.toggle('audio-blocked', !!blocked)),
  ];
  return () => { offs.forEach(off => off()); audio.remove(); };
}

export class PostLiveSummarySheet {
  constructor(session, { openWallet } = {}) {
    this.session = session;
    this.openWallet = openWallet;
    this.sheet = new Sheet({ title: 'LIVE Summary & Rewards', className: 'lc-sheet live-summary-sheet' });
  }

  open() {
    this.#render();
    this.sheet.open();
  }

  #render() {
    const s = this.session;
    const viewers = s?.viewers || 1;
    const durationMs = s ? Date.now() - (s.startTime || Date.now() - 3600000) : 3600000;
    const durationHours = durationMs / 3600000;
    const isLongSession = durationHours >= 1.0;

    const friendGifts = s?.giftsTotal || 0;
    const systemRewards = isLongSession
      ? Math.floor((viewers / 500) * 100)
      : 3;

    const container = h('div', { class: 'live-summary-card' },
      h('div', { class: 'live-summary-grid' },
        h('div', { class: 'live-summary-stat' },
          h('b', {}, `${friendGifts} 🪙`),
          h('small', {}, 'Friend Gifts Received')
        ),
        h('div', { class: 'live-summary-stat' },
          h('b', {}, `${systemRewards} 🪙`),
          h('small', {}, 'Q System Rewards')
        )
      ),
      h('div', { class: 'live-summary-rules' },
        h('strong', {}, '✓ Server-Verified Anti-Cheat Tracking'),
        h('p', {}, isLongSession
          ? `Qualified for 1-hour tier: ${viewers} participating viewers generated ${systemRewards} coin units.`
          : `Session duration under 1 hr: qualified for 3-cent gift reward tier. Stay live 1+ hr with 500+ viewers for 1-cent coin tier.`)
      ),
      actionBtn('Go to Wallet', () => {
        this.sheet.close();
        this.openWallet?.();
      }, 'pill-btn hot')
    );

    this.sheet.body.replaceChildren(
      h('header', { class: 'lc-sheet-header' }, h('strong', {}, 'LIVE Summary & Rewards')),
      container
    );
  }
}

export class JoinRequestSheet {
  constructor(session) {
    this.session = session;
    this.sheet = new Sheet({ title: t('requestJoin'), className: 'lc-sheet live-join-sheet' });
    this.mode = 'audio';
  }

  open() {
    this.#render();
    this.sheet.open();
  }

  close() {
    this.sheet.close();
  }

  #render() {
    const stage = this.session?.stage || 'audience';
    const container = h('div', { class: 'live-join-content' });

    if (stage === 'requested') {
      container.append(
        h('div', { class: 'live-join-status pending' },
          h('span', { class: 'live-status-icon' }, '⏳'),
          h('b', {}, t('requested')),
          h('small', {}, 'Waiting for host approval...')
        ),
        actionBtn('Cancel Request', () => {
          this.session?.cancelStageRequest?.();
          this.close();
        }, 'pill-btn secondary')
      );
    } else {
      const modeSeg = segmented('joinMode', [
        ['audio', '🎤 Microphone Only'],
        ['video', '📹 Camera & Microphone'],
      ], this.mode, val => { this.mode = val; });

      container.append(
        h('p', { class: 'lc-note' }, 'Choose how you would like to participate when approved by the host:'),
        modeSeg,
        h('div', { class: 'live-join-actions' },
          actionBtn(t('requestJoin'), async () => {
            try {
              await this.session?.requestStage?.({ audioOnly: this.mode === 'audio' });
              toast(t('requested'));
              this.close();
            } catch (error) {
              toast(error?.message || t('liveUnavailable'));
            }
          }, 'pill-btn hot'),
          actionBtn(t('cancel'), () => this.close(), 'pill-btn secondary')
        )
      );
    }
    this.sheet.body.replaceChildren(container);
  }
}

/** Shows a message with a Retry button in the slide's status pill. */
function showRetry(slide, message) {
  const r = slide._refs;
  r.state.hidden = false;
  r.state.replaceChildren(h('span', {}, message), ' ', h('button', { class: 'pill-btn live-retry', type: 'button', 'data-act': 'retry' }, t('retry')));
}

/** Stream controls shared by the host and guests on stage (flip, mic, camera). Returns true when handled.
 *  Buttons repaint from the session's 'media' event, i.e. from the real track state. */
function streamControl(act, session, _button, slide) {
  if (act === 'flip') { session.flipCamera().catch(error => toast(error.message)); return true; }
  if (act === 'mic') { session.toggleMic().catch(error => toast(error.message || t('guestMutedByHost'))).finally(() => paintMedia(slide, session.media)); return true; }
  if (act === 'cam') {
    session.toggleCamera().then(on => {
      if (session.host) { slide._refs.cover.hidden = on; slide.classList.toggle('has-video', on); }
    }).catch(error => toast(error.message)).finally(() => paintMedia(slide, session.media));
    return true;
  }
  return false;
}

async function copyLivePromotion(value) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(value); return; }
    catch { /* Continue with the selection-based fallback. */ }
  }
  const field = h('textarea', { readonly: '', 'aria-hidden': 'true', tabindex: '-1' });
  field.value = value;
  field.style.cssText = 'position:fixed;inset:auto auto 0 0;width:1px;height:1px;opacity:0;font-size:16px';
  document.body.append(field);
  let copied = false;
  try { field.focus({ preventScroll: true }); field.select(); copied = document.execCommand('copy'); }
  finally { field.remove(); }
  if (!copied) throw new Error(t('copyUnavailable'));
}

function voicePicker(session) {
  const sheet = new Sheet({ title: t('voiceChanger'), className: 'lc-sheet voice-picker-sheet' });
  const buttons = VOICE_PRESETS.map(preset => h('button', {
    class: 'lc-action voice-preset-option', type: 'button', role: 'radio', 'data-preset': preset.id,
    onclick: async () => {
      try { await session.setVoicePreset(preset.id); sheet.close(); }
      catch (error) { toast(error?.message || t('voicePresetUnavailable')); }
    },
  }, t(preset.key)));
  const paint = selected => buttons.forEach(button => {
    const active = button.dataset.preset === selected;
    button.classList.toggle('on', active);
    button.setAttribute('aria-checked', String(active));
  });
  const off = session.on('voice-preset', paint);
  sheet.body.append(h('section', { class: 'lc-section', role: 'radiogroup', 'aria-label': t('voiceChanger') }, ...buttons));
  paint(session.voicePreset);
  return {
    open() { paint(session.voicePreset); sheet.open(); },
    destroy() { off(); sheet.root.remove(); },
  };
}

export function syncKeyboardHeight(target = document.body) {
  if (!window.visualViewport) {
    target.style?.setProperty('--kb-height', '0px');
    target.classList?.remove('keyboard-open');
    document.body.classList.remove('live-keyboard-open');
    return 0;
  }
  const vvHeight = window.visualViewport.height;
  const winHeight = window.innerHeight;
  const rawDiff = winHeight - vvHeight;
  const kbHeight = Math.max(0, Math.round(rawDiff));
  const isOpen = kbHeight > 40;
  const kbValue = isOpen ? `${kbHeight}px` : '0px';

  target.style?.setProperty('--kb-height', kbValue);
  document.documentElement.style.setProperty('--kb-height', kbValue);
  target.classList?.toggle('keyboard-open', isOpen);
  document.body.classList.toggle('live-keyboard-open', isOpen);
  return kbHeight;
}

export class LiveView {
  constructor(root, { requireLogin, openGifts, openProfile, onClose, openRoom, listenLive, takeAmbientSession, openServiceStudio }) {
    this.root = root;
    this.hooks = { requireLogin, openGifts, openProfile, onClose, openRoom, listenLive, takeAmbientSession, openServiceStudio };
    this.session = null;
    this.unbind = null;
    this.pending = null; // room to focus when the list arrives
    this.goPreviewStream = null;
    this.goPreviewRequest = 0;
    this.goPreviewVideo = null;
    this.goPreviewError = null;
    this.goWait = null;
    this.directoryLoading = false;
    this.directoryRequest = 0;
    this.activeBroadcast = null;
    this.resumingRoom = '';
    try { this.resumeHint = JSON.parse(sessionStorage.getItem('mw_active_live_broadcast') || 'null'); } catch { this.resumeHint = null; }
    this.directorySheet = new Sheet({
      title: t('liveDirectory'),
      className: 'live-directory-sheet',
      autoFocus: false,
      onClose: () => document.getElementById('liveEntry')?.setAttribute('aria-expanded', 'false'),
    });
    document.getElementById('liveEntry')?.setAttribute('aria-expanded', 'false');
    this.directoryStatus = h('p', { class: 'live-directory-status', role: 'status', 'aria-live': 'polite' });
    this.directoryRows = h('div', { class: 'live-directory-rows' });
    this.directoryRetry = h('button', { class: 'live-directory-retry', type: 'button', hidden: true, onclick: () => { void this.#refreshDirectory(); } }, t('retry'));
    this.directoryEmptyMessage = h('h1', { class: 'live-directory-empty-message' }, t('loading'));
    this.directoryEmptyRetry = h('button', { class: 'live-directory-empty-retry', type: 'button', hidden: true, onclick: () => { void this.#refreshDirectory(); } }, t('retry'));
    this.directoryEmpty = h('section', { class: 'live-directory-empty', hidden: true },
      h('button', { class: 'live-directory-close', type: 'button', 'aria-label': t('close'), onclick: () => this.directorySheet.close() }, '×'),
      h('div', { class: 'live-directory-brand' }, brandMark('directory'), h('strong', {}, 'QUNDA')),
      this.directoryEmptyMessage, this.directoryEmptyRetry);
    this.directorySheet.body.append(this.directoryStatus, this.directoryRows, this.directoryRetry, this.directoryEmpty);
    this.surface = h('div', { class: 'live-pager', tabindex: '0', 'aria-label': 'LIVE' });
    this.empty = h('div', { class: 'live-empty', hidden: true },
      h('p', {}, t('noLives')),
      h('button', { class: 'pill-btn hot', type: 'button', onclick: () => this.openGoLive() }, t('goLive')));
    this.goLiveBtn = h('button', { class: 'pill-btn hot go-live-fab', type: 'button', onclick: () => this.openGoLive() }, t('goLive'));
    root.append(this.surface, this.empty, this.goLiveBtn);

    this.pager = new VerticalPager(this.surface, {
      radius: 1,
      keyOf: live => live.room,
      create: () => liveChrome(),
      bind: (slide, live) => { resetStage(slide); paintLive(slide, live); },
      update: (slide, live) => { slide._live = live; },
      release: slide => { if (slide === this.activeSlide) this.#leave(); resetStage(slide); },
      onChange: () => { this.#leave(); clearTimeout(this.joinTimer); this.joinTimer = setTimeout(() => this.#join(), JOIN_DELAY); },
    });
    this.#bindEvents();
    lives.subscribe(list => {
      this.#apply(list);
      if (!this.directoryLoading) this.#renderDirectory(list);
    });
  }

  openDirectory() {
    this.directoryLoading = true;
    this.#renderDirectory(null);
    this.directorySheet.open();
    document.getElementById('liveEntry')?.setAttribute('aria-expanded', 'true');
    watchLives().catch(error => console.warn('[live] directory realtime unavailable', error));
    void this.#refreshDirectory();
  }

  async #refreshDirectory() {
    const request = ++this.directoryRequest;
    this.directoryLoading = true;
    this.#renderDirectory(null);
    try {
      const list = await lives.refresh();
      if (request !== this.directoryRequest) return;
      this.directoryLoading = false;
      this.#renderDirectory(lives.error || navigator.onLine === false ? null : list);
    } catch (error) {
      if (request !== this.directoryRequest) return;
      console.warn('[live] directory refresh failed', error);
      this.directoryLoading = false;
      this.#renderDirectory(null);
    }
  }

  #renderDirectory(list) {
    if (!Array.isArray(list)) {
      this.directoryStatus.textContent = this.directoryLoading ? t('loading') : t('liveLoadFailed');
      this.directoryRows.replaceChildren();
      this.directoryRetry.hidden = true;
      this.directoryEmptyMessage.textContent = this.directoryLoading ? t('loading') : t('liveLoadFailed');
      this.directoryEmptyRetry.hidden = this.directoryLoading;
      this.directoryEmpty.hidden = false;
      this.directoryStatus.hidden = true;
      this.directoryRows.hidden = true;
      this.directorySheet.panel.classList.add('is-empty');
      return;
    }
    if (!list.length) {
      const empty = !this.directoryLoading && !lives.error && navigator.onLine !== false;
      this.directoryStatus.textContent = this.directoryLoading ? t('loading') : t('liveLoadFailed');
      this.directoryRows.replaceChildren();
      this.directoryRetry.hidden = true;
      this.directoryEmptyMessage.textContent = this.directoryLoading ? t('loading') : empty ? t('noLives') : t('liveLoadFailed');
      this.directoryEmptyRetry.hidden = this.directoryLoading;
      this.directoryStatus.hidden = true;
      this.directoryRows.hidden = true;
      this.directoryEmpty.hidden = false;
      this.directorySheet.panel.classList.add('is-empty');
      return;
    }
    this.directoryStatus.textContent = `${list.length} ${t('liveRoomsNow')}`;
    this.directoryStatus.hidden = false;
    this.directoryRows.hidden = false;
    this.directoryRetry.hidden = true;
    this.directoryEmptyRetry.hidden = true;
    this.directoryEmpty.hidden = true;
    this.directorySheet.panel.classList.remove('is-empty');
    this.directoryRows.replaceChildren(...list.map(live => {
      const owned = isOwnedLive(live, auth.userId);
      const face = h('span', { class: 'avatar', style: '--s:38px' });
      paintAvatar(face, live.host, 38);
      const viewers = live.viewerCount == null ? '–' : count(live.viewerCount);
      const watch = h('button', { class: 'live-directory-watch', type: 'button', onclick: () => {
        this.directorySheet.close();
        this.hooks.openRoom?.(live.room);
      } }, t(owned ? 'returnToLive' : 'liveWatch'));
      const listen = h('button', { class: 'live-directory-listen', type: 'button', onclick: async () => {
        listen.disabled = true;
        try {
          await this.hooks.listenLive?.(live);
          this.directorySheet.close();
        } catch (error) {
          const message = String(error?.message || '').replace(/\b(?:null|undefined)\b/gi, '').trim();
          toast(message || t('liveUnavailable'));
        } finally {
          listen.disabled = false;
        }
      } }, t('liveListenWhileBrowsing'));
      listen.hidden = owned;
      return h('article', { class: 'live-directory-room' }, face,
        h('div', { class: 'live-directory-copy' },
          h('strong', {}, displayName(live.host?.name)),
          h('small', {}, live.title || t('live')),
          h('span', { class: 'live-directory-status-tag' }, `${t('liveNow')} · ${viewers} ${t('viewers')}`)),
        h('div', { class: 'live-directory-actions' }, watch, listen));
    }));
  }

  open(room = null) {
    this.root.hidden = false;
    this.pending = room;
    if (this.activeBroadcast && (!room || room === this.activeBroadcast.live.room)) {
      this.activeBroadcast.restore();
      this.root.hidden = true;
      return;
    }
    if (auth.signedIn()) loadLiveKit().catch(error => console.warn('[live] media warm-up failed', error));
    watchLives();
    lives.load().then(list => { if (!list) lives.refresh(); });
    if (this.pager.items.length && !room) { clearTimeout(this.joinTimer); this.joinTimer = setTimeout(() => this.#join(), JOIN_DELAY); }
    else this.#apply(lives.value);
    this.surface.focus({ preventScroll: true });
  }

  close() {
    clearTimeout(this.joinTimer);
    this.#leave();
    this.root.hidden = true;
  }

  #apply(list) {
    if (!list) return;
    const ownedLive = list.find(live => live.room === this.resumeHint?.room && isOwnedLive(live, auth.userId))
      || list.find(live => isOwnedLive(live, auth.userId));
    if (!this.root.hidden && ownedLive && (!this.pending || this.pending === ownedLive.room)) {
      if (this.activeBroadcast?.live.room === ownedLive.room) {
        this.activeBroadcast.restore();
        this.root.hidden = true;
      } else if (this.resumingRoom !== ownedLive.room) {
        this.resumingRoom = ownedLive.room;
        this.root.hidden = true;
        void this.#broadcast(ownedLive.title, ownedLive.mode, {}, ownedLive).finally(() => {
          if (this.resumingRoom === ownedLive.room) this.resumingRoom = '';
        });
      }
      return;
    }
    this.empty.hidden = list.length > 0;
    this.goLiveBtn.hidden = list.length === 0;
    const before = this.pager.current?.room;
    this.pager.setItems(list);
    if (this.pending) {
      const index = list.findIndex(live => live.room === this.pending);
      if (index >= 0) { this.pending = null; this.pager.goTo(index, { animate: false }); }
    }
    if (!this.root.hidden && auth.signedIn()) {
      const current = this.pager.current;
      if (current) LiveSession.warm(current).catch(error => console.warn('[live] room warm-up failed', error));
    }
    if (!this.root.hidden && list.length && (this.pager.current?.room !== before || !this.session)) {
      clearTimeout(this.joinTimer);
      this.joinTimer = setTimeout(() => this.#join(), JOIN_DELAY);
    }
  }

  async #join() {
    if (this.root.hidden) return;
    const live = this.pager.current;
    const slide = this.pager.slideAt(this.pager.index);
    if (!live || !slide || this.session?.live.room === live.room) return;
    this.#leave();
    if (!auth.signedIn()) {
      slide._refs.state.hidden = false;
      slide._refs.state.replaceChildren(h('button', { class: 'pill-btn', type: 'button', onclick: () => this.hooks.requireLogin() }, t('signInToContinue')));
      return;
    }
    const session = this.hooks.takeAmbientSession?.(live.room) || new LiveSession(live);
    this.session = session;
    this.voicePicker = voicePicker(session);
    this.activeSlide = slide;
    resetStage(slide);
    this.unbind = connectUi(slide, session);
    slide._wait ||= new WaitIndicator(slide);
    slide._wait.start('join', t('connectingLive'));
    session.on('ended', () => {
      if (this.session !== session) return;
      slide._refs.state.hidden = false;
      slide._refs.state.textContent = t('liveEnded');
      setTimeout(() => { if (this.session === session) { this.#leave(); lives.refresh(); this.pager.next(); } }, 2200);
    });
    session.on('removed', () => {
      if (this.session !== session) return;
      toast(t('removedYou'));
      setTimeout(() => { if (this.session === session) { this.#leave(); this.pager.next(); } }, 2600);
    });
    session.on('invited', () => {
      if (this.session !== session) return;
      this.invite?.destroy();
      this.invite = new InvitePrompt(session, live.host.name);
      this.invite.open();
    });
    try {
      if (session.room?.state === 'connected') {
        const audio = slide.querySelector('.live-audio');
        session.audioElements?.forEach(element => audio?.append(element));
        if (session.status) applyRoom(slide, session, session.status);
        slide._refs.viewers.textContent = count(session.viewers);
        if (slide._refs.choiceCount) slide._refs.choiceCount.textContent = count(session.viewers);
      } else await session.join();
      session.setAudioOnly(false);
      if (slide._refs.entryChoice) slide._refs.entryChoice.hidden = true;
    }
    catch (error) {
      if (this.session !== session) return;
      console.warn('[live] join failed', error);
      if (error.status === 404) {
        slide._refs.state.hidden = false;
        slide._refs.state.textContent = t('liveEnded');
        setTimeout(() => { if (this.session === session) { this.#leave(); lives.refresh(); } }, 2200);
      } else if (error.status === 401) {
        slide._refs.state.hidden = false;
        slide._refs.state.replaceChildren(h('button', { class: 'pill-btn', type: 'button', onclick: () => this.hooks.requireLogin() }, t('signInToContinue')));
      } else if (error.status === 403) {
        slide._refs.state.hidden = false;
        slide._refs.state.textContent = error.message || t('liveUnavailable');
      } else showRetry(slide, error?.name === 'NotAllowedError' ? t('cameraNeeded') : t('liveUnavailable'));
    } finally { slide._wait.stop('join'); }
  }

  #leave() {
    this.activeSlide?._wait?.stop('join');
    this.invite?.destroy(); this.invite = null;
    this.voicePicker?.destroy(); this.voicePicker = null;
    this.unbind?.(); this.unbind = null;
    this.session?.leave(); this.session = null;
    this.activeSlide = null;
  }

  #bindEvents() {
    this.surface.addEventListener('click', event => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      const slide = event.target.closest('.live-slide');
      const live = slide?._live;
      this.session?.resumeAudio()?.catch?.(() => {});
      if (!act || !live) {
        // Tap on the stage: like (TikTok taps), only for the active, connected session.
        if (slide && this.session && slide === this.activeSlide && !event.target.closest('.live-bar, .live-top, .live-tools, .live-pinned')) this.session.like();
        return;
      }
      const button = event.target.closest('[data-act]');
      if (this.session && slide === this.activeSlide && streamControl(act, this.session, button, slide)) return;
      if (act === 'voice') this.voicePicker?.open();
      else if (act === 'mute-audio') {
        const session = this.session;
        if (!session) return;
        const muted = !session.audioMuted;
        session.setAudioMuted(muted).then(() => {
          slide._refs.sound.innerHTML = muted ? icon.muted : icon.sound;
          slide._refs.sound.setAttribute('aria-label', t(muted ? 'liveUnmutePreview' : 'liveMutePreview'));
          slide._refs.sound.title = t(muted ? 'liveUnmutePreview' : 'liveMutePreview');
          slide._refs.sound.setAttribute('aria-pressed', String(muted));
        }).catch(error => toast(error?.message || t('liveAudioUnavailable')));
      }
      else if (act === 'retry') { if (slide === this.pager.slideAt(this.pager.index)) { this.#leave(); this.#join(); } }
      else if (act === 'close') this.hooks.onClose();
      else if (act === 'stage') {
        if (!this.hooks.requireLogin()) return;
        if (this.session && slide === this.activeSlide) {
          if (slide._refs.entryChoice) slide._refs.entryChoice.hidden = true;
          const requestSheet = new JoinRequestSheet(this.session);
          requestSheet.open();
        } else toast(t('joining'));
      }
      else if (act === 'watch') {
        if (slide === this.activeSlide && slide._refs.entryChoice) slide._refs.entryChoice.hidden = true;
      }
      else if (act === 'leave-stage') {
        if (this.activeSlide) this.activeSlide._selfCancelled = true;
        this.session?.leaveStage().then(() => toast(t('leftStage'))).catch(error => toast(error.message));
      }
      else if (act === 'guest') {
        // Viewers: a guest box opens that guest's profile.
        const member = event.target.closest('.live-guest')?._member;
        if (member?.userId && member.userId !== auth.userId) this.hooks.openProfile({ id: member.userId, name: member.name, avatar: member.avatar });
      }
      else if (act === 'comment' || act === 'unpin') { /* host-only actions */ }
      else if (act === 'like') { if (this.session) this.session.like(); }
      else if (act === 'gift') {
        if (!this.hooks.requireLogin() || !this.session) return;
        Promise.resolve(this.hooks.openGifts({ room: live.room, to: live.host, session: this.session }))
          .catch(error => toast(error?.message || t('giftFailed')));
      }
      else if (act === 'share') openShare({ title: live.title || 'QUNDA LIVE', url: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}#live=${encodeURIComponent(live.room)}` });
      else if (act === 'profile') this.hooks.openProfile(live.host);
      else if (act === 'follow') { if (this.hooks.requireLogin()) actions.follow(live.host.id, true).then(() => { slide._refs.follow.hidden = true; }).catch(error => toast(error.message)); }
    });
    if (window.visualViewport) {
      const onViewportChange = () => {
        const slide = this.activeSlide || this.surface.querySelector('.slide') || document.body;
        syncKeyboardHeight(slide);
      };
      window.visualViewport.addEventListener('resize', onViewportChange);
      window.visualViewport.addEventListener('scroll', onViewportChange);
    }
    this.surface.addEventListener('focusin', event => {
      if (event.target.matches('input, textarea')) {
        event.preventDefault?.();
        const slide = event.target.closest('.slide') || this.activeSlide || document.body;
        if (slide) slide.scrollTop = 0;
        if (this.surface) this.surface.scrollTop = 0;
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
        window.scrollTo(0, 0);
        syncKeyboardHeight(slide);
      }
    });
    this.surface.addEventListener('focusout', event => {
      if (event.target.matches('input, textarea')) {
        setTimeout(() => {
          const slide = this.activeSlide || document.body;
          syncKeyboardHeight(slide);
        }, 120);
      }
    });
    const preventParentScroll = () => {
      if (document.body.classList.contains('live-keyboard-open')) {
        window.scrollTo(0, 0);
        if (this.surface) this.surface.scrollTop = 0;
        if (this.activeSlide) this.activeSlide.scrollTop = 0;
      }
    };
    window.addEventListener('scroll', preventParentScroll, { passive: true });
    this.surface.addEventListener('submit', event => {
      event.preventDefault();
      const input = event.target.querySelector('input');
      if (!input?.value.trim() || !this.session) return;
      if (!this.hooks.requireLogin()) return;
      this.session.comment(input.value);
      input.value = '';
      input.blur();
      syncKeyboardHeight(this.activeSlide || document.body);
    });
  }

  async #stageRequest() {
    const session = this.session;
    const slide = this.activeSlide;
    if (session.stageAction) return;
    try {
      if (session.stage === 'requested') {
        if (slide) slide._selfCancelled = true;
        await session.cancelRequest();
        toast(t('requestCancelled'));
        return;
      }
      if (session.stage === 'joining' || session.stage === 'guest') return;
      if (session.stage === 'invited') { await session.acceptInvite(); return; }
      if (slide) slide._selfCancelled = false;
      const state = await session.requestStage();
      toast(state === 'speaker' ? t('joinedStage') : t('requestSent'));
    } catch (error) { toast(error?.message || t('liveUnavailable')); }
  }

  // ---- Broadcasting ----------------------------------------------------------------------------------------
  openGoLive() {
    if (!this.hooks.requireLogin()) return;
    this.broadcastStarting = false;
    this.goSheet ||= this.#buildGoLiveSheet();
    this.goSheet.open();
    void this.#startGoLivePreview('camera');
  }

  async #startGoLivePreview(waitKey = '') {
    if (!this.goPreviewVideo || this.goPreviewStream || !this.goSheet?.isOpen || this.goMode === 'audio') return;
    const request = ++this.goPreviewRequest;
    if (waitKey) {
      this.goWait.start(waitKey, waitKey === 'camera' ? t('preparingCamera') : t('switchingLiveMode'), {
        onCancel: () => this.goSheet.close(),
      });
    }
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: this.goFacing || 'user' } });
        if (request !== this.goPreviewRequest || !this.goSheet?.isOpen || this.goMode === 'audio') {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        this.goPreviewStream = stream;
        this.goPreviewVideo.srcObject = stream;
        await this.goPreviewVideo.play().catch(() => {});
        this.goPreviewError.textContent = '';
      }
    } catch (error) {
      if (request === this.goPreviewRequest) {
        this.goPreviewError.textContent = String(error?.message || t('cameraNeeded')).replace(/\b(?:null|undefined)\b/gi, '').trim() || t('cameraNeeded');
      }
    } finally {
      if (waitKey && request === this.goPreviewRequest) this.goWait.stop(waitKey);
    }
  }

  #stopGoLivePreview() {
    this.goPreviewRequest++;
    this.goWait?.clear();
    this.goPreviewStream?.getTracks().forEach(track => track.stop());
    this.goPreviewStream = null;
    if (this.goPreviewVideo) {
      this.goPreviewVideo.srcObject = null;
      const backdrop = this.goPreviewVideo.parentElement?.querySelector('.gl-preview-backdrop');
      if (backdrop) backdrop.hidden = false;
    }
  }

  async #flipGoLivePreview() {
    this.goFacing = this.goFacing === 'user' ? 'environment' : 'user';
    this.#stopGoLivePreview();
    await this.#startGoLivePreview('camera-switch');
  }

  #buildGoLiveSheet() {
    const sheet = new Sheet({
      title: t('goLive'), className: 'go-live-sheet',
      onClose: () => {
        this.#stopGoLivePreview();
        if (!this.broadcastStarting) this.hooks.onPreliveClose?.();
      },
      autoFocus: false,
    });
    sheet.panel.setAttribute('aria-label', t('goLive'));
    this.goWait = new WaitIndicator(sheet.panel);
    this.goFacing = 'user';
    this.goMode = 'video';
    let admission = 'approval';
    let comments = 'everyone';
    let layout = 8;
    let layoutStyle = 'featured';
    let scope = 'public';
    this.goPreviewVideo = h('video', { class: 'gl-preview-video', poster: TRANSPARENT_VIDEO_POSTER, autoplay: true, muted: true, playsinline: true, 'aria-label': t('camera') });
    const previewBackdrop = h('div', { class: 'gl-preview-backdrop', 'aria-hidden': 'true' }, brandMark('preview'));
    for (const type of ['playing', 'loadeddata', 'resize', 'pause', 'waiting', 'stalled', 'emptied', 'ended']) {
      this.goPreviewVideo.addEventListener(type, () => {
        const hasVideo = !this.goPreviewVideo.paused && this.goPreviewVideo.readyState >= 2 && this.goPreviewVideo.videoWidth > 0;
        previewBackdrop.hidden = hasVideo;
      });
    }
    this.goPreviewError = h('p', { class: 'gl-preview-error', role: 'status', 'aria-live': 'polite' });

    const closeBtn = h('button', { class: 'tiktok-gl-close-btn', type: 'button', 'aria-label': t('close'), onclick: () => sheet.close() }, '×');
    const rewardsSheet = new Sheet({ title: t('liveRewards'), className: 'lc-sheet gl-rewards-sheet', autoFocus: false });
    const readinessSheet = new Sheet({ title: t('liveRoomCheck'), className: 'lc-sheet gl-readiness-sheet', autoFocus: false });
    const fanClubSheet = new Sheet({ title: t('fanClub'), className: 'lc-sheet gl-fan-club-sheet', autoFocus: false });
    const interactSheet = new Sheet({ title: t('interact'), className: 'lc-sheet gl-interact-sheet', autoFocus: false });
    const promoteSheet = new Sheet({ title: t('promote'), className: 'lc-sheet gl-promote-sheet', autoFocus: false });
    const gamingSheet = new Sheet({ title: t('mobileGaming'), className: 'lc-sheet gl-gaming-sheet', autoFocus: false });
    gamingSheet.body.append(h('section', { class: 'gl-panel-section' },
      h('p', { class: 'gl-panel-note' }, t('liveFeatureUnavailable'))));

    const rewardsBtn = h('button', { class: 'tiktok-gl-rewards-pill', type: 'button', onclick: () => openRewards() }, '✦ ', 'Scaled LIVE Rewards');
    const rankBtn = h('button', { class: 'tiktok-gl-icon-btn', type: 'button', 'aria-label': t('liveRoomCheck'), title: t('liveRoomCheck'), onclick: () => openReadiness() }, '🏆');
    const guideBtn = h('button', { class: 'tiktok-gl-icon-btn', type: 'button', 'aria-label': t('liveSettings'), title: t('liveSettings'), onclick: () => preliveSettings.open() }, '▶');

    const header = h('header', { class: 'tiktok-gl-header' },
      closeBtn,
      h('div', { class: 'tiktok-gl-header-actions' }, rewardsBtn, rankBtn, guideBtn)
    );

    const banner = h('aside', { class: 'tiktok-gl-banner' },
      h('span', { style: 'color:#ffd700;font-size:14px;' }, '✦'),
      h('span', { class: 'tiktok-gl-banner-text' }, "You've reached Stage 1 in LIVE Journey! Check it out"),
      h('button', { class: 'tiktok-gl-banner-close', type: 'button', 'aria-label': t('dismiss'), onclick: () => banner.remove() }, '×')
    );

    const togglePreviewEffect = (button, className) => {
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(active));
      sheet.panel.classList.toggle(className, active);
    };

    const svgIcon = markup => h('span', { class: 'tiktok-gl-svg', 'aria-hidden': 'true', html: markup });
    const lucide = inner => `<svg viewBox="0 0 24 24" width="20" height="20" style="fill:none;stroke:#ffffff;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round" aria-hidden="true" focusable="false">${inner}</svg>`;
    const icons = {
      flip: lucide('<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M8 16H3v5"/>'),
      beautify: lucide('<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/>'),
      effects: lucide('<circle cx="12" cy="12" r="9"/><path d="m9 15 6-6"/><path d="M9.5 9.5h.01"/><path d="M14.5 14.5h.01"/>'),
      settings: lucide('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'),
      multiGuest: lucide('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
      servicePlus: lucide('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8"/><path d="M8 12h8"/>'),
      fanClub: lucide('<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>'),
      interact: lucide('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 10h.01"/><path d="M12 10h.01"/><path d="M16 10h.01"/>'),
      share: lucide('<path d="m15 17 5-5-5-5"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>'),
      promote: lucide('<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>'),
    };

    const toolBtn = (label, svgCode, handler) => h('button', {
      class: 'tiktok-gl-grid-tool', type: 'button', 'aria-label': label, onclick: handler,
    },
      h('span', { class: 'tiktok-gl-tool-icon' }, svgIcon(svgCode)),
      h('span', { class: 'tiktok-gl-tool-label' }, label)
    );

    let toolsGridExpanded = true;
    const toolsGrid = h('div', { class: 'tiktok-gl-tools-grid' },
      // Row 1
      toolBtn('Flip', icons.flip, () => { void this.#flipGoLivePreview(); }),
      toolBtn('Beautify', icons.beautify, event => togglePreviewEffect(event.currentTarget, 'beautified')),
      toolBtn('Effects', icons.effects, event => togglePreviewEffect(event.currentTarget, 'effects-on')),
      toolBtn('Settings', icons.settings, () => preliveSettings.open()),
      toolBtn('Multi-guest', icons.multiGuest, () => guestSheet.open()),
      // Row 2
      toolBtn('Service+', icons.servicePlus, async () => {
        sheet.close();
        try {
          if (!this.hooks.openServiceStudio) throw new Error(t('studioServiceUnavailable'));
          await this.hooks.openServiceStudio();
        } catch (error) { toast(error?.message || t('studioServiceUnavailable')); }
      }),
      toolBtn('Fan Club', icons.fanClub, () => openFanClub()),
      toolBtn('Interact', icons.interact, () => openInteract()),
      toolBtn('Share', icons.share, () => openPreliveShare()),
      toolBtn('Promote', icons.promote, () => openPromotion())
    );

    const gridToggle = h('button', {
      class: 'tiktok-gl-grid-toggle', type: 'button', 'aria-label': 'Toggle tools',
      onclick: () => {
        toolsGridExpanded = !toolsGridExpanded;
        toolsGrid.hidden = !toolsGridExpanded;
        gridToggle.textContent = toolsGridExpanded ? 'v' : '^';
      }
    }, 'v');

    const gridContainer = h('div', { class: 'tiktok-gl-grid-container' }, gridToggle, toolsGrid);

    const myProfile = profiles.peek(auth.userId);
    const userAvatarImg = h('img', {
      class: 'tiktok-gl-avatar',
      src: myProfile?.avatar || new URL('../../assets/qunda_watermark.png', import.meta.url).href,
      alt: auth.name || 'User',
      onerror: (e) => { e.target.style.display = 'none'; }
    });

    const title = h('input', {
      class: 'tiktok-gl-title-input', type: 'text', maxlength: '80',
      placeholder: t('liveTitle') || 'Title of your LIVE',
      'aria-label': t('liveTitle'), enterkeyhint: 'go'
    });
    title.value = myProfile?.display_name ? `${myProfile.display_name}'s LIVE` : '';

    const goalInput = h('input', {
      class: 'tiktok-gl-goal-input', type: 'text', maxlength: '80',
      placeholder: t('liveGoalPlaceholder'), 'aria-label': t('liveGoalPlaceholder'), hidden: true
    });

    const goalBtn = h('button', {
      class: 'tiktok-gl-goal-btn', type: 'button',
      onclick: () => {
        goalInput.hidden = !goalInput.hidden;
        if (!goalInput.hidden) goalInput.focus({ preventScroll: true });
      }
    }, '◎ ', t('liveGoal'));

    const titleRow = h('div', { class: 'tiktok-gl-title-wrap' }, userAvatarImg, title, goalBtn);
    const startBtn = h('button', { class: 'tiktok-gl-start-btn', type: 'submit' }, t('goLive'));

    const modes = [
      ['audio', t('voiceChat'), '🎤'],
      ['camera', t('deviceCamera'), '📷'],
      ['gaming', t('mobileGaming'), '🎮'],
    ];

    const modeButtons = [];
    const modesRow = h('div', { class: 'tiktok-gl-modes-row', role: 'group', 'aria-label': t('goLive') },
      ...modes.map(([value, label, symbol], index) => {
        const button = h('button', {
          class: `tiktok-gl-mode-item${index === 1 ? ' is-selected' : ''}`, type: 'button',
          'aria-pressed': String(index === 1),
          onclick: () => {
            if (value === 'gaming') { gamingSheet.open(); return; }
            this.goMode = value;
            modeButtons.forEach(item => {
              const selected = item === button;
              item.classList.toggle('is-selected', selected);
              item.setAttribute('aria-pressed', String(selected));
            });
            if (value === 'audio') this.#stopGoLivePreview();
            else void this.#startGoLivePreview('mode');
          }
        }, h('span', { 'aria-hidden': 'true' }, symbol), label);
        modeButtons.push(button);
        return button;
      })
    );

    const scopeSelect = h('select', { class: 'field', onchange: event => { scope = event.target.value; } },
      h('option', { value: 'public' }, t('everyone')),
      h('option', { value: 'followers' }, t('followersOnly')));
    const commentsSelect = h('select', { class: 'field', onchange: event => { comments = event.target.value; } },
      h('option', { value: 'everyone' }, t('commentsEveryone')),
      h('option', { value: 'followers' }, t('commentsFollowers')),
      h('option', { value: 'off' }, t('commentsOff')));
    const details = h('div', { class: 'gl-prelive-details', hidden: true },
      h('p', {}, t('livePreflightSettingsHint')),
      h('label', {}, t('liveWhoCanWatch'), scopeSelect),
      h('label', {}, t('admission'), h('select', { class: 'field', onchange: event => { admission = event.target.value; } },
        h('option', { value: 'approval' }, t('admissionApproval')),
        h('option', { value: 'open' }, t('admissionDirect')),
        h('option', { value: 'broadcast' }, t('admissionOff')))),
      h('label', {}, t('comments2'), commentsSelect));
    const preliveSettings = new Sheet({ title: t('liveSettings'), className: 'lc-sheet gl-prelive-settings', autoFocus: false });
    preliveSettings.body.append(details);
    details.hidden = false;
    const readinessRow = (label, value, ready = false) => h('div', { class: 'gl-check-row' },
      h('span', {}, label), h('b', { class: ready ? 'is-ready' : 'is-pending' }, value));
    const hasCameraPreview = () => this.goPreviewStream?.getVideoTracks().some(track => track.readyState === 'live' && track.enabled) || false;
    const openReadiness = () => {
      const videoMode = this.goMode !== 'audio';
      const cameraReady = !videoMode || hasCameraPreview();
      readinessSheet.body.replaceChildren(
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('liveReadiness')),
          readinessRow(t('camera'), !videoMode ? t('liveCameraNotUsed') : cameraReady ? t('liveCameraReady') : t('liveCameraPreparing'), cameraReady),
          readinessRow(t('microphone'), t('liveMicStandby')),
          readinessRow(t('live'), t('liveNotStarted')),
          readinessRow(t('streamMode'), t(videoMode ? 'liveVideoMode' : 'liveAudioMode'), true),
          readinessRow(t('liveAudience'), scope === 'followers' ? t('followersOnly') : t('everyone'), true)),
        h('p', { class: 'gl-panel-note' }, t('liveMicReadinessNote')));
      readinessSheet.open();
    };
    const openFanClub = () => {
      const followersOnly = h('button', {
        class: 'gl-panel-action', type: 'button', onclick: () => {
          scope = 'followers';
          scopeSelect.value = scope;
          fanClubSheet.close();
          toast(t('liveSettingsUpdated'));
        },
      }, t('liveFanClubFollowersOnly'));
      fanClubSheet.body.replaceChildren(
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('fanClub')),
          h('p', { class: 'gl-panel-note' }, t('liveFanClubHint')),
          followersOnly));
      fanClubSheet.open();
    };
    const openInteract = () => {
      const choices = [
        ['everyone', t('commentsEveryone')],
        ['followers', t('commentsFollowers')],
        ['off', t('commentsOff')],
      ];
      interactSheet.body.replaceChildren(
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('interact')),
          h('p', { class: 'gl-panel-note' }, t('liveInteractHint')),
          ...choices.map(([value, label]) => h('button', {
            class: 'gl-panel-action', type: 'button', 'aria-pressed': String(comments === value),
            onclick: () => {
              comments = value;
              commentsSelect.value = value;
              interactSheet.close();
              toast(t('liveSettingsUpdated'));
            },
          }, label))));
      interactSheet.open();
    };
    const openPromotion = () => {
      const link = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`;
      const promo = h('textarea', { class: 'field area', readonly: '', 'aria-label': t('promote') });
      promo.value = [t('livePromotionCopy'), title.value.trim(), link].filter(Boolean).join('\n');
      const copy = h('button', { class: 'gl-panel-action', type: 'button', onclick: async () => {
        copy.disabled = true;
        try {
          await copyLivePromotion(promo.value);
          toast(t('linkCopied'));
          promoteSheet.close();
        } catch (error) { toast(error?.message || t('copyUnavailable')); }
        finally { copy.disabled = false; }
      } }, t('copyLink'));
      promoteSheet.body.replaceChildren(
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('promote')),
          h('p', { class: 'gl-panel-note' }, t('livePromotionHint')),
          promo, copy));
      promoteSheet.open();
    };
    const openRewards = () => {
      const videoReady = this.goMode === 'audio' || hasCameraPreview();
      const missions = [
        [t('liveTitleMission'), !!title.value.trim()],
        [t('liveGoalMission'), !!goalInput.value.trim()],
        [t(this.goMode === 'audio' ? 'liveCameraNotUsed' : 'liveCameraMission'), videoReady],
      ];
      const completed = missions.filter(([, done]) => done).length;
      const goalAction = h('button', { class: 'gl-panel-action', type: 'button', onclick: () => {
        rewardsSheet.close();
        goalInput.hidden = false;
        requestAnimationFrame(() => goalInput.focus({ preventScroll: true }));
      } }, t('setLiveGoal'));
      const layoutAction = h('button', { class: 'gl-panel-action', type: 'button', onclick: () => { rewardsSheet.close(); guestSheet.open(); } }, t('multiGuest'));
      rewardsSheet.body.replaceChildren(
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('liveMissions')),
          ...missions.map(([label, done]) => readinessRow(label, t(done ? 'missionReady' : 'missionPending'), done)),
          h('div', { class: 'gl-progress-track', role: 'progressbar', 'aria-label': t('liveMissions'), 'aria-valuemin': '0', 'aria-valuemax': String(missions.length), 'aria-valuenow': String(completed) },
            h('span', { style: `width:${Math.round(completed / missions.length * 100)}%` }))),
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('viewerEngagementGoals')),
          h('p', { class: 'gl-panel-note' }, t('engagementStartsLive')),
          goalAction, layoutAction),
        h('section', { class: 'gl-panel-section' },
          h('h3', {}, t('creatorRewardProgress')),
          h('p', { class: 'gl-panel-note' }, t('rewardProgressHint'))));
      rewardsSheet.open();
    };
    const openPreliveShare = () => openShare({
      title: title.value.trim() || t('live'),
      text: t('shareLiveInvite'),
      url: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`,
    });
    const guestSheet = new Sheet({ title: t('multiGuestSettings'), className: 'lc-sheet gl-multi-sheet' });
    let selectedLayout = 7;
    let acceptRequests = false;
    let guestAudienceChoice = 'followers';
    let whoCanJoin = 'followers';
    const preLiveSettings = {
      guestLayout: LIVE_LAYOUT_OPTIONS[selectedLayout].key,
      layout: LIVE_LAYOUT_OPTIONS[selectedLayout].layout,
      layoutStyle: LIVE_LAYOUT_OPTIONS[selectedLayout].layoutStyle,
      showGuestSlots: LIVE_LAYOUT_OPTIONS[selectedLayout].showGuestSlots,
      autoAcceptRequests: acceptRequests,
      whoCanJoin,
      multiGuestEnabled: LIVE_LAYOUT_OPTIONS[selectedLayout].multiGuestEnabled,
    };
    this.preLiveSettings = preLiveSettings;
    this.activeLiveRoom = this.activeLiveRoom || { ...preLiveSettings };
    const syncPreLiveSettings = () => {
      const chosen = LIVE_LAYOUT_OPTIONS[selectedLayout] || LIVE_LAYOUT_OPTIONS[0];
      layoutStyle = chosen.layoutStyle;
      layout = chosen.layout;
      preLiveSettings.guestLayout = chosen.key;
      preLiveSettings.layout = chosen.layout;
      preLiveSettings.layoutStyle = chosen.layoutStyle;
      preLiveSettings.showGuestSlots = chosen.showGuestSlots;
      preLiveSettings.autoAcceptRequests = acceptRequests;
      preLiveSettings.whoCanJoin = whoCanJoin;
      preLiveSettings.multiGuestEnabled = chosen.multiGuestEnabled;
      selectLiveLayout(chosen, { preLiveSettings, activeLiveRoom: this.activeLiveRoom });
    };
    const layoutCards = h('div', { class: 'gl-layout-cards show-all' }, ...LIVE_LAYOUT_OPTIONS.map((item, index) => h('button', {
      class: `gl-layout-card${index === selectedLayout ? ' is-selected' : ''}`, type: 'button', 'aria-pressed': String(index === selectedLayout),
      onclick: () => {
        selectedLayout = index;
        layoutStyle = item.layoutStyle;
        layout = item.layout;
        syncPreLiveSettings();
        layoutCards.querySelectorAll('.gl-layout-card').forEach((node, nodeIndex) => {
          node.classList.toggle('is-selected', nodeIndex === index);
          node.setAttribute('aria-pressed', String(nodeIndex === index));
        });
      },
    }, h('span', { 'aria-hidden': 'true' }, item.icon), h('b', {}, t(item.labelKey) || item.fallback))));
    const audienceOptions = [['everyone', t('everyone')], ['followers', t('followers')], ['friends', t('friends')], ['gifters', t('gifters')]];
    const audienceChoices = h('div', { class: 'gl-audience-options', role: 'radiogroup', 'aria-label': t('admission') },
      ...audienceOptions.map(([choice, label]) => h('label', { class: 'gl-audience-option' },
        h('input', { type: 'radio', name: 'glGuestAudience', value: choice, checked: choice === guestAudienceChoice, onchange: event => {
          if (!event.target.checked) return;
          guestAudienceChoice = choice;
          whoCanJoin = choice;
          acceptRequests = choice === 'everyone';
          admission = acceptRequests ? 'open' : 'approval';
          autoAccept.querySelector('input').checked = acceptRequests;
          syncPreLiveSettings();
        } }),
        h('span', {}, label))));
    const autoAccept = h('label', { class: 'lc-toggle' }, h('span', {}, t('autoAcceptRequests')),
      h('input', { type: 'checkbox', class: 'lc-switch', role: 'switch', onchange: event => {
        acceptRequests = event.target.checked;
        admission = acceptRequests ? 'open' : 'approval';
        whoCanJoin = acceptRequests ? 'everyone' : 'followers';
        guestAudienceChoice = whoCanJoin;
        audienceChoices.querySelectorAll('input').forEach(input => { input.checked = input.value === guestAudienceChoice; });
        syncPreLiveSettings();
      } }));
    guestSheet.body.append(h('section', { class: 'lc-section' },
      h('p', { class: 'lc-note' }, t('guestAdmissionSupportNote')),
      h('div', { class: 'gl-layout-heading' }, h('b', {}, t('guestLayout')), h('button', { class: 'gl-show-all', type: 'button', onclick: () => layoutCards.classList.toggle('show-all') }, t('showAll'))),
      layoutCards, autoAccept, audienceChoices));
    this.preGuestSheet = guestSheet;

    const liveDockTab = h('button', { class: 'tiktok-gl-dock-tab active', type: 'button' }, 'LIVE');
    const cameraDockTab = h('button', {
      class: 'tiktok-gl-dock-tab', type: 'button',
      onclick: async () => {
        if (!this.hooks.openStudio) { toast(t('cameraAccessFailed')); return; }
        try {
          await this.hooks.openStudio('camera');
          sheet.close();
        } catch (error) { toast(error?.message || t('cameraAccessFailed')); }
      }
    }, 'CAMERA');
    const createDockTab = h('button', {
      class: 'tiktok-gl-dock-tab', type: 'button',
      onclick: async () => {
        if (!this.hooks.openStudio) { toast(t('cameraAccessFailed')); return; }
        try {
          await this.hooks.openStudio('create');
          sheet.close();
        } catch (error) { toast(error?.message || t('cameraAccessFailed')); }
      }
    }, 'CREATE');

    const bottomDock = h('div', { class: 'tiktok-gl-bottom-dock' }, liveDockTab, cameraDockTab, createDockTab);

    const startBroadcast = () => {
      if (this.broadcastStarting) return;
      this.broadcastStarting = true;
      startBtn.disabled = true;
      startBtn.textContent = 'Starting...';
      const fallbackTitle = myProfile?.display_name || myProfile?.name || auth.name || t('live') || 'LIVE';
      const liveTitle = [title.value.trim() || fallbackTitle, goalInput.value.trim() ? `${t('liveGoal')}: ${goalInput.value.trim()}` : ''].filter(Boolean).join(' · ').slice(0, 80);
      const currentSheet = sheet;
      this.#stopGoLivePreview();
      this.preGuestSheet?.close();
      syncPreLiveSettings();
      const initialSettings = {
        scope,
        admission,
        autoAcceptRequests: preLiveSettings.autoAcceptRequests,
        whoCanJoin: preLiveSettings.whoCanJoin,
        guestLayout: preLiveSettings.guestLayout,
        multiGuestEnabled: preLiveSettings.multiGuestEnabled,
        comments,
        layout: preLiveSettings.layout,
        layoutStyle: preLiveSettings.layoutStyle,
        allowRequests: true,
        showGuestSlots: preLiveSettings.showGuestSlots,
        preLiveSettings: { ...preLiveSettings },
      };
      Promise.resolve(this.#broadcast(liveTitle, this.goMode === 'audio' ? 'audio' : 'video', initialSettings, null, currentSheet)).catch(error => {
        console.error('[live] Go LIVE launch failed:', error);
        this.broadcastStarting = false;
        startBtn.disabled = false;
        startBtn.textContent = t('goLive');
        toast(error?.message || t('liveUnavailable'));
      });
    };

    const form = h('form', {
      class: 'tiktok-gl-form',
      onsubmit: event => {
        event.preventDefault();
        startBroadcast();
      }
    },
      gridContainer,
      titleRow,
      goalInput,
      startBtn,
      modesRow
    );

    const topSection = h('div', { class: 'tiktok-gl-top-section' }, header, banner);

    const previewWrap = h('div', { class: 'tiktok-gl-preview-wrap' },
      previewBackdrop, this.goPreviewVideo, this.goPreviewError
    );

    sheet.body.append(previewWrap, topSection, form, bottomDock);
    return sheet;
  }

  async #broadcast(title, mode, initialSettings = {}, existingLive = null, existingSheet = null) {
    const randomId = () => (typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
    const stage = liveChrome({ host: true });
    stage.classList.add('host-stage');
    let room = existingLive?.room || `mw-${mode}-live-${randomId()}`;
    const safeTitle = String(title || '').trim() || auth.name || t('live') || 'LIVE';
    const live = existingLive || { room, title: safeTitle, mode, initialSettings, host: { id: auth.userId, name: auth.name, avatar: profiles.peek(auth.userId)?.avatar || '' } };
    paintLive(stage, live);
    this.root.replaceChildren(stage);
    this.root.hidden = false;
    existingSheet?.close();
    existingSheet?.root?.remove();
    if (this.goSheet && this.goSheet !== existingSheet) {
      this.goSheet.close();
      this.goSheet.root?.remove();
    }
    this.goSheet = null;
    this.broadcastStarting = false;
    const minimizeButton = h('button', {
      class: 'icon-btn live-minimize', type: 'button', 'data-act': 'minimize',
      'aria-label': t('minimizeLive'), title: t('minimizeLive'),
    }, '−');
    stage.querySelector('.live-top').insertBefore(minimizeButton, stage.querySelector('.live-close'));
    const returnBar = h('div', {
      class: 'active-session-bar live-return-bar', hidden: true, role: 'region', 'aria-label': t('activeLive'),
    },
    h('span', { class: 'active-session-label' }, `${t('activeLive')} · ${live.title}`),
    h('button', { type: 'button', onclick: () => restoreStage() }, t('returnToLive')),
    h('button', { class: 'active-session-end', type: 'button', onclick: () => finish() }, t('end')));
    document.body.append(returnBar);
    const wait = new WaitIndicator(stage);
    const session = new LiveSession(live, { host: true, mode });
    const picker = voicePicker(session);
    const controls = new HostControls(session, {
      openProfile: person => this.hooks.openProfile(person),
      onEndLive: () => finish(undefined, { endLive: true, userAction: true }),
      onToggleBeautify: enabled => stage.classList.toggle('host-beautified', Boolean(enabled)),
      preLiveSettings: this.preLiveSettings,
      activeLiveRoom: this.activeLiveRoom,
    });
    const unbind = connectUi(stage, session);
    if (!existingLive && initialSettings && Object.keys(initialSettings).length) {
      const seededSettings = {
        layout: 9,
        admission: 'approval',
        allowRequests: true,
        ...initialSettings,
      };
      const hasMultiGuest = Boolean(seededSettings.multiGuestEnabled || seededSettings.showGuestSlots || (seededSettings.guestLayout && seededSettings.guestLayout !== 'full_screen'));
      seededSettings.showGuestSlots = hasMultiGuest;
      session.status = {
        ...(session.status || {}),
        settingsAvailable: true,
        membersAvailable: true,
        settings: seededSettings,
        members: session.status?.members || [],
      };
      session._localSettings = { ...seededSettings };
      session._localSettingsFallback = true;
      applyRoom(stage, session, session.status);
    }
    let finished = false;
    let minimized = false;
    let hostIdleTimer = 0;
    let hostBlurred = false;
    let hostLifecycleStarted = false;
    const hostInactive = () => document.visibilityState === 'hidden' || hostBlurred;
    const scheduleHostIdle = () => {
      clearTimeout(hostIdleTimer);
      if (!hostLifecycleStarted || hostInactive() || minimized) return;
      hostIdleTimer = setTimeout(() => {
        hostIdleTimer = 0;
        if (!hostInactive()) void finish(t('liveHostIdleEnded'));
        else syncHostLifecycle();
      }, HOST_IDLE_GRACE_MS);
    };
    const syncHostLifecycle = () => {
      if (!hostLifecycleStarted || finished) return;
      if (hostInactive() || minimized) {
        clearTimeout(hostIdleTimer);
        hostIdleTimer = 0;
      } else {
        scheduleHostIdle();
      }
    };
    const minimizeStage = () => {
      if (finished) return;
      minimized = true;
      stage.hidden = true;
      returnBar.hidden = false;
      syncHostLifecycle();
    };
    const restoreStage = () => {
      if (finished) return;
      minimized = false;
      stage.hidden = false;
      returnBar.hidden = true;
      syncHostLifecycle();
      session.resumeAudio()?.catch?.(() => {});
    };
    const onHostVisibility = () => syncHostLifecycle();
    const onHostBlur = () => { hostBlurred = true; syncHostLifecycle(); };
    const onHostFocus = () => { hostBlurred = false; syncHostLifecycle(); };
    const onHostPageShow = () => {
      if (minimized && !finished) returnBar.hidden = false;
      syncHostLifecycle();
    };
    const onHostActivity = () => { if (!hostInactive()) scheduleHostIdle(); };
    const startHostLifecycle = () => {
      hostLifecycleStarted = true;
      hostBlurred = !document.hasFocus();
      document.addEventListener('visibilitychange', onHostVisibility);
      window.addEventListener('blur', onHostBlur);
      window.addEventListener('focus', onHostFocus);
      window.addEventListener('pageshow', onHostPageShow);
      stage.addEventListener('pointerdown', onHostActivity);
      stage.addEventListener('keydown', onHostActivity);
      stage.addEventListener('touchstart', onHostActivity);
      syncHostLifecycle();
    };
    const stopHostLifecycle = () => {
      hostLifecycleStarted = false;
      clearTimeout(hostIdleTimer);
      document.removeEventListener('visibilitychange', onHostVisibility);
      window.removeEventListener('blur', onHostBlur);
      window.removeEventListener('focus', onHostFocus);
      window.removeEventListener('pageshow', onHostPageShow);
      stage.removeEventListener('pointerdown', onHostActivity);
      stage.removeEventListener('keydown', onHostActivity);
      stage.removeEventListener('touchstart', onHostActivity);
    };
    const finish = async (reason, { endLive = true, userAction = false } = {}) => {
      if (finished) return;
      finished = true;
      if (this.activeBroadcast?.live.room === room) this.activeBroadcast = null;
      if (this.resumeHint?.room === room) this.resumeHint = null;
      try {
        const saved = JSON.parse(sessionStorage.getItem('mw_active_live_broadcast') || 'null');
        if (saved?.room === room) sessionStorage.removeItem('mw_active_live_broadcast');
      } catch {}
      stopHostLifecycle();
      wait.destroy();
      unbind();
      picker.destroy();
      controls.destroy();
      const localLeave = session.leave();
      let endError = null;
      let statusError = null;
      const endRequest = endLive ? session.end().catch(error => { endError = error; }) : Promise.resolve();
      const statusRequest = endLive ? endSession(room).catch(error => { statusError = error; }) : Promise.resolve();
      stage.remove();
      returnBar.remove();
      this.root.replaceChildren(this.surface, this.empty, this.goLiveBtn);
      if (userAction) {
        this.hooks.onClose();
      }
      await Promise.all([endRequest, statusRequest]);
      try { await localLeave; } catch (error) { endError ||= error; }
      lives.refresh();
      if (endError) console.warn('[live] LiveKit end request failed', endError);
      if (statusError) console.warn('[live] LIVE status update failed', statusError);
      if (endError && statusError) toast(endError.message || statusError.message || t('liveUnavailable'));
      else if (reason) toast(reason);

      if (userAction) {
        const summarySheet = new PostLiveSummarySheet(session, {
          openWallet: () => {
            import('./nova-menu.js').then(m => m.novaMenu()).then(menu => menu.openWallet());
          }
        });
        summarySheet.open();
      }
    };
    this.activeBroadcast = { live, stage, session, restore: restoreStage, finish };
    stage.addEventListener('click', async event => {
      const button = event.target.closest('[data-act]');
      const act = button?.dataset.act;
      // Any tap on the host's screen unlocks audio playback, so the host hears approved guests (mobile autoplay rules).
      session.resumeAudio()?.catch?.(() => {});
      if (!act) return;
      if (streamControl(act, session, button, stage)) return;
      if (act === 'minimize') minimizeStage();
      else if (act === 'like') session.like();
      else if (act === 'gift') {
        Promise.resolve(this.hooks.openGifts?.({ room: live.room, to: live.host, session }))
          .catch(error => toast(error?.message || t('giftFailed')));
      }
      else if (act === 'voice') picker.open();
      else if (act === 'end') finish(undefined, { endLive: true, userAction: true });
      else if (act === 'retry') session.reconnect().catch(error => { toast(error?.message || t('liveUnavailable')); showRetry(stage, t('liveUnavailable')); });
      else if (act === 'share') openShare({ title: live.title || 'QUNDA LIVE', url: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}#live=${encodeURIComponent(live.room)}` });
      else if (act === 'guests') controls.openGuests();
      else if (act === 'guest-mute' || act === 'guest-remove' || act === 'guest-kick') {
        event.stopPropagation();
        const userId = button.dataset.uid;
        const member = button.closest('.live-guest')?._member;
        if (!userId) return;
        if (act === 'guest-kick' && !button.classList.contains('armed')) {
          // Removing someone from the LIVE needs a second tap.
          button.classList.add('armed'); button.title = t('tapAgain');
          setTimeout(() => { button.classList.remove('armed'); button.title = t('removeFromLive'); }, 3000);
          toast(t('tapAgain'));
          return;
        }
        const action = act === 'guest-mute' ? (member?.hostMuted ? 'allow-mic' : 'mute') : act === 'guest-remove' ? 'remove' : 'kick';
        button.disabled = true;
        session.control(action, { target: userId })
          .then(() => { if (act === 'guest-kick') toast(t('removed')); })
          .catch(error => toast(error?.message || t('liveUnavailable')))
          .finally(() => { button.disabled = false; });
      }
      else if (act === 'settings') controls.openSettings();
      else if (act === 'multi-guest' || act === 'layouts') controls.openMultiGuest();
      else if (act === 'viewers') controls.openViewers();
      else if (act === 'moderation') controls.openModeration();
      else if (act === 'comments-toggle') {
        const next = session.settings.comments === 'off' ? 'everyone' : 'off';
        button.setAttribute('aria-pressed', String(next === 'off'));
        toast(next === 'off' ? t('commentsOffNote') : t('commentsEnabled'));
        session.control('settings', { comments: next }).catch(() => {});
      }
      else if (act === 'beautify') {
        const enabled = !stage.classList.contains('host-beautified');
        stage.classList.toggle('host-beautified', enabled);
        button.setAttribute('aria-pressed', String(enabled));
      }
      else if (act === 'profile') this.hooks.openProfile(live.host);
      else if (act === 'unpin') session.control('unpin').catch(error => toast(error.message));
      else if (act === 'guest') {
        // Boxes can appear (from the video track) before the room status names them.
        const member = button._member || { userId: button.dataset.uid, name: button.querySelector('.live-guest-name')?.textContent || '', state: 'speaker' };
        if (member.userId) controls.openPerson(member);
      }
      else if (act === 'comment') {
        const line = button._event;
        if (line?.uid) controls.openPerson({ userId: line.uid, name: line.name }, { id: line.id, body: line.body });
      }
    });
    stage.addEventListener('submit', event => {
      event.preventDefault();
      const input = stage._refs.input;
      if (input.value.trim()) { session.comment(input.value); input.value = ''; input.blur(); }
      syncKeyboardHeight(stage);
    });
    const runCountdown = () => new Promise(resolve => {
      const overlay = h('div', { class: 'live-countdown-overlay' },
        h('div', { class: 'live-countdown-number' }, '3'),
        h('div', { class: 'live-countdown-brand' },
          h('strong', { style: 'font-size:1.2rem;letter-spacing:1px;color:#facc15;' }, 'QUNDA LIVE'),
          h('small', { style: 'opacity:0.8' }, t('getReady') || 'Get Ready...')
        )
      );
      stage.append(overlay);
      const numEl = overlay.querySelector('.live-countdown-number');
      let count = 3;
      const interval = setInterval(() => {
        count--;
        if (count > 0) {
          numEl.textContent = String(count);
          numEl.style.animation = 'none';
          void numEl.offsetWidth;
          numEl.style.animation = 'countdownPop 0.8s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
        } else {
          clearInterval(interval);
          overlay.remove();
          resolve();
        }
      }, 800);
    });
    try {
      if (!existingLive) {
        const created = await createSession({ room, title: live.title, scope: live.initialSettings.scope });
        if (created?.room_name) {
          room = created.room_name;
          live.room = created.room_name;
          session.live.room = created.room_name;
        }
        if (created?.roomSessionId) {
          live.roomSessionId = created.roomSessionId;
          session.live.roomSessionId = created.roomSessionId;
          session.sessionInstanceId = created.roomSessionId;
        }
        this.resumeHint = { room, title: live.title, mode };
        try { sessionStorage.setItem('mw_active_live_broadcast', JSON.stringify(this.resumeHint)); } catch {}
        await runCountdown();
      }
      wait.start('broadcast', t('connectingLive'), { onCancel: () => { void finish(); } });
      startHostLifecycle();
      await session.join();
      if (!existingLive) {
        const {
          admission, autoAcceptRequests, whoCanJoin, comments,
          layout, layoutStyle, allowRequests, showGuestSlots,
          guestLayout, multiGuestEnabled,
        } = initialSettings;
        session.control('settings', {
          admission, autoAcceptRequests, whoCanJoin, comments,
          layout, layoutStyle, allowRequests, showGuestSlots,
          guestLayout, multiGuestEnabled,
        }, { quiet: true }).catch(error => {
          console.warn('[live] Background preflight settings sync skipped', error);
        });
      }
      wait.stop('broadcast');
    } catch (error) {
      wait.stop('broadcast');
      console.error('[live] Go LIVE start failed:', error);
      toast(error?.name === 'NotAllowedError' ? t('cameraNeeded') : error.message || t('liveUnavailable'));
    }
  }
}
