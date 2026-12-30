// Feed view: full-screen vertical short-video feed on top of VerticalPager + playback manager.
//  - 3–5 slides in the DOM, recycled; video sources only on the active slide and its neighbours.
//  - Renders the device copy instantly, then merges background refreshes without moving the user.
//  - Double-tap to like (with burst), tap to pause / unmute (videos) or open full size (photos),
//    rail: profile+follow, like, comments, save, gift, share.
import { config } from '../config.js';
import { auth, isOnline, supabase } from '../core/net.js';
import { bus, idle } from '../core/events.js';
import { device } from '../core/device.js';
import { setImage, poster, mediaKind, publicMediaUrl, TRANSPARENT_VIDEO_POSTER } from '../core/media.js';
import { t } from '../core/i18n.js';
import { feed, actions, deletedPosts, watchPosts } from '../data/feed.js';
import { lives } from '../data/live.js';
import { profiles } from '../data/profiles.js';
import { VerticalPager } from './pager.js';
import { playback } from './playback.js';
import { h, icon, count, toast, paintAvatar, brandMark, avatar, mediaPlaceholder } from './dom.js';
import { groupInviteCard, GroupJoinRequestSheet } from './group-recruitment.js';

const DOUBLE_TAP_MS = 260;
const downloadIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v10.2l3.6-3.6 1.4 1.4-6 6-6-6 1.4-1.4 3.6 3.6V3zM4 19h16v2H4z"/></svg>';
const downloadedIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.2 17.2-5-5 1.4-1.4 3.6 3.6 9.2-9.2 1.4 1.4z"/></svg>';
const postMediaUrl = post => publicMediaUrl(String(post?.media?.url || post?.media_url || ''));
const postPreviewUrl = post => publicMediaUrl(String(post?.media?.previewItems?.[0] || post?.media_preview_items?.[0] || postMediaUrl(post)));
const postActionMediaKind = (slide, post) => {
  const media = post?.media || {};
  const hints = [media.mediaType, media.type, media.kind, post?.mediaType, post?.media_type, post?.type, post?.kind]
    .map(value => String(value || '').toLowerCase());
  if (hints.some(value => /^video(?:\/|$)/.test(value))) return 'video';
  if (hints.some(value => /^(?:image|photo)(?:\/|$)/.test(value))) return 'image';
  if (slide?._refs?.video && !slide._refs.video.hidden) return 'video';
  if (slide?._refs?.img && !slide._refs.img.hidden) return 'image';
  const mime = String(media.mimeType || media.mime_type || post?.mimeType || post?.mime_type || '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  const url = postMediaUrl(post);
  if (/\.(mp4|m4v|mov|webm|ogv|3gp)(?:[?#]|$)/i.test(url)) return 'video';
  return mediaKind(post);
};
const hasFeedPosts = value => Array.isArray(value?.posts)
  && value.posts.some(post => post && typeof post === 'object' && !post.kind && post.id && !deletedPosts.has(post.id));
const displayText = value => {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  if (/^(?:null|undefined)$/i.test(cleaned)) return '';
  return cleaned.replace(/\b(?:null|undefined)\b/gi, '').replace(/\s{2,}/g, ' ').trim();
};
const displayName = name => typeof name === 'string' && name.trim() && !/^(null|undefined)$/i.test(name.trim())
  ? name
  : 'QUNDA';

export class FeedView {
  constructor(root, { requireLogin, openComments, openGifts, openProfile, openFollowers, openPost, beginProfileTransition, beginFollowersTransition }) {
    this.root = root;
    this.hooks = {
      requireLogin, openComments, openGifts, openProfile, openFollowers, openPost,
      beginProfileTransition, beginFollowersTransition,
    };
    this.scope = null;
    this.unsubscribe = null;
    this.interacted = false;
    this.statusKind = null;
    this.statusSuppressed = false;
    this.offlineNoticeMessage = h('span', {}, t('offline'));
    this.offlineRetry = h('button', {
      class: 'pill-btn', type: 'button',
      style: 'padding:4px 10px;font-size:11px;pointer-events:auto',
      onclick: () => {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(12);
          }
        } catch { /* WebView safe */ }
        this.reload();
      },
    }, t('retry'));
    this.offlineNotice = h('div', {
      class: 'feed-offline-notice',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    }, this.offlineNoticeMessage, this.offlineRetry);
    this.downloadStates = new Map();
    this.downloadResetTimers = new Map();
    this.pendingMediaTaps = new WeakMap();
    this.status = h('div', { class: 'feed-status', hidden: true });
    this.surface = h('div', { class: 'feed-pager', tabindex: '0', 'aria-roledescription': 'carousel', 'aria-label': 'Feed' });
    root.append(this.surface, this.status, this.offlineNotice);
    bus.on('offline', () => this.#updateOfflineNotice());
    bus.on('online', () => this.#updateOfflineNotice());
    addEventListener('online', () => this.#refreshOnlineFeed());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) this.#refreshOnlineFeed();
    });
    addEventListener('mw:networkchange', () => this.#sources(this.pager.mounted));
    document.addEventListener('mw:sheetchange', () => {
      this.statusSuppressed = [...document.querySelectorAll('.sheet-layer')].some(layer => !layer.hidden);
      this.status.hidden = this.statusSuppressed || !this.statusKind;
    });

    this.pager = new VerticalPager(this.surface, {
      radius: device.windowRadius,
      keyOf: post => post.id,
      create: () => this.#createSlide(),
      bind: (slide, post) => this.#bind(slide, post),
      update: (slide, post) => this.#paintCounts(slide, post),
      release: slide => this.#release(slide),
      afterRender: mounted => this.#sources(mounted),
      onChange: index => {
        if (index > 0) this.interacted = true;
        const item = this.pager.items[index];
        this.#trackView(item);
        if (item?.kind === 'ad') this.promoModule?.adImpression(item.ad);
        try {
          const state = {
            view: document.getElementById('shell')?.dataset.view || 'home',
            scope: this.scope || 'foryou',
            postId: item?.id || null,
            postIndex: index,
            timestamp: Date.now(),
          };
          sessionStorage.setItem('mw_app_saved_state', JSON.stringify(state));
          localStorage.setItem('mw_app_saved_state', JSON.stringify(state));
        } catch { /* WebView safe */ }
      },
      onNearEnd: () => this.source?.more().catch(error => {
        console.warn('[feed] next page could not be loaded', error);
        toast(displayText(error?.message) || t('retry'));
      }),
      onHorizontalSwipe: (direction, post) => {
        if (post?.kind || !post?.author?.id) return;
        const state = this.panelSwipe;
        if (state?.direction === direction) return;
        if (direction === 'right') {
          Promise.resolve().then(() => this.hooks.openProfile?.(post.author, { fullscreen: true }))
            .catch(error => console.error('[feed] profile panel could not be opened.', error));
        } else {
          Promise.resolve().then(() => this.hooks.openFollowers?.(post.author))
            .catch(error => console.error('[feed] connections panel could not be opened.', error));
        }
      },
      onHorizontalDrag: (phase, direction, progress, post, event, committed) => {
        if (phase === 'start') {
          if (post?.kind || !post?.author?.id) return;
          const side = direction === 'right' ? 'profile' : 'connections';
          const state = { side, direction, progress: 0, view: null, ended: false, commit: false, cancelled: false, failed: false };
          this.panelSwipe = state;
          const setFeedProgress = (value, animate = false) => {
            if (this.panelSwipe !== state) return;
            clearTimeout(state.resetTimer);
            this.root.style.willChange = 'transform';
            this.root.style.transition = animate ? 'transform 300ms cubic-bezier(.2,.85,.25,1)' : 'none';
            const sign = side === 'profile' ? 1 : -1;
            this.root.style.transform = `translate3d(${sign * window.innerWidth * value}px,0,0)`;
          };
          const setFeedBackProgress = (value, animate = false) => {
            if (this.panelSwipe !== state) return;
            clearTimeout(state.resetTimer);
            this.root.style.willChange = 'transform';
            this.root.style.transition = animate ? 'transform 300ms cubic-bezier(.2,.85,.25,1)' : 'none';
            const sign = side === 'profile' ? 1 : -1;
            this.root.style.transform = `translate3d(${sign * window.innerWidth * (1 - value)}px,0,0)`;
          };
          const transition = {
            setProgress: setFeedProgress,
            setBackProgress: setFeedBackProgress,
            finish: () => {
              setFeedProgress(0, true);
              state.resetTimer = setTimeout(() => {
                if (this.panelSwipe !== state) return;
                this.root.style.removeProperty('transform');
                this.root.style.removeProperty('transition');
                this.root.style.removeProperty('will-change');
              }, 330);
            },
            dispose: () => {
              if (this.panelSwipe !== state) return;
              setFeedProgress(0, true);
              state.resetTimer = setTimeout(() => {
                if (this.panelSwipe !== state) return;
                this.root.style.removeProperty('transform');
                this.root.style.removeProperty('transition');
                this.root.style.removeProperty('will-change');
                this.panelSwipe = null;
              }, 330);
            },
          };
          state.transition = transition;
          const begin = side === 'profile'
            ? this.hooks.beginProfileTransition
            : this.hooks.beginFollowersTransition;
          const openFallback = () => Promise.resolve().then(() => side === 'profile'
            ? this.hooks.openProfile?.(post.author, { fullscreen: true })
            : this.hooks.openFollowers?.(post.author))
            .catch(error => console.error(`[feed] ${side} fallback could not be opened.`, error));
          state.openFallback = openFallback;
          Promise.resolve().then(() => begin?.(post.author, transition))
            .then(view => {
              if (!view) throw new Error(`Interactive ${side} transition could not be opened.`);
              if (this.panelSwipe !== state || state.cancelled) {
                view.finishInteractive(false);
                return;
              }
              state.view = view;
              view.setInteractiveProgress(state.progress);
              if (state.ended) {
                if (state.commit) view.finishInteractive(true);
                else view.finishInteractive(false);
              }
            })
            .catch(error => {
              state.failed = true;
              console.warn(`[feed] interactive ${side} transition could not be opened.`, error);
              if (state.ended && state.commit) openFallback();
              transition.finish();
            });
          return;
        }
        const state = this.panelSwipe;
        if (!state || direction !== state.direction) return;
        if (phase === 'move') {
          state.progress = progress;
          state.transition.setProgress(progress);
          state.view?.setInteractiveProgress(progress);
          return;
        }
        if (phase === 'end') {
          state.ended = true;
          state.commit = Boolean(committed);
          state.progress = committed ? 1 : 0;
          if (state.view) state.view.finishInteractive(state.commit);
          else if (!state.commit) state.cancelled = true;
          else if (state.failed) state.openFallback?.();
        }
      },
    });
    this.#bindEvents();
    playback.onMute(muted => {
      this.root.classList.toggle('is-muted', muted);
      this.pager.mounted.forEach(slide => this.#paintMute(slide, muted));
    });
    this.root.classList.toggle('is-muted', playback.muted);
    bus.on('follow', () => this.pager.mounted.forEach(slide => { this.#paintFollow(slide, slide._post); if (slide._post?.kind === 'suggest') this.#paintSuggest(slide); }));
    this.promo = { ads: [], people: [], groups: [] };
    this.promoStarted = false;
    this.promoGeneration = 0;
    this.groupJoinRequestSheet = new GroupJoinRequestSheet();
    bus.on('auth', () => {
      this.promoGeneration++;
      this.promo = { ads: [], people: [], groups: [] };
      this.promoModule = null;
      this.promoStarted = false;
      if (hasFeedPosts(this.source?.source?.value)) this.#loadPromoted();
    });
    lives.subscribe(() => {
      if (this.lastValue?.source === this.source) {
        this.#apply(this.lastValue.value, this.lastValue.source);
      }
    });
  }

  /** Switches feed scope. Cached posts paint immediately. */
  show(scope) {
    if (!['foryou', 'following', 'friends', 'community'].includes(scope)) return;
    this.root.dataset.scope = scope;
    document.querySelectorAll('.scope-tabs [role="tab"]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.scope === scope
        || (scope === 'community' && button.hasAttribute('data-community'))));
    });
    idle(() => watchPosts(() => this.scope).catch(error => console.warn('[feed] realtime setup failed', error)), 1800);
    if (scope === this.scope) { this.reload(); return; }
    this.scope = scope;
    this.unsubscribe?.();
    this.interacted = false;
    this.source = feed(scope);
    this.lastValue = null;
    this.pager.setItems([], { keepKey: false });
    this.#setStatus('loading');
    const source = this.source;
    this.unsubscribe = source.source.subscribe(value => this.#apply(value, source));
    source.load()
      .then(() => this.#emptyCheck(source))
      .catch(error => {
        if (source !== this.source) return;
        if (error !== source.source.error) console.error('[feed] scope could not be loaded', error);
        this.#updateOfflineNotice();
        this.#setStatus('feedLoadFailed', error);
      });
  }

  reload() {
    this.interacted = false;
    const source = this.source;
    if (!source) return Promise.resolve();
    this.#setStatus(this.pager.items.length || hasFeedPosts(source.source.value) ? null : 'loading');
    void source.refresh()
      .then(() => this.#emptyCheck(source))
      .catch(error => {
        if (source !== this.source) return;
        console.error('[feed] background refresh could not be completed', error);
        this.#updateOfflineNotice();
        if (!this.pager.items.length && !hasFeedPosts(source.source.value)) {
          this.#setStatus('feedLoadFailed', error);
        }
      });
    return Promise.resolve();
  }
  focus() { this.surface.focus({ preventScroll: true }); }
  restoreActivePost() {
    if (!this.pager?.items?.length) return;
    try {
      const raw = sessionStorage.getItem('mw_app_saved_state') || localStorage.getItem('mw_app_saved_state');
      const saved = raw ? JSON.parse(raw) : null;
      if (!saved) return;
      const items = this.pager.items;
      let targetIdx = -1;
      if (saved.postId) targetIdx = items.findIndex(p => p && p.id === saved.postId);
      if (targetIdx < 0 && Number.isInteger(saved.postIndex) && saved.postIndex > 0 && saved.postIndex < items.length) {
        targetIdx = saved.postIndex;
      }
      if (targetIdx >= 0 && targetIdx !== this.pager.index) {
        this.pager.goTo(targetIdx, { animate: false });
        this.interacted = true;
      }
    } catch (e) {
      console.warn('[feed] restoreActivePost skipped', e);
    }
  }

  paintDownload(slide, post) {
    const button = slide?._refs?.download;
    if (!button || !post) return;
    const state = this.downloadStates.get(post.id);
    const label = button.querySelector('b');
    const iconNode = button.querySelector('.rail-icon');
    const downloading = state?.status === 'downloading';
    const saved = state?.status === 'saved' || state?.status === 'started';
    button.disabled = Boolean(downloading);
    button.classList.toggle('downloading', Boolean(downloading));
    button.classList.toggle('downloaded', Boolean(saved));
    if (downloading) {
      const description = state.phase === 'watermark' ? t('applyingWatermark') : t('downloading');
      const progress = Number.isFinite(state.percent) ? ` ${state.percent}%` : '';
      label.textContent = progress.trim() || description;
      button.setAttribute('aria-label', `${description}${progress}`);
      button.title = `${description}${progress}`;
    } else if (state?.status === 'direct') {
      label.textContent = t('downloadShort');
      button.setAttribute('aria-label', t('downloadOpened'));
      button.title = button.getAttribute('aria-label');
      iconNode.innerHTML = downloadIcon;
    } else if (saved) {
      label.textContent = state.status === 'started' ? t('downloadStartedShort') : t('saved');
      const description = state.status === 'started' ? t('downloadStarted')
        : state.native ? t('downloadAndroidSaved')
          : state.watermarked ? t('downloadWatermarked') : t('downloadOriginalFallback');
      button.setAttribute('aria-label', description);
      button.title = button.getAttribute('aria-label');
      iconNode.innerHTML = downloadedIcon;
    } else {
      const imagePost = postActionMediaKind(slide, post) === 'image';
      const actionLabel = imagePost ? t('save') : t('downloadShort');
      label.textContent = actionLabel;
      button.setAttribute('aria-label', imagePost ? t('save') : t('downloadPost'));
      button.title = actionLabel;
      iconNode.innerHTML = downloadIcon;
    }
  }

  async downloadPost(slide, post) {
    if (!post?.id || !postMediaUrl(post) || !['image', 'video'].includes(mediaKind(post))) return;
    const current = this.downloadStates.get(post.id);
    if (current?.status === 'downloading') return;
    clearTimeout(this.downloadResetTimers.get(post.id));
    this.downloadResetTimers.delete(post.id);
    const state = { status: 'downloading', phase: 'download', percent: null, watermarked: false };
    this.downloadStates.set(post.id, state);
    const paint = () => this.pager.mounted.forEach(item => {
      if (item._post?.id === post.id) this.paintDownload(item, post);
    });
    paint();
    try {
      const { downloadPostMedia } = await import('../core/post-download.js');
      const result = await downloadPostMedia({
        url: postMediaUrl(post),
        postId: post.id,
        kind: mediaKind(post),
        onProgress: progress => {
          if (this.downloadStates.get(post.id) !== state) return;
          const nextPercent = Number.isFinite(progress.percent) ? Math.min(100, Math.max(0, Math.floor(progress.percent))) : null;
          if (nextPercent !== null && nextPercent <= (Number(state.percent) || 0)) return;
          state.phase = progress.phase;
          state.percent = nextPercent;
          paint();
        },
      });
      state.status = result.direct ? 'direct' : result.native ? 'saved' : 'started';
      state.native = Boolean(result.native);
      state.watermarked = result.watermarked;
      state.percent = result.direct ? null : 100;
      paint();
      const message = result.direct ? 'downloadOpened'
        : result.native ? 'downloadAndroidSaved'
          : result.watermarked ? 'downloadWatermarked' : 'downloadOriginalFallback';
      toast(result.error ? displayText(result.error) : t(message));
      this.downloadResetTimers.set(post.id, setTimeout(() => {
        if (this.downloadStates.get(post.id) !== state) return;
        this.downloadStates.delete(post.id);
        this.downloadResetTimers.delete(post.id);
        paint();
      }, 2600));
    } catch (error) {
      console.error('[feed] post media download failed', error);
      this.downloadStates.delete(post.id);
      clearTimeout(this.downloadResetTimers.get(post.id));
      this.downloadResetTimers.delete(post.id);
      paint();
      const message = {
        DOWNLOAD_PERMISSION_DENIED: 'downloadPermissionDenied',
        DOWNLOAD_BLOCKED: 'downloadBlocked',
        DOWNLOAD_UNAVAILABLE: 'downloadUnavailable',
      }[error?.code] || '';
      toast(displayText(error?.message) || t(message) || t('downloadFailed'));
    } finally {
      // Never leave a post permanently labeled as downloading after an import, fetch or native-plugin failure.
      if (this.downloadStates.get(post.id)?.status === 'downloading') {
        this.downloadStates.delete(post.id);
        paint();
      }
    }
  }

  // Sponsored content loads only after posts paint and each section is woven in as soon as it arrives.
  #loadPromoted() {
    if (this.promoStarted) return;
    this.promoStarted = true;
    const generation = this.promoGeneration;
    import('../data/promoted.js').then(promo => {
      this.promoModule = promo;
      const loadSection = (section, load) => {
        Promise.resolve().then(load).then(value => {
          if (generation !== this.promoGeneration) return;
          this.promo = { ...this.promo, [section]: value };
          if (this.lastValue?.source === this.source) this.#apply(this.lastValue.value, this.lastValue.source);
        }).catch(error => console.warn(`[feed] promoted ${section} could not be loaded`, error));
      };
      loadSection('ads', () => promo.loadAds());
      loadSection('people', () => promo.loadSuggestions());
      loadSection('groups', () => promo.loadGroupInvites());
    }).catch(error => {
      if (generation === this.promoGeneration) this.promoStarted = false;
      console.warn('[feed] promoted content unavailable', error);
    });
  }

  #apply(value, source = this.source) {
    if (source !== this.source) return;
    this.lastValue = { source, value };
    const live = post => post && typeof post === 'object' && !post.kind && post.id && !deletedPosts.has(post.id);
    const incoming = (value?.posts || []).filter(live);
    const current = this.pager.items.filter(live);
    let items = incoming;
    if (current.length && (this.interacted || this.pager.index > 0)) {
      // The user is mid-feed: update what they have, append what's new at the end — never jump.
      const byId = new Map(incoming.map(post => [post.id, post]));
      const kept = current.map(post => byId.get(post.id) || post);
      const known = new Set(kept.map(post => post.id));
      items = [...kept, ...incoming.filter(post => !known.has(post.id))];
    }
    if (this.scope === 'foryou' && this.promoModule) items = this.promoModule.weave(items, this.promo);
    const activeLiveList = Array.isArray(lives.value) ? lives.value : [];
    if (activeLiveList.length && this.scope !== 'community') {
      const liveCards = activeLiveList.map(item => ({
        id: `live-card-${item.room}`,
        kind: 'live-card',
        live: item,
        room: item.room,
        host: item.host,
        title: item.title,
        viewerCount: item.viewerCount,
      }));
      const liveCardIds = new Set(liveCards.map(c => c.id));
      const cleanItems = items.filter(post => !liveCardIds.has(post?.id));
      if (cleanItems.length > 0) {
        items = [cleanItems[0], ...liveCards, ...cleanItems.slice(1)];
      } else {
        items = [...liveCards];
      }
    }
    this.pager.setItems(items);
    if (!this.restoredState && items.length) {
      this.restoredState = true;
      try {
        const raw = sessionStorage.getItem('mw_app_saved_state') || localStorage.getItem('mw_app_saved_state');
        const saved = raw ? JSON.parse(raw) : null;
        if (saved && (saved.scope === this.scope || !saved.scope)) {
          if (saved.postId && items.some(p => p.id === saved.postId)) {
            const targetIdx = items.findIndex(p => p.id === saved.postId);
            if (targetIdx >= 0) {
              this.pager.goTo(targetIdx, { animate: false });
              this.interacted = true;
            }
          } else if (Number.isInteger(saved.postIndex) && saved.postIndex > 0 && saved.postIndex < items.length) {
            this.pager.goTo(saved.postIndex, { animate: false });
            this.interacted = true;
          }
        }
      } catch (e) {
        console.warn('[feed] active post restoration skipped', e);
      }
    }
    this.#updateOfflineNotice();
    if (items.length) {
      this.#setStatus(null);
      if (this.scope === 'foryou') this.#loadPromoted();
    }
  }

  #updateOfflineNotice() {
    const hasPosts = this.pager.items.some(post => post && !post.kind && post.id && !deletedPosts.has(post.id))
      || hasFeedPosts(this.source?.source?.value);
    const failed = Boolean(this.source?.source?.error) || !isOnline();
    this.offlineNoticeMessage.textContent = !isOnline() && hasPosts
      ? t('offlineShowingSavedPosts')
      : failed && hasPosts ? t('feedRefreshFailedSaved') : t('offline');
    this.offlineRetry.hidden = !hasPosts;
    this.offlineNotice.hidden = isOnline() && !failed;
    if (!this.offlineNotice.hidden && hasPosts) {
      this.statusKind = null;
      this.status.hidden = true;
    }
  }

  #refreshOnlineFeed() {
    this.#updateOfflineNotice();
    const source = this.source;
    if (!source || navigator.onLine === false) return;
    source.refresh().then(() => {
      if (source === this.source) this.#emptyCheck(source);
    }).catch(error => {
      console.warn('[feed] reconnect refresh failed', error);
      this.#updateOfflineNotice();
    });
  }

  #emptyCheck(source = this.source) {
    if (source !== this.source) return;
    this.#updateOfflineNotice();
    if (this.pager.items.length || hasFeedPosts(source?.source?.value)) {
      this.#setStatus(null);
      return;
    }
    if (source?.source.error) return this.#setStatus('feedLoadFailed', source.source.error);
    if (!isOnline()) return this.#setStatus('offline');
    this.#setStatus(this.scope === 'following' ? 'emptyFollowing' : this.scope === 'friends' ? 'emptyFriends' : 'empty');
  }

  #trackView(post) {
    const viewerId = auth.userId;
    if (!viewerId || !post?.id || post.kind || post.public_post) return;
    const key = `${viewerId}:${post.id}`;
    this.viewedPosts ||= new Set();
    if (this.viewedPosts.has(key)) return;
    this.viewedPosts.add(key);
    supabase().then(sb => sb.from('mw_post_views')
      .upsert({ post_id: post.id, viewer_id: viewerId }, { onConflict: 'post_id,viewer_id', ignoreDuplicates: true }))
      .then(({ error }) => {
        if (!error) return;
        this.viewedPosts.delete(key);
        console.warn('[feed] post view could not be recorded', error);
      })
      .catch(error => {
        this.viewedPosts.delete(key);
        console.warn('[feed] post view could not be recorded', error);
      });
  }

  #setStatus(kind, error = null) {
    clearTimeout(this.initialLoadTimer);
    this.initialLoadTimer = null;
    this.statusKind = kind;
    this.status.dataset.state = kind || 'ready';
    this.status.hidden = this.statusSuppressed || !kind;
    if (!kind) return;
    if (kind === 'feedLoadFailed' && (hasFeedPosts(this.source?.source?.value)
      || this.pager.items.some(post => post && !post.kind && post.id && !deletedPosts.has(post.id)))) {
      this.statusKind = null;
      this.status.hidden = true;
      this.#updateOfflineNotice();
      return;
    }
    if (kind === 'loading') {
      const source = this.source;
      this.initialLoadTimer = setTimeout(() => {
        if (source === this.source && this.statusKind === 'loading' && !this.pager.items.length) {
          this.#setStatus('feedLoadFailed');
        }
      }, 20000);
      this.status.replaceChildren(h('div', { class: 'skeleton-slide', 'aria-busy': 'true', 'aria-label': t('loading') }, h('i'), h('b'), h('span'), h('strong', { class: 'loading-label' }, t('loading'))));
      return;
    }
    const retryable = kind === 'offline' || kind === 'feedLoadFailed';
    const message = kind === 'feedLoadFailed'
      ? displayText(error?.message).slice(0, 240) || (error?.status ? `HTTP ${error.status}` : '')
      : '';
    this.status.replaceChildren(h('div', { class: 'empty-card' },
      h('p', {}, message || (kind === 'offline' ? t('offline') : t(kind))),
      retryable ? h('button', { class: 'pill-btn', type: 'button', onclick: () => { this.#setStatus('loading'); this.reload(); } }, t('retry'))
        : kind === 'empty' ? h('button', { class: 'pill-btn hot', type: 'button', 'data-nav': 'create' }, t('create')) : null));
  }

  // ---- Slides ----------------------------------------------------------------------------------------------
  #createSlide() {
    const video = h('video', { poster: TRANSPARENT_VIDEO_POSTER, playsinline: true, 'webkit-playsinline': true, loop: true, muted: true, preload: 'none', disablepictureinpicture: true, disableremoteplayback: true });
    const img = h('img', { alt: '', decoding: 'async', draggable: 'false' });
    const slideshowBadge = h('span', { class: 'slideshow-badge', hidden: true, 'aria-hidden': 'true' }, '▧');
    const text = h('div', { class: 'text-card' });
    const paused = h('span', { class: 'paused-badge', html: icon.play, hidden: true });
    const missing = mediaPlaceholder(t('imageUnavailable'));
    missing.hidden = true;
    const videoState = h('div', { class: 'video-state', hidden: true, 'aria-live': 'polite', style: 'position:absolute;left:50%;top:50%;z-index:8;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:10px;padding:12px 16px;border-radius:14px;background:rgba(3,10,32,.82);color:#fff;text-align:center' },
      h('span', {}, ''),
      h('button', { class: 'pill-btn', type: 'button', 'data-act': 'video-retry' }, t('retry')));
    const media = h('div', { class: 'media', 'data-act': 'media' }, video, img, text, missing, videoState, paused, slideshowBadge);
    const avatarNode = h('span', { class: 'avatar' });
    const follow = h('span', { class: 'follow-plus', 'data-act': 'follow', role: 'button', 'aria-label': t('follow'), html: icon.plus });
    const rail = (act, svg, label) => h('button', { class: `rail-btn rail-${act}`, type: 'button', 'data-act': act, 'aria-label': label }, h('span', { class: 'rail-icon', html: svg }), h('b', {}, ''));
    const like = rail('like', icon.heart, 'Like');
    const comment = rail('comment', icon.comment, t('comments'));
    const save = rail('save', icon.bookmark, t('save'));
    const download = rail('download', downloadIcon, t('downloadPost'));
    download.dataset.noSwipe = 'true';
    download.setAttribute('aria-live', 'polite');
    for (const type of ['pointerdown', 'touchstart']) download.addEventListener(type, event => event.stopPropagation());
    download.addEventListener('click', event => {
      event.stopPropagation();
      this.downloadPost(slide, slide._post);
    });
    const gift = rail('gift', icon.gift, t('gift'));
    const share = rail('share', icon.share, t('share'));
    const name = h('button', { class: 'meta-name', type: 'button', 'data-act': 'profile' });
    const caption = h('p', { class: 'meta-caption', 'data-act': 'caption' });
    const seek = h('input', { class: 'video-seek', type: 'range', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Seek video', 'data-no-swipe': 'true' });
    const currentTime = h('span', { class: 'video-time', 'aria-live': 'off' }, '0:00');
    const durationTime = h('span', { class: 'video-time', 'aria-live': 'off' }, '0:00');
    const mute = h('button', { class: 'video-mute', type: 'button', 'aria-label': 'Toggle video sound', 'aria-pressed': String(!playback.muted), 'data-no-swipe': 'true', onclick: event => {
      event.stopPropagation();
      const nextMuted = !playback.muted;
      playback.setMuted(nextMuted);
      video.muted = nextMuted;
      if (!nextMuted) {
        video.volume = 1;
        if (video.paused && playback.visible.has(video)) video.play().catch(() => {});
      }
    } },
    h('span', { class: 'i-muted', html: icon.muted }),
    h('span', { class: 'i-sound', html: icon.sound }));
    const rewind = h('button', {
      class: 'video-rewind',
      type: 'button',
      'aria-label': 'Rewind 10 seconds',
      'data-no-swipe': 'true',
      onclick: event => {
        event.stopPropagation();
        if (Number.isFinite(video.duration) && video.duration > 0) {
          video.currentTime = Math.max(0, video.currentTime - 10);
          updateSeek();
        }
      }
    }, '↺10');
    const videoControls = h('div', { class: 'video-controls', 'data-act': 'video-controls', 'data-no-swipe': true }, mute, rewind, currentTime, seek, durationTime);
    const stopSeekPropagation = event => event.stopPropagation();
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click']) videoControls.addEventListener(type, stopSeekPropagation);
    seek.addEventListener('input', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration * Number(seek.value) / 1000;
    });
    seek.addEventListener('change', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration * Number(seek.value) / 1000;
    });
    const seeking = event => {
      if (event.type === 'pointerdown') {
        slide.classList.add('controls-seeking', 'controls-visible');
        clearTimeout(slide._controlsTimer);
      } else {
        slide.classList.remove('controls-seeking');
        this.#showVideoControls(slide);
      }
    };
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'change', 'blur']) seek.addEventListener(type, seeking);
    const formatTime = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
      const whole = Math.floor(seconds);
      return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
    };
    const updateSeek = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      if (document.activeElement !== seek) seek.value = duration ? String(Math.round(video.currentTime / duration * 1000)) : '0';
      currentTime.textContent = formatTime(video.currentTime);
      durationTime.textContent = formatTime(duration);
      seek.setAttribute('aria-valuetext', `${formatTime(video.currentTime)} of ${formatTime(duration)}`);
      seek.style.setProperty('--seek-progress', `${duration ? video.currentTime / duration * 100 : 0}%`);
      seek.disabled = !duration;
    };
    for (const type of ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked']) video.addEventListener(type, updateSeek);
    // Sponsored label + call to action (ads) and the "Suggested for you" card; hidden on normal posts.
    const adBar = h('div', { class: 'ad-bar', hidden: true },
      h('div', { class: 'ad-line' }, h('span', { class: 'ad-tag' }, t('sponsored') || 'Sponsored'),
        h('button', { class: 'ad-hide', type: 'button', 'data-act': 'ad-hide', 'aria-label': 'Not interested' }, '✕')),
      h('button', { class: 'ad-cta', type: 'button', 'data-act': 'ad-cta' }, ''));
    const suggest = h('div', { class: 'suggest-card', hidden: true });
    const groupInvite = h('div', { class: 'group-invite-overlay', hidden: true });
    const liveCardAvatarNode = h('span', { class: 'avatar flc-avatar', style: '--s:72px' });
    const liveCardHostName = h('h2', { class: 'flc-host-name' });
    const liveCardTitle = h('p', { class: 'flc-title' });
    const liveCardViewersCount = h('b', { class: 'flc-viewers-count' }, '0');
    const liveCardWatchBtn = h('button', { class: 'pill-btn hot flc-watch-btn', type: 'button', 'data-act': 'open-live' }, t('liveWatch') || 'Watch LIVE');
    const liveCard = h('article', { class: 'feed-live-card', 'data-act': 'open-live', hidden: true },
      h('div', { class: 'flc-backdrop', 'aria-hidden': 'true' }),
      h('div', { class: 'flc-content' },
        h('div', { class: 'flc-header' },
          h('span', { class: 'live-badge pulsing' }, t('liveNow') || 'LIVE NOW'),
          h('span', { class: 'flc-viewers' }, h('span', { html: icon.eye }), liveCardViewersCount)
        ),
        h('div', { class: 'flc-body' },
          h('div', { class: 'flc-avatar-wrap' }, liveCardAvatarNode),
          liveCardHostName,
          liveCardTitle
        ),
        h('div', { class: 'flc-actions' }, liveCardWatchBtn)
      )
    );
    const rewardBadge = h('div', { class: 'post-reward-stats', hidden: true });
    const slide = h('section', { class: 'slide', 'aria-roledescription': 'slide' },
      media, brandMark(), h('div', { class: 'shade', 'aria-hidden': 'true' }),
      h('aside', { class: 'rail' }, h('div', { class: 'rail-author', 'data-act': 'profile' }, avatarNode, follow), like, comment, save, download, gift, share),
      h('div', { class: 'meta' }, name, caption, rewardBadge, adBar), suggest, groupInvite, liveCard,
      videoControls);
    const railNode = slide.querySelector('.rail');
    const metaNode = slide.querySelector('.meta');
    slide._refs = { media, rail: railNode, meta: metaNode, video, img, text, paused, missing, videoState, slideshowBadge, avatarNode, follow, like, comment, save, download, gift, share, name, caption, videoControls, mute, seek, currentTime, durationTime, adBar, suggest, groupInvite, liveCard, liveCardAvatarNode, liveCardHostName, liveCardTitle, liveCardViewersCount, liveCardWatchBtn, rewardBadge, updateSeek };
    let lastVideoTime = 0;
    let watchedSeconds = 0;
    let seekingDetected = false;
    let qualifiedRecorded = false;
    video.addEventListener('seeking', () => { seekingDetected = true; });
    video.addEventListener('timeupdate', () => {
      const post = slide._post;
      if (!post || mediaKind(post) !== 'video' || qualifiedRecorded || !auth.userId) return;
      if (String(post.author_id || post.author?.id) === String(auth.userId)) return;
      const cur = video.currentTime;
      const dur = video.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      if (seekingDetected) {
        seekingDetected = false;
        lastVideoTime = cur;
        return;
      }
      const delta = cur - lastVideoTime;
      if (delta > 0 && delta < 1.8) {
        watchedSeconds += delta;
      }
      lastVideoTime = cur;
      const ratio = watchedSeconds / dur;
      if (ratio >= 0.95 && !qualifiedRecorded) {
        qualifiedRecorded = true;
        supabase().then(sb => sb.rpc('record_qualified_view', {
          p_post_id: String(post.id),
          p_viewer_id: auth.userId,
        })).then(({ data, error }) => {
          if (!error && data?.success) {
            if (data.qualified_views_count != null) post.qualified_views_count = data.qualified_views_count;
            if (data.coins_awarded != null) post.coins_awarded_for_views = (post.coins_awarded_for_views || 0) + data.coins_awarded;
            const isOwn = Boolean(auth.userId && String(post.author?.id || post.author_id) === String(auth.userId));
            if (isOwn && slide._refs?.rewardBadge) {
              slide._refs.rewardBadge.textContent = `Qualified views: ${post.qualified_views_count}/500 · 95%+ · 🪙 ${post.coins_awarded_for_views || 0}`;
              slide._refs.rewardBadge.hidden = false;
            }
          }
        }).catch(err => console.warn('[rewards] record failed', err));
      }
    });
    const imagePointers = new Map();
    let imagePinch = null, imageScale = 1, imageX = 0, imageY = 0, suppressImageClickUntil = 0;
    const paintImageZoom = () => {
      const bounds = media.getBoundingClientRect();
      const fit = slide.dataset.fit === 'cover'
        ? Math.max(bounds.width / (img.naturalWidth || bounds.width), bounds.height / (img.naturalHeight || bounds.height))
        : Math.min(bounds.width / (img.naturalWidth || bounds.width), bounds.height / (img.naturalHeight || bounds.height));
      const maxX = Math.max(0, ((img.naturalWidth || bounds.width) * fit * imageScale - bounds.width) / 2);
      const maxY = Math.max(0, ((img.naturalHeight || bounds.height) * fit * imageScale - bounds.height) / 2);
      imageX = Math.max(-maxX, Math.min(maxX, imageX));
      imageY = Math.max(-maxY, Math.min(maxY, imageY));
      img.style.translate = `${imageX}px ${imageY}px`;
      img.style.scale = String(imageScale);
      media.classList.toggle('image-zoomed', imageScale > 1.05);
    };
    const resetImageZoom = () => {
      imagePointers.clear();
      imagePinch = null;
      imageScale = 1;
      imageX = imageY = 0;
      img.style.translate = '';
      img.style.scale = '';
      media.classList.remove('image-zoomed');
    };
    media.addEventListener('pointerdown', event => {
      if (event.target !== img || img.hidden || !slide._post || mediaKind(slide._post) !== 'image') return;
      imagePointers.set(event.pointerId, { x: event.clientX, y: event.clientY, prevX: event.clientX, prevY: event.clientY });
      media.setPointerCapture?.(event.pointerId);
      if (imagePointers.size > 1) {
        const points = [...imagePointers.values()];
        imagePinch = {
          distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
          scale: imageScale, x: imageX, y: imageY,
          centerX: (points[0].x + points[1].x) / 2,
          centerY: (points[0].y + points[1].y) / 2,
        };
        suppressImageClickUntil = performance.now() + 500;
        event.preventDefault();
      }
    });
    media.addEventListener('pointermove', event => {
      const point = imagePointers.get(event.pointerId);
      if (!point) return;
      point.x = event.clientX;
      point.y = event.clientY;
      if (imagePinch) {
        const points = [...imagePointers.values()];
        const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        const scale = Math.max(1, Math.min(4, imagePinch.scale * distance / Math.max(1, imagePinch.distance)));
        const centerX = (points[0].x + points[1].x) / 2;
        const centerY = (points[0].y + points[1].y) / 2;
        const bounds = media.getBoundingClientRect();
        const ratio = scale / imagePinch.scale;
        imageScale = scale;
        imageX = imagePinch.x + centerX - imagePinch.centerX + (imagePinch.centerX - bounds.left - bounds.width / 2) * (1 - ratio);
        imageY = imagePinch.y + centerY - imagePinch.centerY + (imagePinch.centerY - bounds.top - bounds.height / 2) * (1 - ratio);
        suppressImageClickUntil = performance.now() + 500;
        paintImageZoom();
        event.preventDefault();
      } else if (imagePointers.size === 1 && imageScale > 1.05) {
        imageX += point.x - point.prevX;
        imageY += point.y - point.prevY;
        point.prevX = point.x;
        point.prevY = point.y;
        suppressImageClickUntil = performance.now() + 500;
        paintImageZoom();
        event.preventDefault();
      } else {
        point.prevX = point.x;
        point.prevY = point.y;
      }
    });
    const endImagePointer = event => {
      if (!imagePointers.has(event.pointerId)) return;
      if (imagePinch) suppressImageClickUntil = performance.now() + 500;
      imagePointers.delete(event.pointerId);
      if (imagePointers.size < 2) imagePinch = null;
      if (imagePointers.size === 0) {
        if (imageScale <= 1.05) {
          resetImageZoom();
        }
      } else {
        for (const point of imagePointers.values()) { point.prevX = point.x; point.prevY = point.y; }
      }
    };
    media.addEventListener('pointerup', endImagePointer);
    media.addEventListener('pointercancel', endImagePointer);
    media.addEventListener('click', event => {
      if (performance.now() >= suppressImageClickUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    slide._refs.resetImageZoom = resetImageZoom;
    // Portrait media fills the screen; landscape media is letterboxed instead of cropped.
    const fitVideo = (w, h) => { if (w && h) slide.dataset.fit = h >= w * 1.2 ? 'cover' : 'contain'; };
    video.addEventListener('loadedmetadata', () => fitVideo(video.videoWidth, video.videoHeight));
    let videoWaitingTimer = 0;
    const setVideoState = (visible, message = '') => {
      videoState.hidden = !visible;
      videoState.querySelector('span').textContent = message;
    };
    video.addEventListener('waiting', () => {
      clearTimeout(videoWaitingTimer);
      videoWaitingTimer = setTimeout(() => setVideoState(true, t('loading')), 2500);
    });
    video.addEventListener('playing', () => {
      clearTimeout(videoWaitingTimer);
      setVideoState(false);
      paused.hidden = true;
    });
    video.addEventListener('pause', () => {
      if (playback.userPaused.has(video)) {
        paused.hidden = false;
      }
    });
    video.addEventListener('canplay', () => {
      clearTimeout(videoWaitingTimer);
      setVideoState(false);
    });
    video.addEventListener('error', () => {
      const code = video.error?.code;
      const isOffline = navigator.onLine === false || !isOnline();
      const message = isOffline
        ? (t('videoUnavailableOffline') || 'Video unavailable offline')
        : code === 3 || code === 4 ? t('mediaPlaybackFailed') : t('mediaNetworkFailed');

      console.error('[playback] video error encountered:', {
        url: video.getAttribute('src') || video.src,
        error: video.error,
        code,
        networkState: video.networkState,
        readyState: video.readyState,
      });

      const post = slide._post;
      if (post && mediaKind(post) === 'video') {
        const still = poster(postMediaUrl(post), device.mediaWidth);
        if (still) {
          setImage(slide._refs.img, still, Math.min(720, device.mediaWidth), { quality: 66, onFail: () => {} });
          slide._refs.img.hidden = false;
        }
      }
      setVideoState(true, message);
    });
    videoState.querySelector('[data-act="video-retry"]').addEventListener('click', event => {
      event.stopPropagation();
      setVideoState(false);
      playback.retry(video);
    });
    playback.observe(video);
    return slide;
  }

  #bind(slide, post, index = this.pager.index) {
    slide._post = post;
    const r = slide._refs;
    if (post?.kind === 'live-card') {
      slide.dataset.kind = 'live-card';
      if (r.media) r.media.hidden = true;
      if (r.rail) r.rail.hidden = true;
      if (r.meta) r.meta.hidden = true;
      if (r.videoControls) r.videoControls.hidden = true;
      if (r.adBar) r.adBar.hidden = true;
      if (r.suggest) r.suggest.hidden = true;
      if (r.groupInvite) r.groupInvite.hidden = true;
      if (r.liveCard) {
        r.liveCard.hidden = false;
        r.liveCard.setAttribute('data-room', post.room || '');
        paintAvatar(r.liveCardAvatarNode, post.host, 72);
        r.liveCardHostName.textContent = displayName(post.host?.name);
        r.liveCardTitle.textContent = post.title || t('live');
        r.liveCardViewersCount.textContent = `${count(post.viewerCount || 1)} ${t('viewers')}`;
        r.liveCardWatchBtn.setAttribute('data-room', post.room || '');
      }
      return;
    }
    if (r.liveCard) r.liveCard.hidden = true;
    if (r.media) r.media.hidden = false;
    if (r.rail) r.rail.hidden = false;
    if (r.meta) r.meta.hidden = false;
    const type = mediaKind(post);
    slide.dataset.type = type;
    if (post.kind) slide.dataset.kind = post.kind; else delete slide.dataset.kind;
    r.adBar.hidden = post.kind !== 'ad';
    r.suggest.hidden = post.kind !== 'suggest';
    r.groupInvite.hidden = post.kind !== 'group-invite';
    for (const action of [r.like, r.comment, r.save, r.gift, r.share, r.follow]) action.hidden = Boolean(post.public_post);
    r.download.hidden = Boolean(post.kind) || type === 'text';
    this.paintDownload(slide, post);
    r.video.hidden = type !== 'video';
    r.img.hidden = type !== 'image';
    r.text.hidden = type !== 'text';
    if (post.kind === 'group-invite') {
      r.video.hidden = true;
      r.img.hidden = true;
      r.text.hidden = true;
      r.groupInvite.replaceChildren(groupInviteCard(post.group));
    }
    r.paused.hidden = true;
    r.videoControls.hidden = type !== 'video';
    slide.classList.remove('controls-visible', 'controls-seeking');
    clearTimeout(slide._controlsTimer);
    r.seek.value = '0';
    r.seek.disabled = true;
    r.currentTime.textContent = '0:00';
    r.durationTime.textContent = '0:00';
    r.seek.style.setProperty('--seek-progress', '0%');
    this.#paintMute(slide, playback.muted);
    r.resetImageZoom();
    r.missing.hidden = true;
    r.videoState.hidden = true;
    r.slideshowBadge.hidden = (post.media?.items?.length || post.media_items?.length || 0) < 2;
    r.slideshowBadge.textContent = `▧ ${post.media?.items?.length || post.media_items?.length || 0}`;
    delete slide.dataset.fit;
    if (type === 'video') {
      const still = poster(postMediaUrl(post), device.mediaWidth);
      r.video.poster = still || TRANSPARENT_VIDEO_POSTER;
      if (r.video.getAttribute('src') === postMediaUrl(post)) r.updateSeek();
    } else r.video.poster = TRANSPARENT_VIDEO_POSTER;
    if (type === 'image') {
      r.img.hidden = false;
      r.img.alt = displayText(post.caption);
      r.img.loading = index === this.pager.index ? 'eager' : 'lazy';
      r.img.decoding = 'async';
      r.img.fetchPriority = index === this.pager.index ? 'high' : 'low';
      const preview = postPreviewUrl(post);
      setImage(r.img, preview, Math.min(720, device.mediaWidth), { quality: device.saveData ? 55 : 66, onFail: () => { if (slide._post !== post) return; r.img.hidden = true; r.missing.hidden = false; } });
    }
    else { r.img.onerror = null; r.img.removeAttribute('src'); }
    r.text.textContent = type === 'text' ? displayText(post.caption) : '';
    paintAvatar(r.avatarNode, post.author, 40);
    const authorName = displayText(post.author.username) || displayText(post.author.name);
    r.name.textContent = authorName ? `@${authorName}` : t('profile');
    r.caption.textContent = type === 'text' ? '' : displayText(post.caption);
    r.caption.classList.remove('open');
    this.#paintCounts(slide, post);
    this.#paintFollow(slide, post);
    const isOwn = Boolean(auth.userId && String(post.author?.id || post.author_id) === String(auth.userId));
    if (isOwn && r.rewardBadge) {
      const vCount = post.qualified_views_count || 0;
      const cAwarded = post.coins_awarded_for_views || 0;
      r.rewardBadge.textContent = `Qualified views: ${vCount}/500 · 95%+ · 🪙 ${cAwarded}`;
      r.rewardBadge.hidden = false;
    } else if (r.rewardBadge) {
      r.rewardBadge.hidden = true;
    }
    if (post.kind === 'ad') {
      r.name.textContent = displayText(post.ad.business) || displayText(post.ad.title);
      r.caption.textContent = [post.ad.title && post.ad.business ? displayText(post.ad.title) : '', displayText(post.ad.description)].filter(Boolean).join(' — ');
      r.adBar.querySelector('.ad-cta').textContent = `${displayText(post.ad.ctaLabel) || t('learnMore') || 'Learn more'} ›`;
      r.adBar.querySelector('.ad-cta').hidden = !post.ad.destination;
    }
    if (post.kind === 'suggest') { r.name.textContent = ''; r.caption.textContent = ''; this.#paintSuggest(slide); }
  }

  #paintSuggest(slide) {
    const people = this.promo.people.filter(person => !profiles.isFollowing(person.id) && !profiles.isRequested(person.id)).slice(0, 6);
    const title = t('suggestedForYou') || 'Suggested for you';
    slide._refs.suggest.replaceChildren(h('b', { class: 'suggest-title' }, title),
      people.length ? h('div', { class: 'suggest-grid' }, ...people.map(person => h('div', { class: 'suggest-person' },
        h('button', { class: 'suggest-face', type: 'button', 'data-act': 'suggest-profile', 'data-uid': person.id }, avatar(person, 64)),
        h('b', {}, displayText(person.name)), h('small', { class: 'muted' }, person.mutual ? `${count(person.mutual)} ${t('followers').toLowerCase()}` : displayText(person.username) ? `@${displayText(person.username)}` : ''),
        h('button', { class: 'pill-btn hot', type: 'button', 'data-act': 'suggest-follow', 'data-uid': person.id }, t('follow')))))
        : h('p', { class: 'muted center' }, '✓'));
  }

  #paintMute(slide, muted) {
    const button = slide._refs?.mute;
    if (!button) return;
    button.classList.toggle('is-muted', muted);
    button.setAttribute('aria-pressed', String(!muted));
  }

  #paintCounts(slide, post) {
    slide._post = post;
    const r = slide._refs;
    r.like.classList.toggle('on', !!post.liked);
    r.like.setAttribute('aria-pressed', String(!!post.liked));
    r.like.querySelector('b').textContent = count(post.likes);
    r.comment.querySelector('b').textContent = count(post.comments);
    r.save.classList.toggle('on', !!post.saved);
    r.save.setAttribute('aria-pressed', String(!!post.saved));
    r.save.querySelector('b').textContent = '';
    r.gift.querySelector('b').textContent = '';
    r.share.querySelector('b').textContent = '';
  }

  #paintFollow(slide, post) {
    if (!post) return;
    if (post.kind) { slide._refs.follow.hidden = true; return; }
    if (post.public_post) { slide._refs.follow.hidden = true; return; }
    const own = post.author.id === auth.userId;
    slide._refs.follow.hidden = own || profiles.isFollowing(post.author.id) || profiles.isRequested(post.author.id);
  }

  #release(slide) {
    clearTimeout(slide._controlsTimer);
    const pendingTap = this.pendingMediaTaps.get(slide);
    if (pendingTap) clearTimeout(pendingTap.timer);
    this.pendingMediaTaps.delete(slide);
    slide.classList.remove('controls-visible', 'controls-seeking');
    playback.source(slide._refs.video, null, 99);
    if (device.lowEnd) slide._refs.img.removeAttribute('src');
  }

  /** Attaches video sources only around the active slide. */
  #sources(mounted) {
    const active = this.pager.index;
    mounted.forEach((slide, index) => {
      const post = slide._post;
      const url = post && mediaKind(post) === 'video' ? postMediaUrl(post) : null;
      playback.source(slide._refs.video, url, index - active, { saveData: device.saveData || device.slowNetwork });
    });
  }

  #showVideoControls(slide) {
    slide.classList.add('controls-visible');
    clearTimeout(slide._controlsTimer);
    slide._controlsTimer = setTimeout(() => {
      if (!slide._refs.videoControls.contains(document.activeElement) && !slide.classList.contains('controls-seeking')) {
        slide.classList.remove('controls-visible');
      }
    }, 2600);
  }

  // ---- Interaction -----------------------------------------------------------------------------------------
  #bindEvents() {
    this.surface.addEventListener('click', event => {
      const target = event.target.closest('[data-act]');
      const slide = event.target.closest('.slide');
      const post = slide?._post;
      if (!target || !post) return;
      const act = target.dataset.act;
      if (act !== 'media') {
        const pendingTap = this.pendingMediaTaps.get(slide);
        if (pendingTap) clearTimeout(pendingTap.timer);
        this.pendingMediaTaps.delete(slide);
      }
      if (post.public_post) {
        if (act === 'profile') {
          event.stopPropagation();
          this.hooks.openProfile({
            id: post.profile_owner_id || post.author_id || post.user_id || post.owner_id || post.author?.id,
            username: post.profile_username || post.username || post.handle || post.author_username || post.author_handle,
            name: post.author_name || post.author?.name,
            avatar: post.author?.avatar,
          });
          return;
        }
        if (act === 'media') {
          if (mediaKind(post) === 'video') this.#tap(slide);
          else this.hooks.openPost?.(post);
        }
        return;
      }
      if (act === 'open-live') {
        event.stopPropagation();
        const room = target.dataset.room || target.closest('[data-room]')?.dataset.room || post?.room || post?.live?.room;
        if (room) this.hooks.openLive?.(room);
        return;
      }
      if (post.kind) {
        if (post.kind === 'group-invite' && act === 'group-request') {
          event.stopPropagation();
          if (this.hooks.requireLogin()) void this.groupJoinRequestSheet.open(post.group);
          return;
        }
        if (act === 'ad-cta' || (act === 'media' && post.kind === 'ad' && mediaKind(post) !== 'video' && post.ad.destination)) {
          event.stopPropagation();
          this.promoModule?.adClick(post.ad);
          if (/^https?:\/\//i.test(post.ad.destination || '')) window.open(post.ad.destination, '_blank', 'noopener');
          return;
        }
        if (act === 'ad-hide') {
          event.stopPropagation();
          this.promoModule?.dismissAd(post.ad);
          this.promo = { ...this.promo, ads: this.promo.ads.filter(ad => ad.id !== post.ad.id) };
          this.pager.next?.();
          setTimeout(() => this.lastValue && this.#apply(this.lastValue.value, this.lastValue.source), 350);
          return;
        }
        const uid = target.dataset.uid;
        if (act === 'suggest-follow' && uid) { event.stopPropagation(); if (this.hooks.requireLogin()) actions.follow(uid, true).catch(error => toast(displayText(error?.message) || t('retry'))); return; }
        if (act === 'suggest-profile' && uid) { event.stopPropagation(); const person = this.promo.people.find(p => p.id === uid); this.hooks.openProfile(person || { id: uid }); return; }
        if (act === 'media') this.#tap(slide);
        return;
      }
      if (act === 'media') {
        const pendingTap = this.pendingMediaTaps.get(slide);
        if (pendingTap?.postId === post.id && event.timeStamp - pendingTap.at < DOUBLE_TAP_MS) {
          clearTimeout(pendingTap.timer);
          this.pendingMediaTaps.delete(slide);
          this.#burst(slide, event.clientX, event.clientY);
          if (!post.liked) this.#like(post, true);
          return;
        }
        if (pendingTap) clearTimeout(pendingTap.timer);
        const nextTap = { at: event.timeStamp, postId: post.id, timer: null };
        nextTap.timer = setTimeout(() => {
          if (this.pendingMediaTaps.get(slide) !== nextTap) return;
          this.pendingMediaTaps.delete(slide);
          if (slide._post?.id === nextTap.postId) this.#tap(slide);
        }, DOUBLE_TAP_MS);
        this.pendingMediaTaps.set(slide, nextTap);
        return;
      }
      event.stopPropagation();
      if (act === 'like') this.#like(post, true);
      else if (act === 'save') { if (this.hooks.requireLogin()) actions.save(post, !post.saved).catch(error => this.#actionFailed(error)); }
      else if (act === 'follow') { if (this.hooks.requireLogin()) actions.follow(post.author.id, true).catch(error => toast(displayText(error?.message) || t('retry'))); }
      else if (act === 'comment') this.hooks.openComments(post);
      else if (act === 'gift') { if (this.hooks.requireLogin()) this.hooks.openGifts({ postId: post.id, to: post.author }); }
      else if (act === 'share') this.#share(post);
      else if (act === 'profile') this.hooks.openProfile(post.author);
      else if (act === 'caption') target.classList.toggle('open');
    });
  }

  #tap(slide) {
    const post = slide._post;
    if (!post) return;
    if (slide._refs?.resetImageZoom && mediaKind(post) === 'image') {
      const media = slide.querySelector('.media');
      if (media?.classList.contains('image-zoomed')) {
        slide._refs.resetImageZoom();
        return;
      }
    }
    const isClean = slide.classList.toggle('feed-clean-view');
    document.documentElement.classList.toggle('feed-clean-active', isClean);
    if (mediaKind(post) === 'video' && slide._refs?.video) {
      const playing = playback.toggle(slide._refs.video);
      if (slide._refs.paused) slide._refs.paused.hidden = playing;
      this.#showVideoControls(slide);
    }
  }

  #like(post, on) {
    if (!this.hooks.requireLogin()) return;

    this.copaCombos ||= new Map();
    let combo = this.copaCombos.get(post.id) || { count: 0, timer: null };
    combo.count = (combo.count % 15) + 1;
    clearTimeout(combo.timer);

    if (navigator.vibrate) {
      try { navigator.vibrate(Math.min(30, 8 + combo.count * 2)); } catch {}
    }

    const slide = [...this.surface.querySelectorAll('.slide')].find(s => s._post?.id === post.id);
    if (slide && slide._refs?.like) {
      const likeBtn = slide._refs.like;
      const scale = (1 + (combo.count - 1) * 0.08).toFixed(2);
      likeBtn.style.transform = `scale(${scale})`;
      likeBtn.style.filter = `drop-shadow(0 0 ${4 + combo.count * 2}px rgba(250,204,21,0.9))`;
      likeBtn.classList.add('on');
      likeBtn.setAttribute('aria-pressed', 'true');
      const b = likeBtn.querySelector('b');
      if (b) b.textContent = `${count(post.likes + 1)} (${combo.count})`;

      if (combo.count === 15) {
        const rect = likeBtn.getBoundingClientRect();
        const sRect = slide.getBoundingClientRect();
        const cx = rect.left - sRect.left + rect.width / 2;
        const cy = rect.top - sRect.top + rect.height / 2;
        this.#spawnFireworks(slide, cx, cy);
        combo.count = 0;
      }
    }

    post.liked = true;
    post.likes = Math.max(1, (post.likes || 0) + 1);

    combo.timer = setTimeout(() => {
      this.copaCombos.delete(post.id);
      if (slide && slide._refs?.like) {
        const likeBtn = slide._refs.like;
        likeBtn.style.transform = '';
        likeBtn.style.filter = '';
        const b = likeBtn.querySelector('b');
        if (b) b.textContent = count(post.likes);
      }
      actions.like(post, true).catch(() => {});
    }, 700);

    this.copaCombos.set(post.id, combo);
  }

  static COPA_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M18.5 3H5.5C4.67 3 4 3.67 4 4.5V7C4 9.21 5.79 11 8 11.23V13.5C8 15.43 9.57 17 11.5 17H12.5C14.43 17 16 15.43 16 13.5V11.23C18.21 11 20 9.21 20 7V4.5C20 3.67 19.33 3 18.5 3ZM6 5H8V7C7.45 7 7 6.55 7 6V5H6ZM18 7C18 7.55 17.55 8 17 8H16V5H18V7ZM14 13.5C14 14.33 13.33 15 12.5 15H11.5C10.67 15 10 14.33 10 13.5V5H14V13.5ZM19 5H22V7C22 8.1 21.1 9 20 9V7C20 5.9 19.1 5 18 5V5H19ZM5 5V7C5 5.9 4.1 5 3 5V7C1.9 7 1 6.1 1 5V3H4V5H5ZM12 19H8V21H16V19H12Z"/></svg>';

  #spawnFireworks(slide, cx, cy) {
    const cap = device.lowEnd ? 18 : 32;
    const existing = slide.querySelectorAll('.copa-particle').length;
    if (existing > 50) return;

    const colors = ['#facc15', '#ff3366', '#38bdf8', '#a855f7', '#22c55e', '#ffffff'];
    for (let i = 0; i < cap; i++) {
      const angle = (i / cap) * Math.PI * 2 + (Math.random() * 0.3 - 0.15);
      const speed = 65 + Math.random() * 100;
      const dx = Math.cos(angle) * speed;
      const dy = Math.sin(angle) * speed;
      const color = colors[i % colors.length];
      const particle = h('span', { class: 'copa-particle', html: FeedView.COPA_SVG });
      particle.style.left = `${cx}px`;
      particle.style.top = `${cy}px`;
      particle.style.color = color;
      particle.style.setProperty('--dx', `${dx}px`);
      particle.style.setProperty('--dy', `${dy}px`);
      particle.style.setProperty('--dur', `${0.65 + Math.random() * 0.35}s`);
      particle.addEventListener('animationend', () => particle.remove(), { once: true });
      slide.append(particle);
    }
  }

  #actionFailed(error) {
    if (error?.status === 401 || !auth.signedIn()) { this.hooks.requireLogin(true); return; }
    toast(displayText(error?.message) || t('retry'));
  }

  #burst(slide, x, y) {
    const rect = slide.getBoundingClientRect();
    const heart = h('span', { class: 'burst', html: icon.heart, style: `left:${x - rect.left}px;top:${y - rect.top}px;--r:${Math.round(Math.random() * 30 - 15)}deg` });
    heart.addEventListener('animationend', () => heart.remove(), { once: true });
    slide.append(heart);
  }

  async #share(post) {
    const url = `${location.origin}/share/${encodeURIComponent(post.id)}`;
    try {
      const { openShare } = await import('./share-sheet.js');
      openShare({ title: displayText(post.author?.name) || 'QUNDA', text: displayText(post.caption).slice(0, 120), url });
    } catch (error) {
      console.error('[feed] share sheet could not be opened', error);
      toast(t('retry'));
    }
  }
}
