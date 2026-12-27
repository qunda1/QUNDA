import { t } from '../core/i18n.js';
import { h, toast } from './dom.js';

export class MediaActionSheet {
  constructor() {
    this.title = h('div', { class: 'sheet-title' }, t('mediaOptions') || 'Media options');
    this.downloadBtn = h('button', { class: 'pill-btn', type: 'button' }, t('save'));
    this.shareBtn = h('button', { class: 'pill-btn', type: 'button' }, t('share') || 'Share');
    this.deleteBtn = h('button', { class: 'pill-btn danger', type: 'button' }, t('deleteMessage'));
    this.cancelBtn = h('button', { class: 'pill-btn', type: 'button' }, t('cancel') || 'Cancel');

    this.body = h('div', { class: 'sheet-body' }, this.title, this.downloadBtn, this.shareBtn, this.deleteBtn, this.cancelBtn);
    this.layer = h('div', { class: 'sheet-layer', role: 'dialog', 'aria-modal': 'true', hidden: true },
      h('div', { class: 'sheet media-action-sheet' }, this.body));
    document.body.append(this.layer);

    this.cancelBtn.onclick = () => this.close();
    this.layer.onclick = event => { if (event.target === this.layer) this.close(); };
  }

  open({ row, onDelete, kind = 'image' } = {}) {
    this.row = row;
    this.deleteBtn.hidden = !onDelete;
    this.downloadBtn.onclick = async () => {
      this.close();
      try {
        const { downloadPostMedia } = await import('../core/post-download.js');
        await downloadPostMedia({ url: row.media_url, postId: row.id, kind });
        toast(t('saved'));
      } catch (error) {
        toast(error?.message || t('retry'));
      }
    };
    this.shareBtn.onclick = async () => {
      this.close();
      try {
        if (navigator.share) {
          await navigator.share({ title: 'QUNDA', url: row.media_url });
        } else {
          await navigator.clipboard.writeText(row.media_url);
          toast(t('copied') || 'Copied link');
        }
      } catch {}
    };
    this.deleteBtn.onclick = () => {
      this.close();
      onDelete?.(row);
    };
    this.layer.hidden = false;
    requestAnimationFrame(() => this.layer.classList.add('open'));
  }

  close() {
    this.layer.classList.remove('open');
    this.layer.hidden = true;
  }
}
