import { publicMediaUrl } from '../core/media.js';

const PUBLIC_POST_COLUMNS = [
  'id', 'created_at', 'title', 'category', 'description', 'media_url', 'media_type',
  'title_en', 'title_sw', 'description_en', 'description_sw', 'storage_path', 'published',
  'user_id', 'author_id', 'owner_id', 'username', 'handle', 'author_username', 'author_handle',
];
const PUBLIC_POST_OPTIONAL_COLUMNS = PUBLIC_POST_COLUMNS.filter(column => column !== 'id').concat('extra_info');
const PUBLIC_POST_PAGE_SIZE = 500;

const text = value => {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  if (/^(?:null|undefined)$/i.test(cleaned)) return '';
  return cleaned.replace(/\b(?:null|undefined)\b/gi, '').replace(/\s{2,}/g, ' ').trim();
};

const identityText = value => text(value).replace(/^@+/, '').toLowerCase();
const identityValues = values => values.map(value => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return text(String(value));
}).filter(Boolean);

export function publicPostMatchesProfile(post, profile = {}) {
  if (!post || typeof post !== 'object') return false;
  const author = post.author && typeof post.author === 'object' ? post.author : {};
  const owner = post.owner && typeof post.owner === 'object' ? post.owner : {};
  const profileAuthor = profile.author && typeof profile.author === 'object' ? profile.author : {};
  const profileOwner = profile.owner && typeof profile.owner === 'object' ? profile.owner : {};
  const postIds = identityValues([
    post.profile_owner_id, post.owner_id, post.author_id, post.user_id, post.authorId, author.id, owner.id,
  ]).map(value => value.toLowerCase());
  const profileIds = identityValues([
    profile.id, profile.user_id, profile.author_id, profile.owner_id, profileAuthor.id, profileOwner.id,
  ]).map(value => value.toLowerCase());
  if (postIds.some(value => profileIds.includes(value))) return true;

  const postHandles = [
    post.profile_username, post.username, post.handle, post.author_username, post.author_handle,
    post.authorUsername, post.authorHandle, author.username, author.handle, owner.username, owner.handle,
  ].map(identityText).filter(Boolean);
  const profileHandles = [
    profile.username, profile.handle, profile.author_username, profile.author_handle,
    profileAuthor.username, profileAuthor.handle, profileOwner.username, profileOwner.handle,
  ].map(identityText).filter(Boolean);
  return postHandles.some(value => profileHandles.includes(value));
}

export function portfolioMediaUrl(row) {
  const mediaUrl = text(row.media_url);
  let path = text(row.storage_path) || mediaUrl;
  if (!path) return '';
  return publicMediaUrl(path);
}

