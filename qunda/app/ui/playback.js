// Playback manager — IntersectionObserver-driven autoplay with pooled media prefetching and stall/timeout recovery.
import { offlineVideoSource, saveViewedVideo } from '../core/offline-images.js';

const THRESHOLD = 0.6;
const LOAD_TIMEOUT_MS = 8000;

class Playback {
  constructor() {
    this.muted = false;
    this.userPaused = new WeakSet();
    this.visible = new Set();
    this.observed = new Set();
    this.requestedSources = new WeakMap();
    this.loadTimeouts = new WeakMap();
    this.suspended = false;
    this.listeners = new Set();
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const video = entry.target;
        if (this.suspended) {
          this.visible.delete(video);
          continue;
        }
        if (entry.intersectionRatio >= THRESHOLD) {
          this.visible.add(video);
          this.activeVideo = video;
          this.#play(video);
        } else if (document.visibilityState === 'visible') {
          if (this.activeVideo === video) this.activeVideo = null;
          this.visible.delete(video);
          if (!video.paused) video.pause();
          if (!entry.isIntersecting || entry.intersectionRatio === 0) {
            this.userPaused.delete(video);
            if (video.readyState > 0 && video.currentTime > 0) try { video.currentTime = 0; } catch {}
          }
        }
      }
    }, { threshold: [0, THRESHOLD] });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.refreshObserved();
    });
  }

  observe(video) {
    if (this.observed.has(video)) return;
    this.observed.add(video);
    this.observer.observe(video);
  }
  unobserve(video) {
    this.clearTimeout(video);
    this.observer.unobserve(video);
    this.observed.delete(video);
    this.visible.delete(video);
    video.pause();
    if (video.getAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
  }

  refreshObserved() {
    this.visible.clear();
    this.observed.forEach(video => {
      this.observer.unobserve(video);
      this.observer.observe(video);
    });
  }

  clearTimeout(video) {
    const timer = this.loadTimeouts.get(video);
    if (timer) {
      clearTimeout(timer);
      this.loadTimeouts.delete(video);
    }
  }

  /** Force-recreate/re-prepare media source with a fresh cache bypass parameter. */
  retry(video) {
    if (!video) return;
    this.clearTimeout(video);
    const currentSrc = video.getAttribute('src') || video.src;
    if (!currentSrc) return;
    const bypassUrl = currentSrc.replace(/[?&]retry=\d+/, '') + (currentSrc.includes('?') ? '&' : '?') + 'retry=' + Date.now();
    console.warn('[playback] retrying video source with cache bypass:', bypassUrl);
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.src = bypassUrl;
    video.load();
    this.#watchTimeout(video, bypassUrl);
    video.play().catch(() => {});
  }

  #watchTimeout(video, url) {
    this.clearTimeout(video);
    const timer = setTimeout(() => {
      if (video.paused && video.readyState < 2 && this.observed.has(video)) {
        console.error('[playback] video load stall/timeout (>8s without data):', {
          url,
          error: video.error,
          code: video.error?.code,
          networkState: video.networkState,
          readyState: video.readyState,
        });
        // Auto retry once on stall
        if (!video._autoRetried) {
          video._autoRetried = true;
          this.retry(video);
        } else {
          video.dispatchEvent(new Event('error'));
        }
      }
    }, LOAD_TIMEOUT_MS);
    this.loadTimeouts.set(video, timer);
  }

  /** Attaches or detaches a source by distance from active slide (0 = active, ±1, ±2, ±3 = prefetch neighbours). */
  source(video, url, distance, { saveData = false } = {}) {
    const near = Math.abs(distance) <= 3; // prefetch next 2-3 posts ahead/behind
    if (!url || !near) {
      this.clearTimeout(video);
      if (video.getAttribute('src')) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      this.userPaused.delete(video);
      this.visible.delete(video);
      this.requestedSources.delete(video);
      return;
    }
    // Active slide preloads auto/metadata; neighbours preload metadata for instant playback
    const preload = distance === 0 ? 'auto' : 'metadata';
    const preloadChanged = video.preload !== preload;
    video.preload = preload;
    if (this.requestedSources.get(video) !== url) {
      video.pause();
      this.requestedSources.set(video, url);
      this.userPaused.delete(video);
      video._autoRetried = false;
      this.#watchTimeout(video, url);
      void offlineVideoSource(url).then(cached => {
        if (this.requestedSources.get(video) !== url || !this.observed.has(video)) return;
        const targetSrc = cached || (navigator.onLine !== false ? url : '');
        if (targetSrc) {
          video.src = targetSrc;
          video.load();
          if (distance === 0 && this.visible.has(video) && video.paused) this.#play(video);
        } else {
          this.clearTimeout(video);
          video.dispatchEvent(new Event('error'));
        }
      });
      if (navigator.onLine !== false) {
        void saveViewedVideo(url);
      }
    } else if (preloadChanged && video.paused) {
      video.load();
    }
    if (distance === 0 && this.visible.has(video) && video.paused) this.#play(video);
  }

  /** Prevents new feed autoplay while a different app view is active and pauses current media, saving exact positionMs. */
  suspend(on) {
    const wasSuspended = this.suspended;
    this.suspended = on;
    if (on) {
      this.savedPositions ||= new WeakMap();
      this.observed.forEach(video => {
        if (!video.paused) {
          try {
            this.savedPositions.set(video, Math.round((video.currentTime || 0) * 1000));
            video.pause();
          } catch {}
        }
      });
      this.visible.clear();
    } else if (wasSuspended) {
      this.visible.forEach(video => {
        const savedMs = this.savedPositions?.get(video);
        if (typeof savedMs === 'number' && Number.isFinite(savedMs) && savedMs > 0 && Number.isFinite(video.duration) && video.duration > 0) {
          try { video.currentTime = Math.min(video.duration, savedMs / 1000); } catch {}
        }
      });
      this.refreshObserved();
    } else {
      this.visible.forEach(video => this.#play(video));
    }
  }

  toggle(video) {
    if (video.paused) { this.userPaused.delete(video); this.#play(video); return true; }
    this.userPaused.add(video); video.pause(); return false;
  }

  setMuted(muted) {
    this.muted = muted;
    this.visible.forEach(video => { video.muted = muted; });
    this.listeners.forEach(fn => fn(muted));
  }
  onMute(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  #play(video) {
    if (this.suspended || this.userPaused.has(video) || !video.getAttribute('src')) return;
    video.muted = this.muted;
    const attempt = video.play();
    attempt?.catch?.(error => {
      // Sound was blocked: fall back to muted autoplay and show the "tap for sound" hint.
      if (error?.name === 'NotAllowedError' && !video.muted) { this.setMuted(true); video.play().catch(() => {}); }
    });
  }
}

export const playback = new Playback();
