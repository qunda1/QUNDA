// LIVE host controls (TikTok LIVE style): guest management, LIVE settings (comment filters, moderation, audience)
// and viewer management. Everything here is a thin UI over LiveSession.control(); the server enforces every rule
// (api/qunda-live-room.js), so a modified client cannot bypass the host's choices.
//
// Viewers get the matching pieces: the invitation prompt and the join-as-guest request.
import { t } from '../core/i18n.js';
import { auth } from '../core/net.js';
import { Sheet } from './sheet.js';
import { h, icon, toast, avatar, WaitIndicator } from './dom.js';

const SLOW_STEPS = [0, 3, 10, 30, 60];
const MAX_SEATS = 8;
const roomMembers = status => Array.isArray(status?.members)
  ? status.members.filter(member => member && typeof member === 'object' && member.userId)
  : [];
const displayName = name => typeof name === 'string' && name.trim() && !/^(null|undefined)$/i.test(name.trim())
  ? name
  : 'QUNDA';

/** Runs a session action with a toast on failure; returns true on success. */
async function run(session, action, extra = {}, okMessage = '') {
  try {
    await session.control(action, extra);
    if (okMessage) toast(okMessage);
    return true;
  } catch (error) {
    toast(error?.message || t('liveUnavailable'));
    return false;
  }
}

/** A button that needs a second tap within 3 s (destructive actions). */
function confirmButton(label, onConfirm, className = 'pill-btn danger') {
  let armed = 0;
  const button = h('button', { class: className, type: 'button' }, label);
  button.addEventListener('click', () => {
    if (!armed) {
      button.textContent = t('tapAgain');
      button.classList.add('armed');
      armed = setTimeout(() => { armed = 0; button.textContent = label; button.classList.remove('armed'); }, 3000);
      return;
    }
    clearTimeout(armed); armed = 0;
    onConfirm();
  });
  return button;
}

const actionBtn = (label, onClick, className = 'pill-btn') => {
  const button = h('button', { class: className, type: 'button' }, label);
  button.addEventListener('click', onClick);
  return button;
};

function personRow(person, ...actions) {
  return h('div', { class: 'lc-person' },
    avatar(person, 36),
    h('div', { class: 'lc-person-name' }, h('b', {}, displayName(person.name)),
      person.hostMuted ? h('small', {}, `🔇 ${t('muteMic')}`) : person.commentMuted ? h('small', {}, `💬 ${t('mutedCommenters')}`) : null),
    h('div', { class: 'lc-person-actions' }, ...actions.filter(Boolean)));
}

const section = (title, ...children) => h('section', { class: 'lc-section' }, h('h3', {}, title), ...children);
const note = text => h('p', { class: 'lc-note' }, text);

function toggleRow(label, checked, onchange) {
  const input = h('input', { type: 'checkbox', class: 'lc-switch', role: 'switch' });
  input.checked = !!checked;
  input.addEventListener('change', () => onchange(input.checked, input));
  return h('label', { class: 'lc-toggle' }, h('span', {}, label), input);
}

function settingRow(label, detail, onClick, disabled = false) {
  return h('button', { class: 'lc-setting-row', type: 'button', onclick: onClick, disabled, 'aria-disabled': String(disabled) },
    h('span', {}, h('b', {}, label), detail ? h('small', {}, detail) : null),
    h('span', { class: 'lc-setting-chevron', 'aria-hidden': 'true' }, '›'));
}

function segmented(name, options, value, onchange) {
  const group = h('div', { class: `segmented lc-seg lc-seg-${options.length}`, role: 'radiogroup' });
  for (const [key, label] of options) {
    const input = h('input', { type: 'radio', name, value: String(key) });
    input.checked = String(key) === String(value);
    input.addEventListener('change', () => { if (input.checked) onchange(key); });
    group.append(h('label', {}, input, h('span', {}, label)));
  }
  return group;
}

function readHostPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(`mw_live_preferences:${auth.userId || 'guest'}`) || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch (error) {
    console.warn('[live] Could not read LIVE preferences', error);
    return {};
  }
}