export async function loadPublicPosts(sb, {
  publishedOnly = false, limit = Infinity, offset = 0, profile = null, includeCount = false,
} = {}) {
  // First, query mw_posts table which contains the user-generated posts.
  try {
    const mwRequired = ['id', 'author_id', 'created_at'];
    let mwOptional = ['author_name', 'caption', 'media_url', 'media_type', 'media_items', 'media_preview_items', 'audio_url', 'slideshow_style', 'scheduled_at', 'storage_path'];
    let profileIdFilter = profile ? text(profile.id) : null;
    let profileUserFilter = profile ? identityText(profile.username) : null;

    const mwData = [];
    let mwTotalCount = null;
    let cursor = Math.max(0, Number.isSafeInteger(offset) ? offset : 0);
    const maxRows = Number.isSafeInteger(limit) ? Math.max(0, limit) : Infinity;

    while (mwData.length < maxRows) {
      const pageSize = Math.min(PUBLIC_POST_PAGE_SIZE, maxRows - mwData.length);
      const columns = [...mwRequired, ...mwOptional].join(',');
      let query = sb.from('mw_posts');
      query = includeCount ? query.select(columns, { count: 'exact' }) : query.select(columns);

      if (profile) {
        const filters = [];
        if (profileIdFilter) filters.push(`author_id.eq."${profileIdFilter}"`);
        if (profileUserFilter) filters.push(`author_name.eq."${profileUserFilter}"`);
        if (filters.length) query = query.or(filters.join(','));
      }

      if (mwOptional.includes('scheduled_at')) {
        query = query.or(`scheduled_at.is.null,scheduled_at.lte."${new Date().toISOString()}"`);
      }

      query = query.order('created_at', { ascending: false });
      const result = await query.range(cursor, cursor + pageSize - 1);

      if (!result || typeof result !== 'object') break;
      if (!result.error && Array.isArray(result.data)) {
        if (Number.isFinite(result.count)) mwTotalCount = result.count;
        const page = result.data;
        mwData.push(...page);
        if (page.length < pageSize) break;
        cursor += page.length;
        continue;
      }

      const missingOptional = mwOptional.find(column => {
        const message = `${result.error?.message || ''} ${result.error?.details || ''} ${result.error?.hint || ''}`;
        return /schema cache|column .* does not exist|could not find the .*column|pgrst204|42703/i.test(message)
          && new RegExp(`\\b${column}\\b`, 'i').test(message);
      });

      if (!missingOptional) break;
      mwOptional = mwOptional.filter(column => column !== missingOptional);
    }

    if (mwData.length > 0) {
      const validRows = mwData.filter(row => row && row.id != null && !/^(?:null|undefined)$/i.test(String(row.id).trim()));
      const authorIds = [...new Set(validRows.map(row => String(row.author_id)).filter(Boolean))];

      let profileMap = new Map();
      if (authorIds.length > 0) {
        try {
          const { data: profs } = await sb.from('mw_profiles').select('id,display_name,username,avatar_url').in('id', authorIds);
          if (Array.isArray(profs)) {
            profs.forEach(p => profileMap.set(String(p.id), p));
          }
        } catch { /* Ignore profile lookup error */ }
      }

      const posts = validRows.map(row => {
        const url = portfolioMediaUrl(row);
        const mediaType = text(row.media_type) || (/\.(mp4|m4v|mov|webm|ogv|3gp)(\?|#|$)/i.test(url) ? 'video' : url ? 'image' : 'text');
        const prof = profileMap.get(String(row.author_id));
        const authorName = prof?.display_name || row.author_name || 'QUNDA';
        const mediaItemsList = Array.isArray(row.media_items)
          ? row.media_items.filter(item => typeof item === 'string').map(item => publicMediaUrl(item)).filter(Boolean)
          : [];
        const previewItemsList = Array.isArray(row.media_preview_items)
          ? row.media_preview_items.filter(item => typeof item === 'string').map(item => publicMediaUrl(item)).filter(Boolean)
          : [];

        return {
          id: String(row.id),
          author_id: String(row.author_id || ''),
          author_name: authorName,
          author: {
            id: String(row.author_id || ''),
            name: authorName,
            username: prof?.username || '',
            avatar: prof?.avatar_url || '',
          },
          caption: text(row.caption),
          media_url: url,
          media_type: mediaType,
          media: url ? {
            url,
            type: mediaType,
            items: mediaItemsList,
            previewItems: previewItemsList,
            audioUrl: portfolioMediaUrl({ media_url: row.audio_url }),
            style: ['fade', 'zoom', 'cinema', 'page', 'slide'].includes(row.slideshow_style) ? row.slideshow_style : 'fade',
          } : null,
          createdAt: row.created_at || '',
          likes: 0,
          comments: 0,
          liked: false,
          saved: false,
        };
      });

      return includeCount ? { posts, count: mwTotalCount ?? posts.length } : posts;
    }
  } catch (mwError) {
    console.warn('[public-posts] mw_posts query failed, falling back to posts table:', mwError);
  }

  // Fallback to legacy posts table if mw_posts is empty or unavailable
  const required = publishedOnly ? ['id', 'published'] : ['id'];
  let fields = PUBLIC_POST_OPTIONAL_COLUMNS.filter(column => !required.includes(column));
  let profileFilters = profile ? [
    ...(['author_id', 'user_id', 'owner_id'].map(column => [column, text(profile.id)])),
    ...(['username', 'handle', 'author_username', 'author_handle'].map(column => [column, identityText(profile.username)])),
  ].filter(([, value]) => value) : [];
  if (profile && !profileFilters.length) return [];
  const data = [];
  let totalCount = null;
  let cursor = Math.max(0, Number.isSafeInteger(offset) ? offset : 0);
  const maxRows = Number.isSafeInteger(limit) ? Math.max(0, limit) : Infinity;
  while (data.length < maxRows) {
    const pageSize = Math.min(PUBLIC_POST_PAGE_SIZE, maxRows - data.length);
    const columns = [...required, ...fields].join(',');
    let query = sb.from('posts');
    query = includeCount ? query.select(columns, { count: 'exact' }) : query.select(columns);
    if (publishedOnly) query = query.eq('published', true);
    if (profile) {
      const filters = profileFilters.map(([column, value]) => `${column}.eq."${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
      query = query.or(filters.join(','));
    }
    query = query.order(fields.includes('created_at') ? 'created_at' : 'id', { ascending: false });
    const result = await query.range(cursor, cursor + pageSize - 1);
    if (!result || typeof result !== 'object') throw new Error('Supabase returned an invalid public posts response.');
    if (!result.error) {
      if (!Array.isArray(result.data)) throw new Error('Supabase returned an invalid public posts response.');
      if (Number.isFinite(result.count)) totalCount = result.count;
      const page = result.data;
      data.push(...page);
      if (page.length < pageSize) break;
      cursor += page.length;
      continue;
    }
    const missingOptional = [...fields, ...profileFilters.map(([column]) => column)].find(column => {
      const message = `${result.error?.message || ''} ${result.error?.details || ''} ${result.error?.hint || ''}`;
      return /schema cache|column .* does not exist|could not find the .*column/i.test(message)
        && new RegExp(`\\b${column}\\b`, 'i').test(message);
    });
    if (!missingOptional) throw result.error;
    fields = fields.filter(column => column !== missingOptional);
    profileFilters = profileFilters.filter(([column]) => column !== missingOptional);
    if (profile && !profileFilters.length) return [];
  }

  const posts = data.filter(row => row && row.id != null && !/^(?:null|undefined)$/i.test(String(row.id).trim())).map(row => {
    const url = portfolioMediaUrl(row);
    const mediaType = text(row.media_type) || (/\.(mp4|m4v|mov|webm|ogv|3gp)(\?|#|$)/i.test(url) ? 'video' : url ? 'image' : '');
    const swahili = typeof document !== 'undefined' && document.documentElement.lang === 'sw';
    const title = (swahili ? text(row.title_sw) || text(row.title_en) : text(row.title_en) || text(row.title_sw)) || text(row.title);
    const description = (swahili ? text(row.description_sw) || text(row.description_en) : text(row.description_en) || text(row.description_sw)) || text(row.description);
    return {
      ...row,
      profile_owner_id: row.author_id || row.user_id || row.owner_id || '',
      profile_username: row.username || row.handle || row.author_username || row.author_handle || '',
      id: `public:${String(row.id)}`,
      public_post_id: String(row.id),
      public_post: true,
      author_id: '',
      author_name: 'MilkyWay',
      author: { id: '', name: 'MilkyWay', username: '', avatar: '' },
      audience: 'everyone',
      title,
      description,
      caption: [title, description].filter(Boolean).join('\n'),
      media_url: url,
      media_type: mediaType,
      media: url ? { url, type: mediaType || 'image' } : null,
      createdAt: row.created_at || '',
    };
  });
  return includeCount ? { posts, count: totalCount } : posts;
}