export const LIVE_LAYOUT_OPTIONS = [
  { key: 'full_screen', layoutStyle: 'fullscreen', layout: 1, showGuestSlots: false, multiGuestEnabled: false, labelKey: 'layoutFullScreen', fallback: 'Full Screen', icon: '▢', slots: 0 },
  { key: 'fluid_panel', layoutStyle: 'featured', layout: 3, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutFluidPanel', fallback: 'Fluid Panel', icon: '◨', slots: 2 },
  { key: 'fluid_grid', layoutStyle: 'fullscreen', layout: 4, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutFluidGrid', fallback: 'Fluid Grid', icon: '▦', slots: 3 },
  { key: 'fixed_grid', layoutStyle: 'fullscreen', layout: 9, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutFixedGrid', fallback: 'Fixed Grid', icon: '⊞', slots: 8 },
  { key: 'side_by_side', layoutStyle: 'fullscreen', layout: 2, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutSideBySide', fallback: 'Side by Side', icon: '◫', slots: 1 },
  { key: 'spotlight', layoutStyle: 'featured', layout: 4, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutSpotlight', fallback: 'Spotlight', icon: '◧', slots: 3 },
  { key: 'roundtable_1', layoutStyle: 'fullscreen', layout: 5, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutRoundtableOne', fallback: 'Roundtable I', icon: '◎', slots: 4 },
  { key: 'roundtable_2', layoutStyle: 'featured', layout: 8, showGuestSlots: true, multiGuestEnabled: true, labelKey: 'layoutRoundtableTwo', fallback: 'Roundtable II', icon: '◉', slots: 7 },
];

export function selectLiveLayout(option, { preLiveSettings, activeLiveRoom, session } = {}) {
  const chosen = option || LIVE_LAYOUT_OPTIONS[0];
  const patch = {
    guestLayout: chosen.key,
    layout: chosen.layout,
    layoutStyle: chosen.layoutStyle,
    showGuestSlots: chosen.showGuestSlots,
    multiGuestEnabled: chosen.multiGuestEnabled,
  };
  if (preLiveSettings && typeof preLiveSettings === 'object') {
    Object.assign(preLiveSettings, patch);
  }
  if (activeLiveRoom && typeof activeLiveRoom === 'object') {
    activeLiveRoom.guestLayout = chosen.key;
    activeLiveRoom.layout = chosen.layout;
    activeLiveRoom.layoutStyle = chosen.layoutStyle;
    activeLiveRoom.showGuestSlots = chosen.showGuestSlots;
    activeLiveRoom.multiGuestEnabled = chosen.multiGuestEnabled;
  }
  if (session) {
    void session.control('settings', patch, { quiet: true }).catch(error => {
      console.warn('[live] background layout sync skipped', error);
    });
  }
  return patch;
}

export function renderLayoutPhoneSvg(key) {
  const frame = (inner) => `<svg viewBox="0 0 52 78" width="52" height="78" style="display:block;border-radius:8px;overflow:hidden;background:#0d0b24" aria-hidden="true" focusable="false"><rect x="1" y="1" width="50" height="76" rx="6" fill="#141133" stroke="rgba(196,181,253,0.32)" stroke-width="1.5"/><rect x="20" y="3" width="12" height="2" rx="1" fill="rgba(255,255,255,0.4)"/>${inner}</svg>`;
  const hostColor = '#7c3aed';
  const guestColor = '#2563eb';
  const slotColor = 'rgba(255,255,255,0.18)';

  switch (key) {
    case 'full_screen':
      return frame(`<rect x="3" y="7" width="46" height="64" rx="4" fill="${hostColor}" opacity="0.9"/><text x="26" y="42" text-anchor="middle" fill="#fff" font-size="9" font-weight="bold">H</text>`);

    case 'fluid_panel':
      return frame(`
        <rect x="3" y="7" width="46" height="38" rx="4" fill="${hostColor}" opacity="0.9"/><text x="26" y="29" text-anchor="middle" fill="#fff" font-size="8" font-weight="bold">H</text>
        <rect x="3" y="47" width="22" height="24" rx="3" fill="${guestColor}" opacity="0.8"/>
        <rect x="27" y="47" width="22" height="24" rx="3" fill="${slotColor}"/>
      `);

    case 'fluid_grid':
      return frame(`
        <rect x="3" y="7" width="22" height="31" rx="3" fill="${hostColor}" opacity="0.9"/><text x="14" y="25" text-anchor="middle" fill="#fff" font-size="8" font-weight="bold">H</text>
        <rect x="27" y="7" width="22" height="31" rx="3" fill="${guestColor}" opacity="0.8"/>
        <rect x="3" y="40" width="22" height="31" rx="3" fill="${slotColor}"/>
        <rect x="27" y="40" width="22" height="31" rx="3" fill="${slotColor}"/>
      `);

    case 'fixed_grid':
      return frame(`
        <rect x="3" y="7" width="14" height="20" rx="2" fill="${hostColor}" opacity="0.9"/><text x="10" y="20" text-anchor="middle" fill="#fff" font-size="7" font-weight="bold">H</text>
        <rect x="19" y="7" width="14" height="20" rx="2" fill="${guestColor}" opacity="0.8"/>
        <rect x="35" y="7" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="3" y="29" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="19" y="29" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="35" y="29" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="3" y="51" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="19" y="51" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="35" y="51" width="14" height="20" rx="2" fill="${slotColor}"/>
      `);

    case 'side_by_side':
      return frame(`
        <rect x="3" y="7" width="22" height="64" rx="3" fill="${hostColor}" opacity="0.9"/><text x="14" y="42" text-anchor="middle" fill="#fff" font-size="8" font-weight="bold">H</text>
        <rect x="27" y="7" width="22" height="64" rx="3" fill="${guestColor}" opacity="0.8"/>
      `);

    case 'spotlight':
      return frame(`
        <rect x="3" y="7" width="46" height="42" rx="4" fill="${hostColor}" opacity="0.9"/><text x="26" y="31" text-anchor="middle" fill="#fff" font-size="9" font-weight="bold">H</text>
        <rect x="3" y="51" width="14" height="20" rx="2" fill="${guestColor}" opacity="0.8"/>
        <rect x="19" y="51" width="14" height="20" rx="2" fill="${slotColor}"/>
        <rect x="35" y="51" width="14" height="20" rx="2" fill="${slotColor}"/>
      `);

    case 'roundtable_1':
      return frame(`
        <rect x="3" y="7" width="46" height="32" rx="4" fill="${hostColor}" opacity="0.9"/><text x="26" y="26" text-anchor="middle" fill="#fff" font-size="8" font-weight="bold">H</text>
        <rect x="3" y="41" width="22" height="14" rx="2" fill="${guestColor}" opacity="0.8"/>
        <rect x="27" y="41" width="22" height="14" rx="2" fill="${slotColor}"/>
        <rect x="3" y="57" width="22" height="14" rx="2" fill="${slotColor}"/>
        <rect x="27" y="57" width="22" height="14" rx="2" fill="${slotColor}"/>
      `);

    case 'roundtable_2':
      return frame(`
        <rect x="3" y="7" width="46" height="30" rx="4" fill="${hostColor}" opacity="0.9"/><text x="26" y="25" text-anchor="middle" fill="#fff" font-size="8" font-weight="bold">H</text>
        <rect x="3" y="39" width="14" height="15" rx="2" fill="${guestColor}" opacity="0.8"/>
        <rect x="19" y="39" width="14" height="15" rx="2" fill="${slotColor}"/>
        <rect x="35" y="39" width="14" height="15" rx="2" fill="${slotColor}"/>
        <rect x="3" y="56" width="10" height="15" rx="2" fill="${slotColor}"/>
        <rect x="15" y="56" width="10" height="15" rx="2" fill="${slotColor}"/>
        <rect x="27" y="56" width="10" height="15" rx="2" fill="${slotColor}"/>
        <rect x="39" y="56" width="10" height="15" rx="2" fill="${slotColor}"/>
      `);

    default:
      return frame(`<rect x="3" y="7" width="46" height="64" rx="4" fill="${hostColor}" opacity="0.9"/>`);
  }
}

/** Host-side panels. One instance per broadcast; destroy() when the LIVE ends. */
export class HostControls {
  constructor(session, { openProfile, onEndLive, onToggleBeautify, preLiveSettings, activeLiveRoom } = {}) {
    this.session = session;
    this.preferences = readHostPreferences();
    this.openProfile = openProfile;
    this.onEndLive = onEndLive;
    this.onToggleBeautify = onToggleBeautify;
    this.preLiveSettings = preLiveSettings;
    this.activeLiveRoom = activeLiveRoom;
    this.sheets = [];
    this.guestSheet = this.#sheet(t('guests'), 'lc-sheet');
    this.settingsSheet = this.#sheet('', 'lc-sheet lc-live-settings-sheet');
    this.multiGuestSheet = this.#sheet('', 'lc-sheet lc-multiguest-sheet');
    this.multiGuestWait = new WaitIndicator(this.multiGuestSheet.panel);
    this.audienceSheet = this.#sheet('', 'lc-sheet');
    this.preferenceSheet = this.#sheet('', 'lc-sheet');
    this.viewerSheet = this.#sheet(t('viewersTitle'), 'lc-sheet');
    this.moderationSheet = this.#sheet(t('moderation'), 'lc-sheet');
    this.commentSafetySheet = this.#sheet(t('commentSafety') || 'Comment Safety', 'lc-sheet lc-comment-safety-sheet');
    this.blockedAccountsSheet = this.#sheet(t('blockedAccounts') || 'Blocked Accounts', 'lc-sheet lc-blocked-sheet');
    this.modQuery = '';
    this.personSheet = this.#sheet('', 'lc-sheet lc-person-sheet');
    this.query = '';
    this.knownRequests = null;
    this.offs = [
      session.on('room', status => { this.#announceRequests(status); this.#rerender(); }),
      session.on('audience', () => { if (this.viewerSheet.isOpen || this.guestSheet.isOpen || this.moderationSheet.isOpen || this.commentSafetySheet.isOpen || this.blockedAccountsSheet.isOpen) this.#rerender(); }),
      // A viewer's request arrived as a direct signal: bring the requests list up to date if it is open.
      session.on('stage-request', () => this.#rerender()),
      session.on('declined', userId => {
        const person = this.#people().find(entry => entry.userId === userId);
        toast(`${displayName(person?.name)} ${t('declined')}`);
      }),
    ];
  }

  destroy() {
    this.offs.forEach(off => off());
    this.multiGuestWait.destroy();
    this.sheets.forEach(sheet => sheet.root.remove());
  }

  openGuests() {
    this.#renderGuests();
    this.guestSheet.open();
    this.session.refresh();
  }
  /** Moderation: comment rules plus everyone watching, with quick mute / remove and the muted and removed lists. */
  openModeration() { this.#renderModeration(); this.moderationSheet.open(); }
  openCommentSafety() { this.#renderCommentSafety(); this.commentSafetySheet.open(); }
  openBlockedAccounts() { this.#renderBlockedAccounts(); this.blockedAccountsSheet.open(); }
  openSettings() { this.#renderSettings(); this.settingsSheet.open(); }
  openViewers() { this.#renderViewers(); this.viewerSheet.open(); }
  async openMultiGuest() {
    this.#renderMultiGuest();
    this.multiGuestSheet.open();
    try {
      const settings = this.session.settings;
      const layout = Number(settings.layout);
      if (settings.showGuestSlots && settings.layoutStyle === 'featured' && layout > 1) return;
      await this.session.control('settings', {
        showGuestSlots: true,
        layout: layout > 1 ? layout : 4,
        layoutStyle: settings.layoutStyle || 'featured',
      }, { quiet: true });
      if (this.multiGuestSheet.isOpen) this.#renderMultiGuest();
    } catch (error) {
      console.warn('[live] multi-guest backend settings update skipped/failed gracefully', error);
    }
  }
  /** Actions for one person; `message` is set when opened from a comment. */
  openPerson(person, message = null) {
    if (!person?.userId || person.userId === auth.userId) return;
    this.focus = { userId: person.userId, fallback: person, message };
    this.#renderPerson();
    this.personSheet.open();
  }

  /** Pending guest requests, for the badge on the guests button. */
  get pendingCount() { return this.#people().filter(person => person.state === 'pending' && !person.invited).length; }

  // A short notice when someone new asks to join, so the host never misses a request.
  #announceRequests(status) {
    const pending = roomMembers(status).filter(member => member.state === 'pending' && !member.invited);
    const ids = new Set(pending.map(member => member.userId));
    if (this.knownRequests && !this.guestSheet.isOpen) {
      const fresh = pending.filter(member => !this.knownRequests.has(member.userId));
      if (fresh.length) toast(fresh.length === 1 ? `${displayName(fresh[0].name)} ${t('wantsToJoin')}` : `${fresh.length} ${t('newRequests')}`);
    }
    this.knownRequests = ids;
  }

  #sheet(title, className) { const sheet = new Sheet({ title, className }); this.sheets.push(sheet); return sheet; }

  #savePreference(key, value) {
    this.preferences[key] = value;
    try {
      localStorage.setItem(`mw_live_preferences:${auth.userId || 'guest'}`, JSON.stringify(this.preferences));
      toast(t('liveSettingSaved'));
    } catch (error) {
      console.warn('[live] Could not save LIVE preferences', error);
      toast(t('liveSettingFailed'));
    }
  }

  #renderPreferenceOptions(key, title, options) {
    const close = h('button', { class: 'lc-sheet-close', type: 'button', 'aria-label': t('close'), onclick: () => this.preferenceSheet.close() }, '×');
    const choices = options.map(([value, label]) => {
      const selectedValue = this.preferences[key] ?? options[0][0];
      const input = h('input', { type: 'radio', name: `livePreference-${key}`, value, checked: String(selectedValue) === String(value) });
      input.addEventListener('change', () => {
        if (!input.checked) return;
        this.#savePreference(key, value);
        this.#renderSettings();
        this.#renderPreferenceOptions(key, title, options);
      });
      return h('label', { class: 'lc-audience-choice' }, input, h('span', {}, label));
    });
    this.preferenceSheet.body.replaceChildren(
      h('header', { class: 'lc-sheet-header' }, h('strong', {}, title), close),
      section(title, ...choices));
    this.preferenceSheet.open();
  }

  #rerender() {
    if (this.guestSheet.isOpen) this.#renderGuests();
    if (this.settingsSheet.isOpen) this.#renderSettings({ keepInputs: true });
    if (this.multiGuestSheet.isOpen) this.#renderMultiGuest();
    if (this.viewerSheet.isOpen) this.#renderViewers();
    if (this.moderationSheet.isOpen) this.#renderModeration();
    if (this.personSheet.isOpen) this.#renderPerson();
  }

  // Members known to the server, merged with who is connected to the media room right now.
  #people() {
    const status = this.session.status;
    const byId = new Map(roomMembers(status).map(member => [member.userId, { ...member }]));
    for (const participant of this.session.audience()) {
      const known = byId.get(participant.userId);
      if (known) known.online = true;
      else byId.set(participant.userId, { userId: participant.userId, name: participant.name || 'QUNDA', avatar: '', state: 'viewer', online: true });
    }
    const settings = this.session.settings;
    for (const person of byId.values()) {
      person.commentMuted = !!settings.mutedIds?.includes(person.userId);
      person.blocked = !!settings.blockedIds?.includes(person.userId);
      person.invited = !!settings.invites?.[person.userId];
    }
    return [...byId.values()];
  }

  // ---- Guests -----------------------------------------------------------------------------------------------
  #renderGuests() {
    const s = this.session, settings = s.settings;
    const people = this.#people();
    const stage = people.filter(person => person.state === 'speaker');
    const requests = people.filter(person => person.state === 'pending' && !person.invited && !person.blocked);
    const invited = people.filter(person => person.invited && person.state !== 'speaker');
    const seats = Math.max(1, Math.min(MAX_SEATS, (Number(settings.layout) || 4) - 1));
    const seatLabel = h('b', {}, `${stage.length}/${seats}`);
    const media = s.media || { mic: true, camera: s.mode === 'video' };
    const hostControlsBar = h('div', { class: 'lc-host-media-bar' },
      actionBtn(media.mic ? t('muteMyMic') || 'Mute mic' : t('unmuteMyMic') || 'Unmute mic', async () => {
        try { await s.toggleMic(); this.#renderGuests(); }
        catch (error) { toast(error?.message || t('liveUnavailable')); }
      }, `pill-btn${media.mic ? '' : ' danger'}`),
      s.mode === 'video' ? actionBtn(media.camera ? t('cameraOffAction') || 'Camera off' : t('cameraOnAction') || 'Camera on', async () => {
        try { await s.toggleCamera(); this.#renderGuests(); }
        catch (error) { toast(error?.message || t('liveUnavailable')); }
      }, `pill-btn${media.camera ? '' : ' danger'}`) : null);
    const setSeats = next => {
      const value = Math.max(1, Math.min(MAX_SEATS, next));
      if (value < stage.length) { toast(t('removeGuestFirst')); return; }
      run(s, 'settings', { layout: value + 1, showGuestSlots: true });
    };
    const inviteSection = section(t('inviteViewers') || 'Invite / Add guest', ...this.#inviteList(people));
    // Host + Guest 1..N slots: guests on stage, open seats (tap to invite) and closed seats (tap to open up to that seat).
    const hostTile = h('button', { class: 'lc-seat taken is-host', type: 'button', role: 'listitem' },
      h('span', { class: 'lc-seat-n' }, t('host') || 'Host'),
      avatar({ name: s.live.host?.name || auth.name, avatar: s.live.host?.avatar }, 36),
      h('small', {}, displayName(s.live.host?.name || auth.name)));
    const seatGrid = h('div', { class: 'lc-seats', role: 'list' }, hostTile, ...Array.from({ length: Math.max(3, Math.min(MAX_SEATS, seats)) }, (_, i) => {
      const n = i + 1;
      const person = stage[i];
      if (person) {
        const seat = h('button', { class: 'lc-seat taken', type: 'button', role: 'listitem' },
          h('span', { class: 'lc-seat-n' }, `G${n}`), avatar(person, 36), h('small', {}, displayName(person.name)),
          person.hostMuted ? h('span', { class: 'lc-seat-mic', html: icon.muted }) : null);
        seat.addEventListener('click', () => this.openPerson(person));
        return seat;
      }
      if (n > seats) {
        const seat = h('button', { class: 'lc-seat locked', type: 'button', role: 'listitem', 'aria-label': `${t('openSeat')} ${n}` },
          h('span', { class: 'lc-seat-n' }, `G${n}`), h('span', { class: 'lc-seat-icon' }, '🔒'), h('small', {}, t('closedSeat')));
        seat.addEventListener('click', () => setSeats(n));
        return seat;
      }
      const seat = h('button', { class: 'lc-seat empty', type: 'button', role: 'listitem' },
        h('span', { class: 'lc-seat-n' }, `G${n}`), h('span', { class: 'lc-seat-icon' }, '+'), h('small', {}, `Guest ${n}`));
      seat.addEventListener('click', () => inviteSection.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return seat;
    }));

    this.guestSheet.body.replaceChildren(
      hostControlsBar,
      section(t('seats'),
        h('div', { class: 'lc-stepper' },
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': '−', disabled: seats <= 1 || seats <= stage.length, onclick: () => setSeats(seats - 1) }, '−'),
          seatLabel,
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': '+', disabled: seats >= MAX_SEATS, onclick: () => setSeats(seats + 1) }, '+')),
        toggleRow(t('showGuestSlots'), !!settings.showGuestSlots, value => run(s, 'settings', { showGuestSlots: value })),
        seatGrid),
      section(t('admission'),
        segmented('lcAdmission', [['approval', t('admissionApproval')], ['open', t('admissionDirect')], ['broadcast', t('admissionOff')]], settings.admission === 'broadcast' || settings.admission === 'open' ? settings.admission : 'approval',
          value => run(s, 'settings', { admission: value })),
        toggleRow(t('allowRequests'), settings.allowRequests !== false, value => run(s, 'settings', { allowRequests: value }))),
      section(`${t('onStage')} (${stage.length})`,
        ...(stage.length ? stage.map(person => personRow(person,
          person.hostMuted
            ? actionBtn(t('unmuteMic'), () => run(s, 'allow-mic', { target: person.userId }))
            : actionBtn(t('muteMic'), () => run(s, 'mute', { target: person.userId })),
          actionBtn(t('removeFromStage'), () => run(s, 'remove', { target: person.userId })),
          confirmButton(t('removeFromLive'), () => run(s, 'kick', { target: person.userId }, t('removed')))))
          : [note(t('noGuests'))])),
      section(`${t('requests')} (${requests.length})`,
        ...(requests.length ? requests.map(person => personRow(person,
          actionBtn(t('accept'), () => run(s, 'approve', { target: person.userId }), 'pill-btn hot'),
          actionBtn(t('decline'), () => run(s, 'reject', { target: person.userId }))))
          : [note(t('noRequests'))])),
      invited.length ? section(`${t('invited')} (${invited.length})`,
        ...invited.map(person => personRow(person, actionBtn(t('cancelInvite'), () => run(s, 'cancel-invite', { target: person.userId }))))) : null,
      inviteSection,
    );
  }

  #inviteList(people) {
    const candidates = people.filter(person => person.online && person.state === 'viewer' && !person.invited && !person.blocked);
    if (!candidates.length) return [note(t('noViewers'))];
    return candidates.slice(0, 50).map(person => personRow(person,
      actionBtn(t('invite'), () => run(this.session, 'invite', { target: person.userId }, t('inviteSent')), 'pill-btn hot')));
  }

  // ---- LIVE settings ----------------------------------------------------------------------------------------
  #applySettingLocal(patch) {
    void this.session.control('settings', patch, { quiet: true }).catch(error => {
      console.warn('[live] background setting sync skipped', error);
    });
  }

  #buildLayoutGrid(onPick) {
    const settings = this.session.settings;
    let selectedIndex = LIVE_LAYOUT_OPTIONS.findIndex(item => settings.guestLayout && item.key === settings.guestLayout);
    if (selectedIndex < 0) {
      selectedIndex = LIVE_LAYOUT_OPTIONS.findIndex(item =>
        item.layoutStyle === (settings.layoutStyle === 'featured' ? 'featured' : 'fullscreen') && Number(item.layout) === Number(settings.layout));
    }
    if (selectedIndex < 0) selectedIndex = this.selectedGuestLayout ?? 0;

    let expanded = false;
    const cardsContainer = h('div', { class: 'gl-layout-cards-strip' });

    const toggleBtn = h('button', {
      class: 'gl-show-all-btn', type: 'button',
      onclick: () => {
        expanded = !expanded;
        cardsContainer.classList.toggle('is-expanded', expanded);
        toggleBtn.textContent = expanded ? 'Show less' : (t('showAll') || 'Show all');
        toggleBtn.setAttribute('aria-expanded', String(expanded));
      }
    }, t('showAll') || 'Show all');

    const renderCard = (item, index) => h('button', {
      class: `gl-layout-card${index === selectedIndex ? ' is-selected' : ''}`, type: 'button',
      'aria-pressed': String(index === selectedIndex),
      onclick: () => {
        selectedIndex = index;
        this.selectedGuestLayout = index;
        cardsContainer.querySelectorAll('.gl-layout-card').forEach((el, elIndex) => {
          el.classList.toggle('is-selected', elIndex === index);
          el.setAttribute('aria-pressed', String(elIndex === index));
        });
        selectLiveLayout(item, {
          preLiveSettings: this.preLiveSettings,
          activeLiveRoom: this.activeLiveRoom,
          session: this.session,
        });
        onPick?.(item, index);
      },
    },
      h('div', { class: 'gl-card-preview', html: renderLayoutPhoneSvg(item.key) }),
      h('span', { class: 'gl-card-badge' }, item.slots === 0 ? 'Solo' : `${item.slots} >`),
      h('b', { class: 'gl-card-title' }, t(item.labelKey) || item.fallback)
    );

    cardsContainer.replaceChildren(...LIVE_LAYOUT_OPTIONS.map((item, index) => renderCard(item, index)));

    const headingRow = h('div', { class: 'gl-layout-heading-row' },
      h('b', {}, t('guestLayout') || 'Guest Layout'),
      toggleBtn
    );

    const layoutSection = h('div', { class: 'gl-layout-section-wrap' }, headingRow, cardsContainer);

    return {
      grid: layoutSection,
      getSelected: () => LIVE_LAYOUT_OPTIONS[selectedIndex] || LIVE_LAYOUT_OPTIONS[0],
      toggleAll: () => toggleBtn.click(),
      isExpanded: () => expanded,
    };
  }

  #renderSettings({ keepInputs = false } = {}) {
    const s = this.session, settings = s.settings;
    if (keepInputs && this.settingsSheet.body.contains(document.activeElement) && document.activeElement.matches('input[type="text"], input[type="url"]')) return;
    const close = h('button', { class: 'lc-sheet-close', type: 'button', 'aria-label': t('close'), onclick: () => this.settingsSheet.close() }, '×');
    const header = h('header', { class: 'lc-sheet-header' }, h('strong', {}, t('liveSettings')), close);

    const { grid: layoutGrid } = this.#buildLayoutGrid(() => {
      this.settingsSheet.close();
    });

    const pendingAutoAccept = settings.autoAcceptRequests === true;
    const pendingAudience = ['everyone', 'followers', 'friends', 'gifters'].includes(settings.whoCanJoin) ? settings.whoCanJoin : 'followers';
    const autoAccept = toggleRow(t('autoAcceptRequests') || 'Auto-accept requests', pendingAutoAccept, value => {
      this.#applySettingLocal({ autoAcceptRequests: value, whoCanJoin: value ? 'everyone' : 'followers', allowRequests: true });
    });
    const permissions = segmented('lcSettingsWhoCanJoin', [
      ['everyone', t('everyone') || 'Everyone'],
      ['followers', t('followers') || 'Followers'],
      ['friends', t('friends') || 'Friends'],
      ['gifters', t('gifters') || 'Gifters'],
    ], pendingAudience, value => {
      this.#applySettingLocal({ whoCanJoin: value, autoAcceptRequests: value === 'everyone', allowRequests: true });
    });
    const manageGuests = settingRow(t('multiGuest') || 'Multi-guest', `${this.pendingCount} ${t('requests') || 'requests'}`, () => {
      this.settingsSheet.close();
      this.openGuests();
    });

    const media = s.media || { mic: true, camera: s.mode === 'video' };
    const mediaBar = h('div', { class: 'lc-host-media-bar' },
      actionBtn(media.mic ? 'Mute mic' : 'Unmute mic', async () => {
        try { await s.toggleMic(); this.#renderSettings(); }
        catch (error) { toast(error?.message || t('liveUnavailable')); }
      }, `pill-btn${media.mic ? '' : ' danger'}`),
      s.mode === 'video' ? actionBtn(media.camera ? 'Cam off' : 'Cam on', async () => {
        try { await s.toggleCamera(); this.#renderSettings(); }
        catch (error) { toast(error?.message || t('liveUnavailable')); }
      }, `pill-btn${media.camera ? '' : ' danger'}`) : null,
      s.mode === 'video' ? actionBtn('Flip', async () => {
        try { await s.flipCamera(); }
        catch (error) { toast(error?.message || t('liveUnavailable')); }
      }) : null);

    const beauty = toggleRow('Beauty / Retouch', Boolean(this.preferences.beauty), value => {
      this.preferences.beauty = value;
      this.#savePreference('beauty', value);
      this.onToggleBeautify?.(value);
    });

    const noise = toggleRow(t('noiseSuppression'), s.noiseSuppression !== false, (enabled, input) => {
      s.setNoiseSuppression(enabled).then(() => toast(t('liveSettingSaved'))).catch(error => {
        input.checked = !enabled;
        s.noiseSuppression = !enabled;
        console.warn('[live] Could not update noise suppression', error);
      });
    });

    const qualityOptions = [
      ['auto', t('liveQualityAuto')],
      ['standard', t('liveQualityStandard')],
      ['data-saver', t('liveQualityDataSaver')],
    ];
    const quality = settingRow(t('liveQuality'),
      qualityOptions.find(([value]) => value === this.preferences.quality)?.[1] || t('liveQualityAuto'),
      () => this.#renderPreferenceOptions('quality', t('liveQuality'), qualityOptions));

    const commentsToggle = toggleRow(t('comments2') || 'Comments', settings.comments !== 'off', enabled => {
      this.#applySettingLocal({ comments: enabled ? 'everyone' : 'off' });
    });
    const commentSafety = settingRow(t('commentSafety') || 'Comment Safety', t('moderation'), () => this.openCommentSafety());
    const blockedAccounts = settingRow(t('blockedAccounts'), t('removedPeople'), () => this.openBlockedAccounts());

    const endBtn = this.onEndLive ? confirmButton(t('end') || 'End LIVE', () => {
      this.settingsSheet.close();
      this.onEndLive();
    }, 'pill-btn danger wide lc-end-live-btn') : null;

    this.settingsSheet.body.replaceChildren(
      header,
      section('Layout switcher', layoutGrid),
      section('Multi-guest & permissions', autoAccept, permissions, manageGuests),
      section(t('liveAudioVideo'), mediaBar, beauty, noise, quality),
      section(t('liveSafety'), commentsToggle, commentSafety, blockedAccounts),
      endBtn
    );
  }

  #renderAudience() {
    const scope = this.session.live.scope === 'followers' ? 'followers' : 'public';
    const close = h('button', { class: 'lc-sheet-close', type: 'button', 'aria-label': t('close'), onclick: () => this.audienceSheet.close() }, '×');
    const options = [['public', t('everyone')], ['followers', t('followersOnly')]];
    const controls = options.map(([value, label]) => {
      const input = h('input', { type: 'radio', name: 'liveAudienceScope', value, checked: value === scope });
      input.addEventListener('change', async () => {
        if (!input.checked) return;
        input.disabled = true;
        if (await run(this.session, 'scope', { scope: value }, t('liveSettingSaved'))) {
          this.session.live.scope = value;
          this.#renderSettings();
          this.#renderAudience();
        }
        input.disabled = false;
      });
      return h('label', { class: 'lc-audience-choice' }, input, h('span', {}, label));
    });
    this.audienceSheet.body.replaceChildren(
      h('header', { class: 'lc-sheet-header' }, h('strong', {}, t('liveWhoCanWatch')), close),
      section(t('liveAudience'), ...controls));
  }

  #renderMultiGuest() {
    const s = this.session, settings = s.settings;
    const { grid, getSelected } = this.#buildLayoutGrid(() => {
      this.multiGuestSheet.close();
    });
    let pendingAutoAccept = settings.autoAcceptRequests === true;
    let pendingAudience = ['everyone', 'followers', 'friends', 'gifters'].includes(settings.whoCanJoin) ? settings.whoCanJoin : 'followers';
    const autoAccept = toggleRow(t('autoAcceptRequests'), pendingAutoAccept, (value) => {
      pendingAutoAccept = value;
      pendingAudience = value ? 'everyone' : 'followers';
      radios.querySelectorAll('input').forEach(input => { input.checked = input.value === pendingAudience; });
      this.#applySettingLocal({ autoAcceptRequests: value, whoCanJoin: pendingAudience, allowRequests: true });
    });
    const audience = [['everyone', t('everyone')], ['followers', t('followers')], ['friends', t('friends')], ['gifters', t('gifters')]];
    const radios = h('div', { class: 'gl-audience-options', role: 'radiogroup', 'aria-label': t('admission') },
      ...audience.map(([choice, label]) => {
        const input = h('input', { type: 'radio', name: 'multiGuestAudience', value: choice, checked: choice === pendingAudience });
        input.addEventListener('change', () => {
          if (!input.checked) return;
          pendingAudience = choice;
          pendingAutoAccept = choice === 'everyone';
          autoAccept.querySelector('input').checked = pendingAutoAccept;
          this.#applySettingLocal({ whoCanJoin: choice, autoAcceptRequests: pendingAutoAccept, allowRequests: true });
        });
        return h('label', { class: 'gl-audience-option' }, input, h('span', {}, label));
      }));
    const applyBtn = h('button', {
      class: 'pill-btn hot wide lc-multiguest-apply', type: 'button',
      onclick: () => {
        const chosen = getSelected();
        selectLiveLayout(chosen, {
          preLiveSettings: this.preLiveSettings,
          activeLiveRoom: this.activeLiveRoom,
          session: this.session,
        });
        this.#applySettingLocal({
          autoAcceptRequests: pendingAutoAccept,
          whoCanJoin: pendingAudience,
          allowRequests: true,
        });
        this.multiGuestSheet.close();
        if (chosen.multiGuestEnabled) this.openGuests();
      },
    }, 'Start Multi-guest / Apply');
    this.multiGuestSheet.body.replaceChildren(
      h('header', { class: 'lc-sheet-header' },
        h('button', { class: 'lc-sheet-back', type: 'button', 'aria-label': t('back'), onclick: () => this.multiGuestSheet.close() }, '‹'),
        h('strong', {}, t('multiGuestSettings'))),
      section(t('guestLayout'), grid),
      section(t('admission'), autoAccept, radios, note(t('guestAdmissionSupportNote'))),
      applyBtn);
  }

  // ---- Moderation -------------------------------------------------------------------------------------------
  #renderModeration() {
    const s = this.session, settings = s.settings;
    // Don't wipe the search box while the host is typing in it.
    const typing = this.moderationSheet.body.contains(document.activeElement) && document.activeElement.matches('input[type="search"]');
    const people = this.#people();
    const byId = id => people.find(person => person.userId === id) || { userId: id, name: 'QUNDA' };
    const muted = (settings.mutedIds || []).map(byId);
    const blocked = (settings.blockedIds || []).map(byId);

    const list = h('div', { class: 'lc-list' });
    const paint = () => {
      const q = this.modQuery.trim().toLowerCase();
      const watching = this.#people().filter(person => person.online && !person.blocked && (!q || (person.name || '').toLowerCase().includes(q)))
        .sort((a, b) => (b.state === 'speaker') - (a.state === 'speaker') || (a.name || '').localeCompare(b.name || ''));
      list.replaceChildren(...(watching.length ? watching.slice(0, 200).map(person => {
        const row = personRow(person,
          person.commentMuted
            ? actionBtn(t('unmute'), event => { event.stopPropagation(); run(s, 'unmute-comments', { target: person.userId }); })
            : actionBtn(t('muteComments'), event => { event.stopPropagation(); run(s, 'mute-comments', { target: person.userId }); }),
          s.membersAvailable ? confirmButton(t('removeFromLive'), () => run(s, 'kick', { target: person.userId }, t('removed'))) : null);
        row.classList.add('tappable');
        row.addEventListener('click', event => { if (!event.target.closest('button')) this.openPerson(person); });
        return row;
      }) : [note(t('noViewers'))]));
    };
    if (typing) { paint(); this.moderationSheet.body.querySelector('.lc-list')?.replaceWith(list); return; }
    const search = h('input', { class: 'field', type: 'search', placeholder: t('searchViewers'), value: this.modQuery });
    search.addEventListener('input', () => { this.modQuery = search.value; paint(); });
    paint();

    this.moderationSheet.body.replaceChildren(
      section(t('comments2'),
        segmented('lcModComments', [['everyone', t('commentsEveryone')], ['followers', t('commentsFollowers')], ['off', t('commentsOff')]], settings.comments || 'everyone',
          value => run(s, 'settings', { comments: value })),
        h('div', { class: 'lc-label' }, t('slowMode')),
        segmented('lcModSlow', SLOW_STEPS.map(step => [step, step ? `${step}${t('seconds')}` : t('slowOff')]), settings.slowMode || 0,
          value => run(s, 'settings', { slowMode: Number(value) })),
        toggleRow(t('filterLinks'), settings.filterLinks, value => run(s, 'settings', { filterLinks: value })),
        settings.pinned ? h('div', { class: 'lc-inline' }, h('span', { class: 'lc-note' }, `📌 ${settings.pinned.name || 'QUNDA'}: ${settings.pinned.body || ''}`),
          actionBtn(t('unpinComment'), () => run(s, 'unpin'))) : null),
      section(t('viewersTitle'), search, list),
      section(`${t('mutedCommenters')} (${muted.length})`,
        ...(muted.length ? muted.map(person => personRow(person, actionBtn(t('unmute'), () => run(s, 'unmute-comments', { target: person.userId })))) : [note(t('noneYet'))])),
      section(`${t('removedPeople')} (${blocked.length})`,
        ...(blocked.length ? blocked.map(person => personRow(person, actionBtn(t('unblock'), () => run(s, 'unblock', { target: person.userId })))) : [note(t('noneYet'))])),
    );
  }

  #renderCommentSafety() {
    const s = this.session, settings = s.settings;
    const close = h('button', { class: 'lc-sheet-close', type: 'button', 'aria-label': t('close'), onclick: () => this.commentSafetySheet.close() }, '×');
    const header = h('header', { class: 'lc-sheet-header' }, h('strong', {}, t('commentSafety') || 'Comment Safety'), close);

    this.commentSafetySheet.body.replaceChildren(
      header,
      section(t('comments2'),
        segmented('lcModComments', [['everyone', t('commentsEveryone')], ['followers', t('commentsFollowers')], ['off', t('commentsOff')]], settings.comments || 'everyone',
          value => run(s, 'settings', { comments: value })),
        h('div', { class: 'lc-label' }, t('slowMode')),
        segmented('lcModSlow', SLOW_STEPS.map(step => [step, step ? `${step}${t('seconds')}` : t('slowOff')]), settings.slowMode || 0,
          value => run(s, 'settings', { slowMode: Number(value) })),
        toggleRow(t('filterLinks'), settings.filterLinks, value => run(s, 'settings', { filterLinks: value })),
        settings.pinned ? h('div', { class: 'lc-inline' }, h('span', { class: 'lc-note' }, `📌 ${settings.pinned.name || 'QUNDA'}: ${settings.pinned.body || ''}`),
          actionBtn(t('unpinComment'), () => run(s, 'unpin'))) : null)
    );
  }

  #renderBlockedAccounts() {
    const s = this.session, settings = s.settings;
    const close = h('button', { class: 'lc-sheet-close', type: 'button', 'aria-label': t('close'), onclick: () => this.blockedAccountsSheet.close() }, '×');
    const header = h('header', { class: 'lc-sheet-header' }, h('strong', {}, t('blockedAccounts') || 'Blocked Accounts'), close);

    const people = this.#people();
    const byId = id => people.find(person => person.userId === id) || { userId: id, name: 'QUNDA' };
    const blocked = (settings.blockedIds || []).map(byId);

    this.blockedAccountsSheet.body.replaceChildren(
      header,
      section(`${t('blockedAccounts') || 'Blocked Accounts'} (${blocked.length})`,
        ...(blocked.length ? blocked.map(person => personRow(person,
          actionBtn(t('unblock') || 'Unblock', () => {
            run(s, 'unblock', { target: person.userId }).then(() => this.#renderBlockedAccounts());
          })
        )) : [note(t('noneYet') || 'No blocked accounts')]))
    );
  }

  // ---- Viewers ----------------------------------------------------------------------------------------------
  #renderViewers() {
    const keep = this.viewerSheet.body.contains(document.activeElement);
    const search = h('input', { class: 'field', type: 'search', placeholder: t('searchViewers'), value: this.query });
    const list = h('div', { class: 'lc-list' });
    const paint = () => {
      const q = this.query.trim().toLowerCase();
      const people = this.#people().filter(person => person.online && !person.blocked && (!q || (person.name || '').toLowerCase().includes(q)))
        .sort((a, b) => (b.state === 'speaker') - (a.state === 'speaker') || (a.name || '').localeCompare(b.name || ''));
      this.viewerSheet.title = `${t('viewersTitle')} (${people.length})`;
      list.replaceChildren(...(people.length ? people.slice(0, 200).map(person => {
        const row = personRow(person,
          person.state === 'speaker' ? h('span', { class: 'lc-tag' }, t('onStage')) : person.invited ? h('span', { class: 'lc-tag' }, t('invited')) : null,
          h('button', { class: 'icon-btn lc-more', type: 'button', 'aria-label': t('moderation'), html: icon.shield }));
        row.classList.add('tappable');
        row.addEventListener('click', () => this.openPerson(person));
        return row;
      }) : [note(t('noViewers'))]));
    };
    search.addEventListener('input', () => { this.query = search.value; paint(); });
    paint();
    this.viewerSheet.body.replaceChildren(search, list);
    if (keep) search.focus({ preventScroll: true });
  }

  // ---- One person -------------------------------------------------------------------------------------------
  #renderPerson() {
    const s = this.session;
    const focus = this.focus;
    if (!focus) return;
    const person = this.#people().find(entry => entry.userId === focus.userId) || { ...focus.fallback, state: focus.fallback.state || 'viewer' };
    const message = focus.message;
    const id = person.userId;
    const pinnedId = s.settings.pinned?.id;
    const close = () => this.personSheet.close();
    this.personSheet.title = person.name || 'QUNDA';

    const stage = !s.membersAvailable ? [] : person.state === 'speaker'
      ? [person.hostMuted
          ? actionBtn(t('unmuteMic'), () => run(s, 'allow-mic', { target: id }))
          : actionBtn(t('muteMic'), () => run(s, 'mute', { target: id })),
         actionBtn(t('removeFromStage'), () => run(s, 'remove', { target: id }))]
      : person.state === 'pending' && !person.invited
        ? [actionBtn(t('accept'), () => run(s, 'approve', { target: id }), 'pill-btn hot'), actionBtn(t('decline'), () => run(s, 'reject', { target: id }))]
        : person.invited
          ? [actionBtn(t('cancelInvite'), () => run(s, 'cancel-invite', { target: id }))]
          : person.blocked ? [] : [actionBtn(t('invite'), () => run(s, 'invite', { target: id }, t('inviteSent')), 'pill-btn hot')];

    this.personSheet.body.replaceChildren(
      h('div', { class: 'lc-person-head' }, avatar(person, 56), h('b', {}, person.name || 'QUNDA'),
        person.state === 'speaker' ? h('span', { class: 'lc-tag' }, t('onStage')) : null),
      message ? h('blockquote', { class: 'lc-quote' }, message.body) : null,
      h('div', { class: 'lc-actions' },
        this.openProfile ? actionBtn(t('viewProfile'), () => { close(); this.openProfile({ id, name: person.name, avatar: person.avatar }); }) : null,
        ...stage,
        message && message.id !== pinnedId ? actionBtn(`📌 ${t('pinComment')}`, async () => { if (await run(s, 'pin', { id: message.id }, t('pinned'))) close(); }) : null,
        message && message.id === pinnedId ? actionBtn(t('unpinComment'), () => run(s, 'unpin')) : null,
        message ? actionBtn(t('deleteComment'), async () => { if (await run(s, 'delete-message', { id: message.id })) close(); }) : null,
        person.commentMuted
          ? actionBtn(t('unmuteComments'), () => run(s, 'unmute-comments', { target: id }))
          : actionBtn(t('muteComments'), () => run(s, 'mute-comments', { target: id })),
        person.blocked
          ? actionBtn(t('unblock'), () => run(s, 'unblock', { target: id }))
          : s.membersAvailable ? confirmButton(t('removeFromLive'), async () => { if (await run(s, 'kick', { target: id }, t('removed'))) close(); }) : null),
    );
  }
}

/** Viewer-side prompt shown when the host invites them on stage. */
export class InvitePrompt {
  constructor(session, hostName) {
    this.session = session;
    this.sheet = new Sheet({ title: t('joinLive'), className: 'lc-sheet lc-invite' });
    this.sheet.body.append(
      h('p', { class: 'lc-invite-text' }, h('b', {}, hostName || 'QUNDA'), ' ', t('invitedYou')),
      h('div', { class: 'lc-actions' },
        actionBtn(t('accept'), async () => {
          this.sheet.close();
          try { await session.acceptInvite(); } catch (error) { toast(error?.message || t('liveUnavailable')); }
        }, 'pill-btn hot wide'),
        actionBtn(t('decline'), () => { this.sheet.close(); session.declineInvite().catch(() => {}); }, 'pill-btn wide')));
  }
  open() { this.sheet.open(); }
  destroy() { this.sheet.root.remove(); }
}
