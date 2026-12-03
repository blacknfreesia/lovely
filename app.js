/* =========================================================
   러블리 — app.js
   ---------------------------------------------------------
   · Supabase 설정이 있으면 실제 서비스 모드
   · 설정이 비어 있으면 localStorage 데모(미리보기) 모드
   · 사용자 입력은 언제나 textContent로만 화면에 넣습니다.
     (innerHTML / insertAdjacentHTML 사용하지 않음)
   ========================================================= */

(function () {
  'use strict';

  /* ───────────── 설정과 상태 ───────────── */

  var CFG = window.LOVELY_CONFIG || {};
  var SITE = CFG.site || {};
  var SECRET_CFG = CFG.secret || {};

  var SUPABASE_URL = String(CFG.supabaseUrl || '').trim();
  var SUPABASE_KEY = String(CFG.supabaseAnonKey || '').trim();
  var LIVE = SUPABASE_URL.length > 0 && SUPABASE_KEY.length > 0;

  var SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
  var DEMO_KEY = 'lovely.demo.v1';
  var VISITOR_KEY = 'lovely.visitor';
  var THEME_KEY = 'lovely.theme';
  var PAGE_SIZE = 30;
  var MAX_CONTENT = 2000;
  var MAX_SECRET = 4000;
  var MAX_CAPTION = 120;
  var MAX_PROJECT_TITLE = 80;
  var MAX_PROJECT_CATEGORY = 20;
  var MAX_LINK_TITLE = 80;
  var MAX_LINK_URL = 500;

  /* 추억 앨범 사진: Supabase Storage 버킷(비공개)과 업로드 전 압축 설정 */
  var IMAGE_BUCKET = 'lovely-memories';
  var IMAGE_INPUT_LIMIT = 15 * 1024 * 1024;
  var IMAGE_MAX_EDGE = 1600;
  var IMAGE_QUALITY = 0.82;
  var DEMO_IMAGE_MAX_EDGE = 1200;
  var DEMO_IMAGE_QUALITY = 0.7;

  var state = {
    usingDemo: !LIVE,
    connectError: '',
    sb: null,
    session: null,
    tab: 'talk',
    subtab: 'feed',
    projectFilter: 'all',
    posts: [],
    postEls: {},
    offset: 0,
    hasMore: true,
    loadingPosts: false,
    loadingMemories: false,
    loadingProjects: false,
    loadingLinks: false,
    pendingImage: null,
    secret: { items: [], settings: null, memories: [], projects: [], links: [] },
    eventsBound: false,
  };

  /* ───────────── 작은 도우미들 ───────────── */

  function $(id) {
    return document.getElementById(id);
  }

  function clearNode(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function setStatus(el, text, isError) {
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('is-error', !!isError);
  }

  function showError(el, message) {
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function clearError(el) {
    if (!el) return;
    el.textContent = '';
    el.hidden = true;
  }

  var toastTimer = null;
  function toast(message) {
    var el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-show');
    }, 2800);
  }

  function newId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
      }
    } catch (e) { /* fall through */ }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function visitorId() {
    var id = '';
    try { id = localStorage.getItem(VISITOR_KEY) || ''; } catch (e) { id = ''; }
    if (!id) {
      id = newId();
      try { localStorage.setItem(VISITOR_KEY, id); } catch (e) { /* ignore */ }
    }
    return id;
  }

  function displayNameFromEmail(email) {
    if (!email) return '나';
    return String(email).split('@')[0];
  }

  function displayName() {
    if (!state.session || !state.session.user) return '나';
    var user = state.session.user;
    var meta = user.user_metadata || {};
    if (meta.display_name) return String(meta.display_name);
    return displayNameFromEmail(user.email);
  }

  function toDate(value) {
    if (!value) return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
    var d;
    if (m) {
      d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    } else {
      d = new Date(value);
      if (isNaN(d.getTime())) return null;
    }
    var year = d.getFullYear();
    /* 1900~2100 밖의 날짜는 오타로 보고 버립니다. (예: 연도 칸에 202611) */
    if (!isFinite(year) || year < 1900 || year > 2100) return null;
    return d;
  }

  function formatDate(value) {
    var d = toDate(value);
    if (!d) return '';
    return d.getFullYear() + '. ' + (d.getMonth() + 1) + '. ' + d.getDate() + '.';
  }

  function timeAgo(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    var diff = Date.now() - d.getTime();
    if (diff < 0) diff = 0;
    var min = Math.floor(diff / 60000);
    if (min < 1) return '방금 전';
    if (min < 60) return min + '분 전';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + '시간 전';
    var day = Math.floor(hr / 24);
    if (day < 7) return day + '일 전';
    return formatDate(value);
  }

  function startOfToday() {
    var now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function addDays(date, days) {
    var d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() + days);
    return d;
  }

  function dayDiff(a, b) {
    var ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    var ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((ub - ua) / 86400000);
  }

  function friendlyError(err) {
    var message = err && err.message ? String(err.message) : '알 수 없는 오류가 생겼어요.';
    if (/Invalid login credentials/i.test(message)) return '이메일 또는 비밀번호가 맞지 않아요.';
    if (/Email not confirmed/i.test(message)) {
      return '이메일 확인이 아직 안 됐어요. Supabase의 Confirm email 설정을 끄거나 메일함을 확인해 주세요.';
    }
    if (/Failed to fetch|NetworkError|Load failed|network/i.test(message)) {
      return '인터넷 연결을 확인해 주세요.';
    }
    if (/does not exist|schema cache|Could not find the function|column .* does not exist/i.test(message)) {
      return 'Supabase에 스키마가 아직 없어요. supabase-schema.sql을 먼저 실행해 주세요.';
    }
    if (/permission denied|row-level security|violates row-level/i.test(message)) {
      return '이 계정에는 이 공간을 볼 권한이 없어요.';
    }
    if (/JWT|Invalid API key|apikey/i.test(message)) {
      return 'Supabase 주소나 Anon Key가 올바르지 않아요. config.js를 확인해 주세요.';
    }
    return message;
  }

  /* 데모용 비밀번호 해시 — 미리보기 전용이며 실제 서비스는 서버(pgcrypt)에서 처리합니다. */
  async function hashPassword(password) {
    var text = 'lovely-demo:' + password;
    try {
      if (window.crypto && window.crypto.subtle && window.TextEncoder) {
        var buffer = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        var bytes = Array.prototype.slice.call(new Uint8Array(buffer));
        var hex = bytes.map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        return 'sha256:' + hex;
      }
    } catch (e) { /* 아래 간단 해시로 대체 */ }
    var h = 2166136261;
    for (var i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'fnv:' + (h >>> 0).toString(16);
  }

  /* ───────────── 데모 저장소 ───────────── */

  function defaultSettings() {
    return {
      title: SECRET_CFG.defaultTitle || '우리의 첫날',
      start_date: SECRET_CFG.defaultStartDate || '',
    };
  }

  function demoRead() {
    var data = null;
    try {
      var raw = localStorage.getItem(DEMO_KEY);
      if (raw) data = JSON.parse(raw);
    } catch (e) { data = null; }
    if (!data || typeof data !== 'object') data = {};
    if (!Array.isArray(data.posts)) data.posts = [];
    if (!Array.isArray(data.comments)) data.comments = [];
    if (!data.likes || typeof data.likes !== 'object') data.likes = {};
    if (!data.secret || typeof data.secret !== 'object') data.secret = {};
    if (!Array.isArray(data.secret.items)) data.secret.items = [];
    if (!Array.isArray(data.secret.memories)) data.secret.memories = [];
    if (!Array.isArray(data.secret.projects)) data.secret.projects = [];
    if (!Array.isArray(data.secret.links)) data.secret.links = [];
    if (!data.secret.settings || typeof data.secret.settings !== 'object') {
      data.secret.settings = defaultSettings();
    }
    if (!data.user || typeof data.user !== 'object') data.user = null;
    return data;
  }

  function demoWrite(data) {
    try {
      localStorage.setItem(DEMO_KEY, JSON.stringify(data));
    } catch (e) {
      var full = e && /quota/i.test(String(e.name || '') + ' ' + String(e.message || ''));
      if (full) {
        throw new Error('미리보기 모드의 브라우저 저장 공간이 가득 찼어요. 사진을 줄이거나 위쪽 배너의 "데모 비우기"로 정리한 뒤 다시 시도해 주세요.');
      }
      throw new Error('브라우저 저장 공간을 쓸 수 없어요. 시크릿 모드를 끄거나 저장 공간을 확인해 주세요.');
    }
  }

  function findCommentCount(data, postId) {
    return data.comments.filter(function (c) { return c.post_id === postId; }).length;
  }

  /* ───────────── 데모 API ───────────── */

  var demoApi = {
    listPosts: async function (offset) {
      var data = demoRead();
      var visitor = visitorId();
      var sorted = data.posts.slice().sort(function (a, b) {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
      return sorted.slice(offset, offset + PAGE_SIZE).map(function (p) {
        var likes = data.likes[p.id] || [];
        return {
          id: p.id,
          nickname: p.nickname,
          content: p.content,
          like_count: likes.length,
          comment_count: findCommentCount(data, p.id),
          created_at: p.created_at,
          updated_at: p.updated_at,
          liked_by_me: likes.indexOf(visitor) !== -1,
        };
      });
    },

    createPost: async function (input) {
      var data = demoRead();
      var now = new Date().toISOString();
      var post = {
        id: newId(),
        nickname: input.nickname,
        content: input.content,
        password_hash: await hashPassword(input.password),
        created_at: now,
        updated_at: now,
      };
      data.posts.push(post);
      demoWrite(data);
      return post.id;
    },

    updatePost: async function (id, input) {
      var data = demoRead();
      var post = null;
      for (var i = 0; i < data.posts.length; i += 1) {
        if (data.posts[i].id === id) { post = data.posts[i]; break; }
      }
      if (!post) return false;
      var hash = await hashPassword(input.password);
      if (post.password_hash !== hash) return false;
      post.nickname = input.nickname;
      post.content = input.content;
      post.updated_at = new Date().toISOString();
      demoWrite(data);
      return true;
    },

    deletePost: async function (id, password) {
      var data = demoRead();
      var post = null;
      for (var i = 0; i < data.posts.length; i += 1) {
        if (data.posts[i].id === id) { post = data.posts[i]; break; }
      }
      if (!post) return false;
      var hash = await hashPassword(password);
      if (post.password_hash !== hash) return false;
      data.posts = data.posts.filter(function (p) { return p.id !== id; });
      data.comments = data.comments.filter(function (c) { return c.post_id !== id; });
      delete data.likes[id];
      demoWrite(data);
      return true;
    },

    listComments: async function (postId) {
      var data = demoRead();
      return data.comments
        .filter(function (c) { return c.post_id === postId; })
        .sort(function (a, b) {
          return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        })
        .map(function (c) {
          return { id: c.id, nickname: c.nickname, content: c.content, created_at: c.created_at };
        });
    },

    createComment: async function (input) {
      var data = demoRead();
      var exists = data.posts.some(function (p) { return p.id === input.postId; });
      if (!exists) throw new Error('글을 찾을 수 없어요. 새로고침해 주세요.');
      var now = new Date().toISOString();
      data.comments.push({
        id: newId(),
        post_id: input.postId,
        nickname: input.nickname,
        content: input.content,
        password_hash: await hashPassword(input.password),
        created_at: now,
      });
      demoWrite(data);
      return true;
    },

    deleteComment: async function (id, password) {
      var data = demoRead();
      var comment = null;
      for (var i = 0; i < data.comments.length; i += 1) {
        if (data.comments[i].id === id) { comment = data.comments[i]; break; }
      }
      if (!comment) return false;
      var hash = await hashPassword(password);
      if (comment.password_hash !== hash) return false;
      data.comments = data.comments.filter(function (c) { return c.id !== id; });
      demoWrite(data);
      return true;
    },

    toggleLike: async function (postId, visitor) {
      var data = demoRead();
      var exists = data.posts.some(function (p) { return p.id === postId; });
      if (!exists) throw new Error('글을 찾을 수 없어요. 새로고침해 주세요.');
      var likes = data.likes[postId] || [];
      var index = likes.indexOf(visitor);
      if (index === -1) likes.push(visitor);
      else likes.splice(index, 1);
      data.likes[postId] = likes;
      demoWrite(data);
      return { liked: index === -1, like_count: likes.length };
    },

    listSecret: async function () {
      var data = demoRead();
      return data.secret.items.slice().sort(function (a, b) {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
    },

    createSecret: async function (input) {
      var data = demoRead();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var now = new Date().toISOString();
      data.secret.items.push({
        id: newId(),
        author_id: state.session.user.id,
        author_name: displayName(),
        kind: input.kind,
        content: input.content,
        created_at: now,
        updated_at: now,
      });
      demoWrite(data);
      return true;
    },

    updateSecret: async function (id, content) {
      var data = demoRead();
      var item = null;
      for (var i = 0; i < data.secret.items.length; i += 1) {
        if (data.secret.items[i].id === id) { item = data.secret.items[i]; break; }
      }
      if (!item) return false;
      if (!state.session || item.author_id !== state.session.user.id) return false;
      item.content = content;
      item.updated_at = new Date().toISOString();
      demoWrite(data);
      return true;
    },

    deleteSecret: async function (id) {
      var data = demoRead();
      var item = null;
      for (var i = 0; i < data.secret.items.length; i += 1) {
        if (data.secret.items[i].id === id) { item = data.secret.items[i]; break; }
      }
      if (!item) return false;
      if (!state.session || item.author_id !== state.session.user.id) return false;
      data.secret.items = data.secret.items.filter(function (x) { return x.id !== id; });
      demoWrite(data);
      return true;
    },

    /* ── 추억 앨범 ── */

    listMemories: async function () {
      var data = demoRead();
      return data.secret.memories.slice().sort(function (a, b) {
        var da = String(a.taken_on || '');
        var db = String(b.taken_on || '');
        if (da !== db) return da < db ? 1 : -1;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }).map(function (m) {
        return {
          id: m.id,
          author_id: m.author_id,
          author_name: m.author_name,
          src: m.image_data || '',
          storage_path: '',
          taken_on: m.taken_on || '',
          caption: m.caption || '',
          created_at: m.created_at,
        };
      });
    },

    createMemory: async function (input) {
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      if (!input.dataUrl) throw new Error('사진을 준비하지 못했어요.');
      var data = demoRead();
      data.secret.memories.push({
        id: newId(),
        author_id: state.session.user.id,
        author_name: displayName(),
        image_data: input.dataUrl,
        taken_on: input.takenOn || '',
        caption: input.caption || '',
        created_at: new Date().toISOString(),
      });
      demoWrite(data);
      return true;
    },

    deleteMemory: async function (id) {
      var data = demoRead();
      var before = data.secret.memories.length;
      data.secret.memories = data.secret.memories.filter(function (m) { return m.id !== id; });
      if (data.secret.memories.length === before) return false;
      demoWrite(data);
      return true;
    },

    /* ── 프로젝트 · 연습실 ── */

    listProjects: async function () {
      var data = demoRead();
      return data.secret.projects.map(function (p) {
        return {
          id: p.id,
          title: p.title,
          category: p.category || '',
          period_start: p.period_start || '',
          period_end: p.period_end || '',
          is_done: !!p.is_done,
          created_by: p.created_by || '',
          created_at: p.created_at,
          updated_at: p.updated_at || p.created_at,
        };
      });
    },

    createProject: async function (input) {
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var data = demoRead();
      var now = new Date().toISOString();
      data.secret.projects.push({
        id: newId(),
        title: input.title,
        category: input.category || '',
        period_start: input.periodStart || '',
        period_end: input.periodEnd || '',
        is_done: false,
        created_by: state.session.user.id,
        created_at: now,
        updated_at: now,
      });
      demoWrite(data);
      return true;
    },

    setProjectDone: async function (id, isDone) {
      var data = demoRead();
      for (var i = 0; i < data.secret.projects.length; i += 1) {
        if (data.secret.projects[i].id === id) {
          data.secret.projects[i].is_done = !!isDone;
          data.secret.projects[i].updated_at = new Date().toISOString();
          demoWrite(data);
          return true;
        }
      }
      return false;
    },

    deleteProject: async function (id) {
      var data = demoRead();
      var before = data.secret.projects.length;
      data.secret.projects = data.secret.projects.filter(function (p) { return p.id !== id; });
      if (data.secret.projects.length === before) return false;
      demoWrite(data);
      return true;
    },

    listPracticeLinks: async function () {
      var data = demoRead();
      return data.secret.links.slice().sort(function (a, b) {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }).map(function (l) {
        return { id: l.id, title: l.title, url: l.url, created_at: l.created_at };
      });
    },

    createPracticeLink: async function (input) {
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var data = demoRead();
      data.secret.links.push({
        id: newId(),
        title: input.title,
        url: input.url,
        created_by: state.session.user.id,
        created_at: new Date().toISOString(),
      });
      demoWrite(data);
      return true;
    },

    deletePracticeLink: async function (id) {
      var data = demoRead();
      var before = data.secret.links.length;
      data.secret.links = data.secret.links.filter(function (l) { return l.id !== id; });
      if (data.secret.links.length === before) return false;
      demoWrite(data);
      return true;
    },

    getSettings: async function () {
      var data = demoRead();
      return Object.assign({}, defaultSettings(), data.secret.settings);
    },

    saveSettings: async function (settings) {
      var data = demoRead();
      data.secret.settings = {
        title: settings.title,
        start_date: settings.start_date || '',
      };
      demoWrite(data);
      return true;
    },
  };

  /* ───────────── 실제 Supabase API ───────────── */

  function requireClient() {
    if (!state.sb) throw new Error('Supabase에 연결되어 있지 않아요.');
    return state.sb;
  }

  var liveApi = {
    listPosts: async function (offset) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_list_posts', {
        p_limit: PAGE_SIZE,
        p_offset: offset,
        p_visitor: visitorId(),
      });
      if (res.error) throw res.error;
      return res.data || [];
    },

    createPost: async function (input) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_create_post', {
        p_nickname: input.nickname,
        p_content: input.content,
        p_password: input.password,
      });
      if (res.error) throw res.error;
      return res.data;
    },

    updatePost: async function (id, input) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_update_post', {
        p_id: id,
        p_password: input.password,
        p_nickname: input.nickname,
        p_content: input.content,
      });
      if (res.error) throw res.error;
      return res.data === true;
    },

    deletePost: async function (id, password) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_delete_post', { p_id: id, p_password: password });
      if (res.error) throw res.error;
      return res.data === true;
    },

    listComments: async function (postId) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_list_comments', { p_post_id: postId });
      if (res.error) throw res.error;
      return res.data || [];
    },

    createComment: async function (input) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_create_comment', {
        p_post_id: input.postId,
        p_nickname: input.nickname,
        p_content: input.content,
        p_password: input.password,
      });
      if (res.error) throw res.error;
      return res.data;
    },

    deleteComment: async function (id, password) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_delete_comment', { p_id: id, p_password: password });
      if (res.error) throw res.error;
      return res.data === true;
    },

    toggleLike: async function (postId, visitor) {
      var sb = requireClient();
      var res = await sb.rpc('lovely_toggle_like', { p_post_id: postId, p_visitor: visitor });
      if (res.error) throw res.error;
      var row = Array.isArray(res.data) ? res.data[0] : res.data;
      return {
        liked: row ? row.liked === true : false,
        like_count: row ? Number(row.like_count) || 0 : 0,
      };
    },

    listSecret: async function () {
      var sb = requireClient();
      var res = await sb
        .from('lovely_secret_posts')
        .select('id, author_id, author_name, kind, content, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(100);
      if (res.error) throw res.error;
      return res.data || [];
    },

    createSecret: async function (input) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var res = await sb
        .from('lovely_secret_posts')
        .insert({
          author_id: state.session.user.id,
          author_name: displayName(),
          kind: input.kind,
          content: input.content,
        })
        .select('id')
        .single();
      if (res.error) throw res.error;
      return res.data;
    },

    updateSecret: async function (id, content) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var res = await sb
        .from('lovely_secret_posts')
        .update({ content: content, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('author_id', state.session.user.id)
        .select('id');
      if (res.error) throw res.error;
      return Array.isArray(res.data) && res.data.length > 0;
    },

    deleteSecret: async function (id) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var res = await sb
        .from('lovely_secret_posts')
        .delete()
        .eq('id', id)
        .eq('author_id', state.session.user.id)
        .select('id');
      if (res.error) throw res.error;
      return Array.isArray(res.data) && res.data.length > 0;
    },

    getSettings: async function () {
      var sb = requireClient();
      var res = await sb
        .from('lovely_settings')
        .select('id, title, start_date')
        .eq('id', 1)
        .maybeSingle();
      if (res.error) throw res.error;
      if (!res.data) return defaultSettings();
      return {
        title: res.data.title || defaultSettings().title,
        start_date: res.data.start_date || '',
      };
    },

    saveSettings: async function (settings) {
      var sb = requireClient();
      var res = await sb
        .from('lovely_settings')
        .upsert(
          {
            id: 1,
            title: settings.title,
            start_date: settings.start_date || null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        )
        .select('id')
        .single();
      if (res.error) throw res.error;
      return true;
    },

    /* ── 추억 앨범 ── */

    listMemories: async function () {
      var sb = requireClient();
      var res = await sb
        .from('lovely_memories')
        .select('id, author_id, author_name, storage_path, taken_on, caption, created_at')
        .order('taken_on', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .limit(200);
      if (res.error) throw res.error;

      var rows = res.data || [];
      var paths = [];
      for (var i = 0; i < rows.length; i += 1) {
        if (rows[i].storage_path) paths.push(rows[i].storage_path);
      }

      var urls = {};
      if (paths.length) {
        var signed = await sb.storage.from(IMAGE_BUCKET).createSignedUrls(paths, 3600);
        if (signed.error) throw signed.error;
        var list = signed.data || [];
        for (var j = 0; j < list.length; j += 1) {
          if (list[j] && list[j].path && list[j].signedUrl) urls[list[j].path] = list[j].signedUrl;
        }
      }

      return rows.map(function (row) {
        return {
          id: row.id,
          author_id: row.author_id,
          author_name: row.author_name,
          storage_path: row.storage_path || '',
          src: row.storage_path ? (urls[row.storage_path] || '') : '',
          taken_on: row.taken_on || '',
          caption: row.caption || '',
          created_at: row.created_at,
        };
      });
    },

    createMemory: async function (input) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      if (!input.blob) throw new Error('사진을 준비하지 못했어요.');
      var user = state.session.user;
      var path = user.id + '/' + newId() + '.' + extensionFor(input.blob.type);

      var upload = await sb.storage.from(IMAGE_BUCKET).upload(path, input.blob, {
        contentType: input.blob.type || 'image/jpeg',
        upsert: false,
      });
      if (upload.error) throw upload.error;

      var ins = await sb
        .from('lovely_memories')
        .insert({
          author_id: user.id,
          author_name: displayName(),
          storage_path: path,
          taken_on: input.takenOn || null,
          caption: input.caption || '',
        })
        .select('id')
        .single();

      if (ins.error) {
        try { await sb.storage.from(IMAGE_BUCKET).remove([path]); } catch (e) { /* 무시 */ }
        throw ins.error;
      }
      return ins.data;
    },

    deleteMemory: async function (id, storagePath) {
      var sb = requireClient();
      var res = await sb
        .from('lovely_memories')
        .delete()
        .eq('id', id)
        .select('id');
      if (res.error) throw res.error;
      var ok = Array.isArray(res.data) && res.data.length > 0;
      if (ok && storagePath) {
        try { await sb.storage.from(IMAGE_BUCKET).remove([storagePath]); } catch (e) { /* 무시 */ }
      }
      return ok;
    },

    /* ── 프로젝트 · 연습실 ── */

    listProjects: async function () {
      var sb = requireClient();
      var res = await sb
        .from('lovely_projects')
        .select('id, title, category, period_start, period_end, is_done, created_by, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(200);
      if (res.error) throw res.error;
      return res.data || [];
    },

    createProject: async function (input) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var res = await sb
        .from('lovely_projects')
        .insert({
          title: input.title,
          category: input.category || '',
          period_start: input.periodStart || null,
          period_end: input.periodEnd || null,
          created_by: state.session.user.id,
        })
        .select('id')
        .single();
      if (res.error) throw res.error;
      return res.data;
    },

    setProjectDone: async function (id, isDone) {
      var sb = requireClient();
      var res = await sb
        .from('lovely_projects')
        .update({ is_done: !!isDone, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('id');
      if (res.error) throw res.error;
      return Array.isArray(res.data) && res.data.length > 0;
    },

    deleteProject: async function (id) {
      var sb = requireClient();
      var res = await sb
        .from('lovely_projects')
        .delete()
        .eq('id', id)
        .select('id');
      if (res.error) throw res.error;
      return Array.isArray(res.data) && res.data.length > 0;
    },

    listPracticeLinks: async function () {
      var sb = requireClient();
      var res = await sb
        .from('lovely_practice_links')
        .select('id, title, url, created_at')
        .order('created_at', { ascending: false })
        .limit(200);
      if (res.error) throw res.error;
      return res.data || [];
    },

    createPracticeLink: async function (input) {
      var sb = requireClient();
      if (!state.session || !state.session.user) throw new Error('로그인이 필요해요.');
      var res = await sb
        .from('lovely_practice_links')
        .insert({
          title: input.title,
          url: input.url,
          created_by: state.session.user.id,
        })
        .select('id')
        .single();
      if (res.error) throw res.error;
      return res.data;
    },

    deletePracticeLink: async function (id) {
      var sb = requireClient();
      var res = await sb
        .from('lovely_practice_links')
        .delete()
        .eq('id', id)
        .select('id');
      if (res.error) throw res.error;
      return Array.isArray(res.data) && res.data.length > 0;
    },
  };

  function api() {
    return state.usingDemo ? demoApi : liveApi;
  }

  /* ───────────── 테마 ───────────── */

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = $('theme-toggle');
    if (!btn) return;
    var dark = theme === 'dark';
    btn.textContent = dark ? '☀' : '☾';
    btn.setAttribute('aria-label', dark ? '라이트 모드 켜기' : '다크 모드 켜기');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#171114' : '#fdf7f4');
  }

  function toggleTheme() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ignore */ }
  }

  /* ───────────── 탭 ───────────── */

  function switchTab(name) {
    var tab = name === 'secret' ? 'secret' : 'talk';
    state.tab = tab;
    var talkBtn = $('tab-talk');
    var secretBtn = $('tab-secret');
    var talkPanel = $('panel-talk');
    var secretPanel = $('panel-secret');

    var active = tab === 'talk' ? talkBtn : secretBtn;
    var inactive = tab === 'talk' ? secretBtn : talkBtn;
    active.classList.add('is-active');
    active.setAttribute('aria-selected', 'true');
    inactive.classList.remove('is-active');
    inactive.setAttribute('aria-selected', 'false');

    talkPanel.hidden = tab !== 'talk';
    secretPanel.hidden = tab !== 'secret';

    try {
      history.replaceState(null, '', tab === 'secret' ? '#secret' : '#talk');
    } catch (e) { /* file:// 등에서는 무시 */ }
  }

  /* ───────────── 모달 ───────────── */

  var modalEl = null;
  var modalResolve = null;
  var modalInputs = {};
  var modalResult = null;

  function buildField(field) {
    var label = document.createElement('label');
    label.className = 'field';

    var caption = document.createElement('span');
    caption.className = 'field-label';
    caption.textContent = field.label || '';
    label.appendChild(caption);

    var input;
    if (field.type === 'textarea') {
      input = document.createElement('textarea');
      input.rows = field.rows || 3;
    } else {
      input = document.createElement('input');
      input.type = field.type || 'text';
      if (input.type === 'date') {
        input.min = '1900-01-01';
        input.max = '2100-12-31';
      }
    }
    input.name = field.name;
    input.id = 'modal-field-' + field.name;
    input.className = 'inp';
    if (field.value !== undefined && field.value !== null) input.value = field.value;
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.maxlength) input.maxLength = field.maxlength;
    if (field.pattern) input.pattern = field.pattern;
    if (field.inputmode) input.inputMode = field.inputmode;
    if (field.required) input.required = true;

    label.appendChild(input);
    modalInputs[field.name] = input;
    return label;
  }

  function openModal(options) {
    return new Promise(function (resolve) {
      modalResolve = resolve;
      modalResult = null;
      modalInputs = {};

      $('modal-title').textContent = options.title || '';
      var desc = $('modal-desc');
      desc.textContent = options.desc || '';
      desc.hidden = !options.desc;

      var fields = $('modal-fields');
      clearNode(fields);
      var list = options.fields || [];
      for (var i = 0; i < list.length; i += 1) {
        fields.appendChild(buildField(list[i]));
      }

      clearError($('modal-error'));

      var ok = $('modal-ok');
      ok.textContent = options.okLabel || '확인';
      ok.className = 'btn ' + (options.danger ? 'btn-danger' : 'btn-primary');
      $('modal-cancel').textContent = options.cancelLabel || '취소';

      modalEl.showModal();

      var first = fields.querySelector('input, textarea');
      if (first) {
        setTimeout(function () {
          first.focus();
          if (first.select) first.select();
        }, 40);
      }
    });
  }

  function bindModal() {
    modalEl = $('modal');

    modalEl.addEventListener('close', function () {
      var result = modalResult;
      modalResult = null;
      var resolve = modalResolve;
      modalResolve = null;
      if (resolve) resolve(result);
    });

    $('modal-cancel').addEventListener('click', function () {
      modalResult = null;
      modalEl.close();
    });

    $('modal-ok').addEventListener('click', function () {
      var values = {};
      var keys = Object.keys(modalInputs);
      for (var i = 0; i < keys.length; i += 1) {
        var input = modalInputs[keys[i]];
        if (input && typeof input.checkValidity === 'function' && !input.checkValidity()) {
          input.reportValidity();
          return;
        }
        values[keys[i]] = input ? input.value.trim() : '';
      }
      modalResult = values;
      modalEl.close();
    });

    modalEl.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && event.target && event.target.tagName === 'INPUT') {
        event.preventDefault();
        $('modal-ok').click();
      }
    });

    modalEl.addEventListener('click', function (event) {
      if (event.target === modalEl) {
        modalResult = null;
        modalEl.close();
      }
    });
  }

  /* ───────────── 글 목록 ───────────── */

  function avatarTone(name) {
    var sum = 0;
    var text = String(name || '');
    for (var i = 0; i < text.length; i += 1) sum += text.charCodeAt(i);
    return sum % 5;
  }

  function firstCharacter(name) {
    var chars = Array.from(String(name || '?').trim());
    return chars.length ? chars[0] : '?';
  }

  function createPostEl(post) {
    var fragment = $('tpl-post').content.cloneNode(true);
    var card = fragment.querySelector('.post');
    card.setAttribute('data-id', post.id);

    var avatar = card.querySelector('[data-role="avatar"]');
    avatar.textContent = firstCharacter(post.nickname);
    var tone = avatarTone(post.nickname);
    if (tone > 0) avatar.setAttribute('data-tone', String(tone));

    card.querySelector('[data-role="nickname"]').textContent = post.nickname;
    card.querySelector('[data-role="time"]').textContent = timeAgo(post.created_at);
    card.querySelector('[data-role="content"]').textContent = post.content;

    var created = new Date(post.created_at).getTime();
    var updated = new Date(post.updated_at || post.created_at).getTime();
    if (!isNaN(created) && !isNaN(updated) && updated - created > 1500) {
      card.querySelector('[data-role="edited"]').hidden = false;
    }

    var likes = Number(post.like_count) || 0;
    var heart = card.querySelector('[data-action="like"]');
    card.querySelector('.heart-count').textContent = String(likes);
    if (post.liked_by_me) {
      heart.classList.add('is-liked');
      heart.setAttribute('aria-pressed', 'true');
    }

    card.querySelector('[data-role="comments"]').textContent = String(Number(post.comment_count) || 0);

    var postId = post.id;

    card.querySelector('[data-action="edit"]').addEventListener('click', function () {
      editPost(post);
    });

    card.querySelector('[data-action="delete"]').addEventListener('click', function () {
      deletePost(post);
    });

    heart.addEventListener('click', function () {
      toggleLike(post, heart);
    });

    card.querySelector('[data-action="comments"]').addEventListener('click', function () {
      toggleComments(postId, card);
    });

    var commentForm = card.querySelector('[data-role="comment-form"]');
    commentForm.addEventListener('submit', function (event) {
      event.preventDefault();
      submitComment(postId, card, commentForm);
    });

    card.querySelector('[data-role="comment-list"]').addEventListener('click', function (event) {
      var button = event.target.closest('[data-action="delete-comment"]');
      if (!button) return;
      var comment = button.closest('.comment');
      if (!comment) return;
      deleteComment(comment.getAttribute('data-id'), postId, card);
    });

    return card;
  }

  function renderPosts() {
    var list = $('post-list');
    clearNode(list);
    state.postEls = {};

    for (var i = 0; i < state.posts.length; i += 1) {
      var post = state.posts[i];
      var el = createPostEl(post);
      state.postEls[post.id] = el;
      list.appendChild(el);
    }

    $('talk-empty').hidden = state.posts.length > 0;
    $('load-more').hidden = !state.hasMore;
  }

  async function loadPosts(reset) {
    if (state.loadingPosts) return;
    state.loadingPosts = true;
    var refreshBtn = $('refresh-talk');
    refreshBtn.disabled = true;

    if (reset) {
      state.offset = 0;
      state.hasMore = true;
    }
    if (state.posts.length === 0) setStatus($('talk-status'), '이야기를 불러오는 중…');
    else setStatus($('talk-status'), '');

    try {
      var rows = await api().listPosts(state.offset);
      if (reset) state.posts = rows;
      else state.posts = state.posts.concat(rows);
      state.offset += rows.length;
      state.hasMore = rows.length === PAGE_SIZE;
      renderPosts();
      setStatus($('talk-status'), '');
    } catch (err) {
      setStatus($('talk-status'), friendlyError(err), true);
    } finally {
      state.loadingPosts = false;
      refreshBtn.disabled = false;
    }
  }

  async function toggleLike(post, button) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      var result = await api().toggleLike(post.id, visitorId());
      post.liked_by_me = result.liked;
      post.like_count = result.like_count;
      button.classList.toggle('is-liked', result.liked);
      button.setAttribute('aria-pressed', result.liked ? 'true' : 'false');
      button.querySelector('.heart-count').textContent = String(result.like_count);
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      button.disabled = false;
    }
  }

  async function editPost(post) {
    var values = await openModal({
      title: '글 수정',
      desc: '작성할 때 정한 숫자 4자리 비밀번호를 함께 입력해 주세요.',
      okLabel: '수정하기',
      fields: [
        { name: 'nickname', label: '닉네임', value: post.nickname, maxlength: 20, required: true },
        { name: 'content', label: '내용', type: 'textarea', value: post.content, maxlength: MAX_CONTENT, rows: 4, required: true },
        { name: 'password', label: '비밀번호 (숫자 4자리)', type: 'password', inputmode: 'numeric', maxlength: 4, pattern: '[0-9]{4}', required: true, placeholder: '****' },
      ],
    });
    if (!values) return;
    if (!/^[0-9]{4}$/.test(values.password)) {
      toast('비밀번호는 숫자 4자리예요.');
      return;
    }
    if (!values.nickname || !values.content) {
      toast('닉네임과 내용을 입력해 주세요.');
      return;
    }
    try {
      var ok = await api().updatePost(post.id, values);
      if (!ok) {
        toast('비밀번호가 맞지 않아요.');
        return;
      }
      toast('글을 수정했어요.');
      await loadPosts(true);
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  async function deletePost(post) {
    var values = await openModal({
      title: '글을 지울까요?',
      desc: '지운 글과 댓글은 되돌릴 수 없어요. 작성할 때 정한 비밀번호를 입력해 주세요.',
      okLabel: '지우기',
      danger: true,
      fields: [
        { name: 'password', label: '비밀번호 (숫자 4자리)', type: 'password', inputmode: 'numeric', maxlength: 4, pattern: '[0-9]{4}', required: true, placeholder: '****' },
      ],
    });
    if (!values) return;
    try {
      var ok = await api().deletePost(post.id, values.password);
      if (!ok) {
        toast('비밀번호가 맞지 않아요.');
        return;
      }
      toast('글을 지웠어요.');
      delete state.postEls[post.id];
      await loadPosts(true);
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  /* ───────────── 댓글 ───────────── */

  function createCommentEl(comment) {
    var fragment = $('tpl-comment').content.cloneNode(true);
    var el = fragment.querySelector('.comment');
    el.setAttribute('data-id', comment.id);
    el.querySelector('[data-role="nick"]').textContent = comment.nickname;
    el.querySelector('[data-role="time"]').textContent = timeAgo(comment.created_at);
    el.querySelector('[data-role="body"]').textContent = comment.content;
    return el;
  }

  async function loadComments(postId, card) {
    var listEl = card.querySelector('[data-role="comment-list"]');
    var emptyEl = card.querySelector('[data-role="comment-empty"]');
    try {
      var comments = await api().listComments(postId);
      clearNode(listEl);
      for (var i = 0; i < comments.length; i += 1) {
        listEl.appendChild(createCommentEl(comments[i]));
      }
      emptyEl.hidden = comments.length > 0;
      card.querySelector('[data-role="comments"]').textContent = String(comments.length);
      return comments.length;
    } catch (err) {
      toast(friendlyError(err));
      return null;
    }
  }

  function toggleComments(postId, card) {
    var box = card.querySelector('[data-role="comments-box"]');
    var button = card.querySelector('[data-action="comments"]');
    if (box.hidden) {
      box.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      loadComments(postId, card);
    } else {
      box.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
  }

  async function submitComment(postId, card, form) {
    var nicknameEl = form.querySelector('[data-role="c-nick"]');
    var passwordEl = form.querySelector('[data-role="c-pw"]');
    var textEl = form.querySelector('[data-role="c-text"]');

    var nickname = nicknameEl.value.trim();
    var password = passwordEl.value.trim();
    var content = textEl.value.trim();

    if (!nickname || nickname.length > 20) {
      toast('닉네임을 1~20자로 입력해 주세요.');
      nicknameEl.focus();
      return;
    }
    if (!/^[0-9]{4}$/.test(password)) {
      toast('비밀번호는 숫자 4자리로 정해 주세요.');
      passwordEl.focus();
      return;
    }
    if (!content) {
      toast('댓글 내용을 입력해 주세요.');
      textEl.focus();
      return;
    }

    var button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api().createComment({
        postId: postId,
        nickname: nickname,
        content: content,
        password: password,
      });
      textEl.value = '';
      toast('댓글을 남겼어요.');
      await loadComments(postId, card);
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      button.disabled = false;
    }
  }

  async function deleteComment(commentId, postId, card) {
    var values = await openModal({
      title: '댓글을 지울까요?',
      desc: '댓글을 쓸 때 정한 숫자 4자리 비밀번호를 입력해 주세요.',
      okLabel: '지우기',
      danger: true,
      fields: [
        { name: 'password', label: '비밀번호 (숫자 4자리)', type: 'password', inputmode: 'numeric', maxlength: 4, pattern: '[0-9]{4}', required: true, placeholder: '****' },
      ],
    });
    if (!values) return;
    try {
      var ok = await api().deleteComment(commentId, values.password);
      if (!ok) {
        toast('비밀번호가 맞지 않아요.');
        return;
      }
      toast('댓글을 지웠어요.');
      await loadComments(postId, card);
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  /* ───────────── 비밀 공간 ───────────── */

  function makeSession(email, id) {
    return {
      user: {
        id: id,
        email: email,
        user_metadata: { display_name: displayNameFromEmail(email) },
      },
    };
  }

  async function demoLogin(email) {
    var data = demoRead();
    if (!data.user || data.user.email !== email) {
      data.user = { id: newId(), email: email };
      demoWrite(data);
    }
    state.session = makeSession(data.user.email, data.user.id);
    return state.session;
  }

  async function checkAllowed() {
    var sb = requireClient();
    var res = await sb.rpc('lovely_am_i_allowed');
    if (res.error) throw res.error;
    return res.data === true;
  }

  function showLock() {
    $('secret-lock').hidden = false;
    $('secret-content').hidden = true;
  }

  function showSecret() {
    $('secret-lock').hidden = true;
    $('secret-content').hidden = false;
    $('secret-who').textContent = displayName() + '님으로 로그인했어요';
    switchSubtab(state.subtab);
    loadSecret();
  }

  async function loadSecret() {
    if (!state.session) return;
    setStatus($('secret-status'), '불러오는 중…');
    try {
      var results = await Promise.all([api().listSecret(), api().getSettings()]);
      state.secret.items = results[0] || [];
      state.secret.settings = results[1] || defaultSettings();
      renderSecret();
      renderDday();
      setStatus($('secret-status'), '');
      if (state.subtab === 'album') loadMemories();
      if (state.subtab === 'projects') {
        loadProjects();
        loadLinks();
      }
    } catch (err) {
      setStatus($('secret-status'), friendlyError(err), true);
    }
  }

  function isMine(item) {
    return !!(state.session && state.session.user && item && item.author_id === state.session.user.id);
  }

  function createSecretEl(item) {
    var fragment = $('tpl-secret').content.cloneNode(true);
    var el = fragment.querySelector('.secret-item');
    var kind = item.kind === 'note' ? 'note' : 'letter';
    el.setAttribute('data-kind', kind);
    el.setAttribute('data-id', item.id);

    el.querySelector('[data-role="kind"]').textContent = kind === 'note' ? '📝' : '💌';
    el.querySelector('[data-role="author"]').textContent = item.author_name || '우리';
    el.querySelector('[data-role="time"]').textContent = timeAgo(item.created_at);
    el.querySelector('[data-role="body"]').textContent = item.content;

    if (!isMine(item)) {
      var owner = el.querySelector('.secret-owner');
      if (owner && owner.parentNode) owner.parentNode.removeChild(owner);
      return el;
    }

    el.querySelector('[data-action="edit"]').addEventListener('click', function () {
      editSecret(item);
    });
    el.querySelector('[data-action="delete"]').addEventListener('click', function () {
      deleteSecret(item);
    });
    return el;
  }

  function renderSecret() {
    var list = $('secret-list');
    clearNode(list);
    var items = state.secret.items || [];
    for (var i = 0; i < items.length; i += 1) {
      list.appendChild(createSecretEl(items[i]));
    }
    $('secret-empty').hidden = items.length > 0;
  }

  function renderDday() {
    var settings = state.secret.settings || defaultSettings();
    var titleEl = $('dday-title');
    var daysEl = $('dday-days');
    var unitEl = document.querySelector('.dday-unit');
    var subEl = $('dday-sub');
    var nextEl = $('dday-next');

    titleEl.textContent = settings.title || defaultSettings().title;

    var start = toDate(settings.start_date);
    if (!start) {
      daysEl.textContent = '—';
      if (unitEl) unitEl.hidden = false;
      subEl.textContent = '설정에서 시작일을 정하면 함께한 날을 세어 드려요.';
      nextEl.textContent = '—';
      nextEl.removeAttribute('title');
      return;
    }

    var diff = dayDiff(start, startOfToday()) + 1;
    if (diff >= 1) {
      daysEl.textContent = diff.toLocaleString('ko-KR');
      if (unitEl) {
        unitEl.hidden = false;
        unitEl.textContent = '일째';
      }
      subEl.textContent = formatDate(settings.start_date) + '부터 함께하고 있어요';
    } else {
      daysEl.textContent = 'D-' + (1 - diff);
      if (unitEl) unitEl.hidden = true;
      subEl.textContent = formatDate(settings.start_date) + '에 시작해요';
    }

    var milestones = [100, 200, 300, 365, 500, 700, 1000, 1095, 1460, 1825, 2000, 2555, 3650, 5000, 7300];
    var next = null;
    for (var i = 0; i < milestones.length; i += 1) {
      if (milestones[i] > diff) { next = milestones[i]; break; }
    }

    if (next) {
      var nextDate = addDays(start, next - 1);
      nextEl.textContent = next.toLocaleString('ko-KR') + '일 · D-' + (next - diff);
      nextEl.setAttribute('title', formatDate(nextDate) + ' (' + ['일', '월', '화', '수', '목', '금', '토'][nextDate.getDay()] + ')');
    } else {
      nextEl.textContent = '매일이 기념일 ♥';
      nextEl.removeAttribute('title');
    }
  }

  async function submitSecret(form) {
    if (!state.session) return;
    var textEl = $('secret-text');
    var errorEl = $('secret-error');
    var content = textEl.value.trim();
    var checked = document.querySelector('input[name="kind"]:checked');
    var kind = checked && checked.value === 'note' ? 'note' : 'letter';

    if (!content) {
      showError(errorEl, '내용을 입력해 주세요.');
      textEl.focus();
      return;
    }
    if (content.length > MAX_SECRET) {
      showError(errorEl, '내용은 4000자까지 쓸 수 있어요.');
      return;
    }
    clearError(errorEl);

    var button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api().createSecret({ kind: kind, content: content });
      textEl.value = '';
      updateSecretCounter();
      toast(kind === 'note' ? '쪽지를 남겼어요.' : '기록을 남겼어요.');
      await loadSecret();
    } catch (err) {
      showError(errorEl, friendlyError(err));
    } finally {
      button.disabled = false;
    }
  }

  async function editSecret(item) {
    var values = await openModal({
      title: '기록 수정',
      fields: [
        { name: 'content', label: '내용', type: 'textarea', value: item.content, maxlength: MAX_SECRET, rows: 5, required: true },
      ],
      okLabel: '저장',
    });
    if (!values) return;
    if (!values.content) {
      toast('내용을 입력해 주세요.');
      return;
    }
    try {
      var ok = await api().updateSecret(item.id, values.content);
      if (!ok) {
        toast('수정하지 못했어요. 내가 쓴 기록인지 확인해 주세요.');
        return;
      }
      toast('기록을 고쳤어요.');
      await loadSecret();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  async function deleteSecret(item) {
    var values = await openModal({
      title: '기록을 지울까요?',
      desc: '지운 기록은 되돌릴 수 없어요.',
      okLabel: '지우기',
      danger: true,
    });
    if (!values) return;
    try {
      var ok = await api().deleteSecret(item.id);
      if (!ok) {
        toast('지우지 못했어요. 내가 쓴 기록인지 확인해 주세요.');
        return;
      }
      toast('기록을 지웠어요.');
      await loadSecret();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  async function editDday() {
    var settings = state.secret.settings || defaultSettings();
    var values = await openModal({
      title: '기념일 설정',
      desc: '시작일을 기준으로 함께한 날과 다음 기념일을 세어 드려요.',
      okLabel: '저장',
      fields: [
        { name: 'title', label: '이름', value: settings.title, maxlength: 30, required: true, placeholder: '우리의 첫날' },
        { name: 'start_date', label: '시작일', type: 'date', value: settings.start_date || '' },
      ],
    });
    if (!values) return;
    try {
      await api().saveSettings({
        title: values.title || defaultSettings().title,
        start_date: values.start_date || '',
      });
      state.secret.settings = {
        title: values.title || defaultSettings().title,
        start_date: values.start_date || '',
      };
      renderDday();
      toast('기념일을 저장했어요.');
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  async function restoreLiveSession() {
    if (state.usingDemo || !state.sb) return;
    try {
      var res = await state.sb.auth.getSession();
      var session = res && res.data ? res.data.session : null;
      if (!session) return;
      state.session = session;
      try {
        var allowed = await checkAllowed();
        if (allowed === false) {
          await state.sb.auth.signOut();
          state.session = null;
        }
      } catch (e) {
        /* 확인에 실패해도 세션은 유지하고, 비밀 탭에서 권한 오류를 보여 줍니다. */
      }
    } catch (e) {
      state.session = null;
    }
  }

  /* ───────────── 비밀 공간 · 서브 탭 ───────────── */

  var SUBTABS = ['feed', 'album', 'projects'];

  function switchSubtab(name) {
    var tab = SUBTABS.indexOf(name) === -1 ? 'feed' : name;
    state.subtab = tab;

    for (var i = 0; i < SUBTABS.length; i += 1) {
      var key = SUBTABS[i];
      var btn = $('subtab-' + key);
      var panel = $('subpanel-' + key);
      var active = key === tab;
      if (btn) {
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      if (panel) panel.hidden = !active;
    }

    if (!state.session) return;
    if (tab === 'album') loadMemories();
    if (tab === 'projects') {
      loadProjects();
      loadLinks();
    }
  }

  /* ───────────── 사진 준비 도우미 ───────────── */

  function todayValue() {
    var now = new Date();
    var month = ('0' + (now.getMonth() + 1)).slice(-2);
    var day = ('0' + now.getDate()).slice(-2);
    return now.getFullYear() + '-' + month + '-' + day;
  }

  function formatShortDate(value) {
    var d = toDate(value);
    if (!d) return '';
    var month = ('0' + (d.getMonth() + 1)).slice(-2);
    var day = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '.' + month + '.' + day + '.';
  }

  function formatPeriod(start, end) {
    var s = formatShortDate(start);
    var e = formatShortDate(end);
    if (s && e) return s + ' ~ ' + e;
    if (s) return s + ' ~';
    if (e) return '~ ' + e;
    return '기간 미정';
  }

  function extensionFor(type) {
    var mime = String(type || '').toLowerCase();
    if (mime === 'image/png') return 'png';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/gif') return 'gif';
    return 'jpg';
  }

  function safeImageSrc(src) {
    var text = String(src || '').trim();
    if (/^data:image\//i.test(text)) return text;
    if (/^https:\/\//i.test(text) || /^http:\/\//i.test(text)) return text;
    return '';
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('사진을 읽지 못했어요.')); };
      reader.readAsDataURL(blob);
    });
  }

  function readImageFile(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('이 사진은 브라우저에서 열 수 없어요. JPG나 PNG로 바꿔서 올려 주세요.'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error('사진을 변환하지 못했어요.'));
      }, type, quality);
    });
  }

  async function compressImage(file, maxEdge, quality) {
    var loaded = await readImageFile(file);
    var img = loaded.img;
    var width = img.naturalWidth || img.width;
    var height = img.naturalHeight || img.height;
    if (!width || !height) {
      URL.revokeObjectURL(loaded.url);
      throw new Error('사진 크기를 알 수 없어요.');
    }

    var scale = Math.min(1, maxEdge / Math.max(width, height));
    var outWidth = Math.max(1, Math.round(width * scale));
    var outHeight = Math.max(1, Math.round(height * scale));

    var canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      URL.revokeObjectURL(loaded.url);
      throw new Error('이 브라우저에서는 사진을 줄일 수 없어요.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outWidth, outHeight);
    ctx.drawImage(img, 0, 0, outWidth, outHeight);
    URL.revokeObjectURL(loaded.url);

    var blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    return { blob: blob, width: outWidth, height: outHeight };
  }

  /* ───────────── 추억 앨범 ───────────── */

  function updateMemoryCounter() {
    var el = $('memory-caption');
    if (!el) return;
    $('memory-counter').textContent = el.value.length + ' / ' + MAX_CAPTION;
  }

  function clearMemoryPreview() {
    state.pendingImage = null;
    var preview = $('memory-preview');
    if (preview) preview.hidden = true;
    var img = $('memory-preview-img');
    if (img) img.removeAttribute('src');
  }

  function resetMemoryForm() {
    clearMemoryPreview();
    var fileInput = $('memory-file');
    if (fileInput) fileInput.value = '';
    var caption = $('memory-caption');
    if (caption) caption.value = '';
    var date = $('memory-date');
    if (date) date.value = todayValue();
    updateMemoryCounter();
    clearError($('memory-error'));
  }

  async function handleMemoryFile() {
    var fileInput = $('memory-file');
    var errorEl = $('memory-error');
    clearError(errorEl);
    clearMemoryPreview();

    var file = fileInput.files && fileInput.files[0];
    if (!file) return;

    if (!/^image\//i.test(file.type || '')) {
      showError(errorEl, '이미지 파일만 올릴 수 있어요. (JPG · PNG 등)');
      fileInput.value = '';
      return;
    }
    if (file.size > IMAGE_INPUT_LIMIT) {
      showError(errorEl, '사진은 15MB까지 올릴 수 있어요. 더 작은 사진을 골라 주세요.');
      fileInput.value = '';
      return;
    }

    setStatus($('memory-status'), '사진을 준비하는 중…');
    try {
      var maxEdge = state.usingDemo ? DEMO_IMAGE_MAX_EDGE : IMAGE_MAX_EDGE;
      var quality = state.usingDemo ? DEMO_IMAGE_QUALITY : IMAGE_QUALITY;
      var made = await compressImage(file, maxEdge, quality);
      var dataUrl = await blobToDataUrl(made.blob);
      if (!dataUrl || dataUrl.indexOf('data:image/') !== 0) {
        throw new Error('사진을 준비하지 못했어요.');
      }
      state.pendingImage = { blob: made.blob, dataUrl: dataUrl };
      $('memory-preview-img').src = dataUrl;
      $('memory-preview').hidden = false;
      setStatus($('memory-status'), '');
    } catch (err) {
      clearMemoryPreview();
      fileInput.value = '';
      showError(errorEl, friendlyError(err));
      setStatus($('memory-status'), '');
    }
  }

  async function submitMemory(form) {
    if (!state.session) return;
    var errorEl = $('memory-error');

    if (!state.pendingImage) {
      showError(errorEl, '올릴 사진을 먼저 골라 주세요.');
      $('memory-file').focus();
      return;
    }

    var caption = $('memory-caption').value.trim();
    var takenOn = $('memory-date').value || '';
    if (caption.length > MAX_CAPTION) {
      showError(errorEl, '한 줄 기록은 ' + MAX_CAPTION + '자까지 쓸 수 있어요.');
      return;
    }
    clearError(errorEl);

    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    setStatus($('memory-status'), '사진을 담는 중…');
    try {
      if (state.usingDemo) {
        await api().createMemory({ dataUrl: state.pendingImage.dataUrl, takenOn: takenOn, caption: caption });
      } else {
        await api().createMemory({ blob: state.pendingImage.blob, takenOn: takenOn, caption: caption });
      }
      toast('앨범에 한 장 담았어요 ♥');
      resetMemoryForm();
      setStatus($('memory-status'), '');
      await loadMemories();
    } catch (err) {
      showError(errorEl, friendlyError(err));
      setStatus($('memory-status'), '');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function loadMemories() {
    if (!state.session || state.loadingMemories) return;
    state.loadingMemories = true;
    setStatus($('memory-status'), '사진을 불러오는 중…');
    try {
      state.secret.memories = await api().listMemories();
      renderMemories();
      setStatus($('memory-status'), '');
    } catch (err) {
      setStatus($('memory-status'), friendlyError(err), true);
    } finally {
      state.loadingMemories = false;
    }
  }

  function createMemoryEl(item) {
    var fragment = $('tpl-memory').content.cloneNode(true);
    var card = fragment.querySelector('.memory-card');
    card.setAttribute('data-id', item.id);

    var img = card.querySelector('[data-role="img"]');
    var src = safeImageSrc(item.src);
    if (src) {
      img.src = src;
    } else {
      card.classList.add('is-broken');
      img.hidden = true;
    }
    img.alt = item.caption ? '추억 사진 — ' + item.caption : '추억 사진';

    var dateEl = card.querySelector('[data-role="date"]');
    dateEl.textContent = formatShortDate(item.taken_on) || timeAgo(item.created_at);

    var capEl = card.querySelector('[data-role="caption"]');
    capEl.textContent = item.caption || '';
    capEl.hidden = !item.caption;

    var by = card.querySelector('[data-role="by"]');
    by.textContent = item.author_name ? item.author_name + '님이 담음' : '';

    card.querySelector('[data-action="open"]').addEventListener('click', function () {
      openViewer(item);
    });
    card.querySelector('[data-action="delete"]').addEventListener('click', function () {
      deleteMemoryItem(item);
    });

    return card;
  }

  function renderMemories() {
    var grid = $('memory-grid');
    clearNode(grid);
    var items = state.secret.memories || [];
    for (var i = 0; i < items.length; i += 1) {
      grid.appendChild(createMemoryEl(items[i]));
    }
    $('memory-empty').hidden = items.length > 0;
    $('memory-count').textContent = items.length ? items.length + '장' : '';
  }

  function openViewer(item) {
    var viewer = $('viewer');
    if (!viewer) return;
    var src = safeImageSrc(item.src);
    if (!src) {
      toast('사진을 불러오지 못했어요. 새로고침해 주세요.');
      return;
    }
    var img = $('viewer-img');
    img.src = src;
    img.alt = item.caption ? '추억 사진 — ' + item.caption : '추억 사진';
    $('viewer-caption').textContent = [formatShortDate(item.taken_on), item.caption]
      .filter(Boolean)
      .join(' · ');
    viewer.showModal();
  }

  async function deleteMemoryItem(item) {
    var values = await openModal({
      title: '사진을 지울까요?',
      desc: '지운 사진은 되돌릴 수 없어요.',
      okLabel: '지우기',
      danger: true,
    });
    if (!values) return;
    try {
      var ok = await api().deleteMemory(item.id, item.storage_path);
      if (!ok) {
        toast('사진을 지우지 못했어요.');
        return;
      }
      toast('사진을 지웠어요.');
      await loadMemories();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  /* ───────────── 프로젝트 · 연습실 ───────────── */

  function sortedProjects(list) {
    return list.slice().sort(function (a, b) {
      if (!!a.is_done !== !!b.is_done) return a.is_done ? 1 : -1;
      var da = a.period_start || '';
      var db = b.period_start || '';
      if (da && db && da !== db) return da < db ? -1 : 1;
      if (da && !db) return -1;
      if (!da && db) return 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }

  function applyProjectFilter() {
    var chips = document.querySelectorAll('.chip[data-filter]');
    for (var i = 0; i < chips.length; i += 1) {
      var active = chips[i].getAttribute('data-filter') === state.projectFilter;
      chips[i].classList.toggle('is-active', active);
      chips[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function createProjectEl(project) {
    var fragment = $('tpl-project').content.cloneNode(true);
    var item = fragment.querySelector('.project-item');
    item.setAttribute('data-id', project.id);
    if (project.is_done) item.classList.add('is-done');

    var check = item.querySelector('[data-role="done"]');
    check.checked = !!project.is_done;
    check.setAttribute('aria-label', (project.title || '프로젝트') + ' 완료 표시');
    check.addEventListener('change', function () {
      toggleProjectDone(project, check);
    });

    item.querySelector('[data-role="title"]').textContent = project.title || '';

    var cat = item.querySelector('[data-role="category"]');
    if (project.category) {
      cat.textContent = project.category;
      cat.hidden = false;
    }

    item.querySelector('[data-role="period"]').textContent = formatPeriod(
      project.period_start,
      project.period_end
    );

    item.querySelector('[data-action="delete-project"]').addEventListener('click', function () {
      deleteProjectItem(project);
    });

    return item;
  }

  function updateProjectSummary() {
    var all = state.secret.projects || [];
    var done = 0;
    for (var i = 0; i < all.length; i += 1) {
      if (all[i].is_done) done += 1;
    }
    var total = all.length;
    var percent = total ? Math.round((done / total) * 100) : 0;

    $('project-summary').textContent = total
      ? '완료 ' + done + ' / 전체 ' + total + ' · ' + percent + '%'
      : '';
    $('project-progress-bar').style.width = percent + '%';
  }

  function renderProjects() {
    var all = state.secret.projects || [];
    updateProjectSummary();
    var total = all.length;

    var visible = sortedProjects(all).filter(function (p) {
      if (state.projectFilter === 'todo') return !p.is_done;
      if (state.projectFilter === 'done') return !!p.is_done;
      return true;
    });

    var list = $('project-list');
    clearNode(list);
    for (var j = 0; j < visible.length; j += 1) {
      list.appendChild(createProjectEl(visible[j]));
    }

    var emptyEl = $('project-empty');
    if (visible.length) {
      emptyEl.hidden = true;
    } else {
      emptyEl.hidden = false;
      if (total && state.projectFilter === 'done') emptyEl.textContent = '완료한 프로젝트가 아직 없어요.';
      else if (total) emptyEl.textContent = '진행 중인 프로젝트가 없어요. 모두 완료했어요 ♥';
      else emptyEl.textContent = '아직 프로젝트가 없어요. 첫 프로젝트를 추가해 보세요.';
    }

    applyProjectFilter();
  }

  async function loadProjects() {
    if (!state.session || state.loadingProjects) return;
    state.loadingProjects = true;
    setStatus($('project-status'), '프로젝트를 불러오는 중…');
    try {
      state.secret.projects = await api().listProjects();
      renderProjects();
      setStatus($('project-status'), '');
    } catch (err) {
      setStatus($('project-status'), friendlyError(err), true);
    } finally {
      state.loadingProjects = false;
    }
  }

  async function submitProject(form) {
    var errorEl = $('project-error');
    var title = $('project-title').value.trim();
    var category = $('project-category').value.trim();
    var periodStart = $('project-start').value || '';
    var periodEnd = $('project-end').value || '';

    if (!title || title.length > MAX_PROJECT_TITLE) {
      showError(errorEl, '제목을 1~' + MAX_PROJECT_TITLE + '자로 적어 주세요.');
      $('project-title').focus();
      return;
    }
    if (category.length > MAX_PROJECT_CATEGORY) {
      showError(errorEl, '분류는 ' + MAX_PROJECT_CATEGORY + '자까지 쓸 수 있어요.');
      return;
    }
    if (periodStart && periodEnd && periodStart > periodEnd) {
      showError(errorEl, '시작일이 종료일보다 늦어요. 날짜를 확인해 주세요.');
      return;
    }
    clearError(errorEl);

    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      await api().createProject({
        title: title,
        category: category,
        periodStart: periodStart,
        periodEnd: periodEnd,
      });
      $('project-title').value = '';
      $('project-category').value = '';
      $('project-start').value = '';
      $('project-end').value = '';
      toast('프로젝트를 추가했어요.');
      await loadProjects();
    } catch (err) {
      showError(errorEl, friendlyError(err));
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function toggleProjectDone(project, checkbox) {
    var next = !!checkbox.checked;
    var row = checkbox.closest ? checkbox.closest('.project-item') : null;
    checkbox.disabled = true;
    try {
      var ok = await api().setProjectDone(project.id, next);
      if (!ok) throw new Error('프로젝트 상태를 바꾸지 못했어요.');
      project.is_done = next;
      if (state.projectFilter === 'all' && row) {
        /* 전체 보기에서는 제자리에서 바로 바꿔, 체크한 곳에서 포커스가 떠나지 않게 합니다. */
        row.classList.toggle('is-done', next);
        updateProjectSummary();
      } else {
        renderProjects();
      }
      toast(next ? '완료로 표시했어요 ♥' : '다시 진행 중으로 돌렸어요.');
    } catch (err) {
      checkbox.checked = !next;
      toast(friendlyError(err));
    } finally {
      checkbox.disabled = false;
    }
  }

  async function deleteProjectItem(project) {
    var values = await openModal({
      title: '프로젝트를 지울까요?',
      desc: '지운 항목은 되돌릴 수 없어요. 영상 링크는 그대로 남아요.',
      okLabel: '지우기',
      danger: true,
    });
    if (!values) return;
    try {
      var ok = await api().deleteProject(project.id);
      if (!ok) {
        toast('프로젝트를 지우지 못했어요.');
        return;
      }
      toast('프로젝트를 지웠어요.');
      await loadProjects();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  /* ───────────── 연습 영상 링크 ───────────── */

  /* http/https 주소만 통과시킵니다. javascript:, data: 등은 빈 값이 됩니다. */
  function normalizeHttpUrl(value) {
    var text = String(value || '').trim();
    if (!text) return '';
    if (!/^[a-zA-Z][a-zA-Z0-9+.\-]*:/.test(text)) text = 'https://' + text;
    var parsed;
    try {
      parsed = new URL(text);
    } catch (e) {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname || parsed.hostname.indexOf('.') === -1) return '';
    return parsed.href;
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch (e) {
      return '';
    }
  }

  function createLinkEl(item) {
    var fragment = $('tpl-link').content.cloneNode(true);
    var row = fragment.querySelector('.link-item');
    row.setAttribute('data-id', item.id);

    var anchor = row.querySelector('[data-role="link"]');
    var safe = normalizeHttpUrl(item.url);
    anchor.textContent = item.title || '(제목 없음)';
    if (safe) {
      anchor.setAttribute('href', safe);
    } else {
      anchor.removeAttribute('href');
      anchor.setAttribute('title', '주소가 올바르지 않아 열 수 없어요.');
      row.classList.add('is-broken');
    }

    row.querySelector('[data-role="host"]').textContent = safe
      ? hostOf(safe)
      : '주소 확인 필요';

    row.querySelector('[data-action="delete-link"]').addEventListener('click', function () {
      deleteLinkItem(item);
    });

    return row;
  }

  function renderLinks() {
    var list = $('link-list');
    clearNode(list);
    var items = state.secret.links || [];
    for (var i = 0; i < items.length; i += 1) {
      list.appendChild(createLinkEl(items[i]));
    }
    $('link-empty').hidden = items.length > 0;
  }

  async function loadLinks() {
    if (!state.session || state.loadingLinks) return;
    state.loadingLinks = true;
    setStatus($('link-status'), '링크를 불러오는 중…');
    try {
      state.secret.links = await api().listPracticeLinks();
      renderLinks();
      setStatus($('link-status'), '');
    } catch (err) {
      setStatus($('link-status'), friendlyError(err), true);
    } finally {
      state.loadingLinks = false;
    }
  }

  async function submitLink(form) {
    var errorEl = $('link-error');
    var title = $('link-title').value.trim();
    var rawUrl = $('link-url').value.trim();
    var url = normalizeHttpUrl(rawUrl);

    if (!title || title.length > MAX_LINK_TITLE) {
      showError(errorEl, '제목을 1~' + MAX_LINK_TITLE + '자로 적어 주세요.');
      $('link-title').focus();
      return;
    }
    if (!rawUrl) {
      showError(errorEl, '영상 주소를 넣어 주세요.');
      $('link-url').focus();
      return;
    }
    if (!url) {
      showError(errorEl, 'http:// 또는 https:// 주소만 넣을 수 있어요.');
      $('link-url').focus();
      return;
    }
    if (url.length > MAX_LINK_URL) {
      showError(errorEl, '주소가 너무 길어요.');
      return;
    }
    clearError(errorEl);

    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      await api().createPracticeLink({ title: title, url: url });
      $('link-title').value = '';
      $('link-url').value = '';
      toast('영상 링크를 추가했어요.');
      await loadLinks();
    } catch (err) {
      showError(errorEl, friendlyError(err));
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function deleteLinkItem(item) {
    var values = await openModal({
      title: '링크를 지울까요?',
      desc: '목록에서만 지워지고 원본 영상은 그대로예요.',
      okLabel: '지우기',
      danger: true,
    });
    if (!values) return;
    try {
      var ok = await api().deletePracticeLink(item.id);
      if (!ok) {
        toast('링크를 지우지 못했어요.');
        return;
      }
      toast('링크를 지웠어요.');
      await loadLinks();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  /* ───────────── 카운터 ───────────── */

  function updatePostCounter() {
    var el = $('post-content');
    $('post-counter').textContent = (el.value.length) + ' / ' + MAX_CONTENT;
  }

  function updateSecretCounter() {
    var el = $('secret-text');
    $('secret-counter').textContent = (el.value.length) + ' / ' + MAX_SECRET;
  }

  /* ───────────── 이벤트 묶기 ───────────── */

  function bindEvents() {
    if (state.eventsBound) return;
    state.eventsBound = true;

    bindModal();

    $('theme-toggle').addEventListener('click', toggleTheme);

    $('tab-talk').addEventListener('click', function () { switchTab('talk'); });
    $('tab-secret').addEventListener('click', function () { switchTab('secret'); });

    window.addEventListener('hashchange', function () {
      var tab = location.hash === '#secret' ? 'secret' : 'talk';
      if (tab !== state.tab) switchTab(tab);
    });

    $('post-content').addEventListener('input', updatePostCounter);
    $('secret-text').addEventListener('input', updateSecretCounter);

    $('post-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var errorEl = $('post-error');
      var nickname = $('post-nickname').value.trim();
      var password = $('post-password').value.trim();
      var content = $('post-content').value.trim();

      if (!nickname || nickname.length > 20) {
        showError(errorEl, '닉네임을 1~20자로 입력해 주세요.');
        $('post-nickname').focus();
        return;
      }
      if (!/^[0-9]{4}$/.test(password)) {
        showError(errorEl, '비밀번호는 숫자 4자리로 정해 주세요.');
        $('post-password').focus();
        return;
      }
      if (!content) {
        showError(errorEl, '내용을 입력해 주세요.');
        $('post-content').focus();
        return;
      }
      if (content.length > MAX_CONTENT) {
        showError(errorEl, '내용은 2000자까지 쓸 수 있어요.');
        return;
      }
      clearError(errorEl);

      var button = event.submitter || $('post-form').querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      try {
        await api().createPost({ nickname: nickname, content: content, password: password });
        $('post-content').value = '';
        $('post-password').value = '';
        updatePostCounter();
        toast('마음을 남겼어요 ♥');
        await loadPosts(true);
      } catch (err) {
        showError(errorEl, friendlyError(err));
      } finally {
        if (button) button.disabled = false;
      }
    });

    $('refresh-talk').addEventListener('click', function () {
      loadPosts(true);
    });

    $('load-more').addEventListener('click', function () {
      loadPosts(false);
    });

    $('login-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var errorEl = $('login-error');
      var email = $('login-email').value.trim();
      var password = $('login-password').value;
      var button = event.submitter || $('login-form').querySelector('button[type="submit"]');

      if (!email || email.indexOf('@') === -1) {
        showError(errorEl, '이메일을 확인해 주세요.');
        $('login-email').focus();
        return;
      }
      if (!password || password.length < 4) {
        showError(errorEl, '비밀번호는 4자 이상이에요.');
        $('login-password').focus();
        return;
      }
      clearError(errorEl);
      if (button) button.disabled = true;

      try {
        if (state.usingDemo) {
          await demoLogin(email);
        } else {
          var res = await state.sb.auth.signInWithPassword({ email: email, password: password });
          if (res.error) throw res.error;
          state.session = res.data.session;
          var allowed = false;
          try {
            allowed = await checkAllowed();
          } catch (checkErr) {
            await state.sb.auth.signOut();
            state.session = null;
            throw checkErr;
          }
          if (!allowed) {
            await state.sb.auth.signOut();
            state.session = null;
            throw new Error('초대된 계정만 들어올 수 있어요. 관리자에게 이메일 등록을 부탁해 주세요.');
          }
        }
        $('login-password').value = '';
        showSecret();
        toast('비밀 공간에 오신 것을 환영해요 ♥');
      } catch (err) {
        showError(errorEl, friendlyError(err));
      } finally {
        if (button) button.disabled = false;
      }
    });

    $('logout').addEventListener('click', async function () {
      try {
        if (!state.usingDemo && state.sb) await state.sb.auth.signOut();
      } catch (e) { /* 무시 */ }
      state.session = null;
      state.secret.items = [];
      state.secret.settings = null;
      state.secret.memories = [];
      state.secret.projects = [];
      state.secret.links = [];
      state.projectFilter = 'all';
      clearNode($('secret-list'));
      clearNode($('memory-grid'));
      clearNode($('project-list'));
      clearNode($('link-list'));
      resetMemoryForm();
      switchSubtab('feed');
      showLock();
      toast('로그아웃했어요.');
    });

    $('secret-form').addEventListener('submit', function (event) {
      event.preventDefault();
      submitSecret(event.currentTarget);
    });

    $('dday-edit').addEventListener('click', editDday);

    /* 비밀 공간 안의 서브 탭 */
    var subtabButtons = document.querySelectorAll('[data-subtab]');
    for (var s = 0; s < subtabButtons.length; s += 1) {
      (function (button) {
        button.addEventListener('click', function () {
          switchSubtab(button.getAttribute('data-subtab'));
        });
      })(subtabButtons[s]);
    }

    /* 추억 앨범 */
    $('memory-file').addEventListener('change', handleMemoryFile);
    $('memory-clear').addEventListener('click', function () {
      clearMemoryPreview();
      $('memory-file').value = '';
    });
    $('memory-caption').addEventListener('input', updateMemoryCounter);
    $('memory-form').addEventListener('submit', function (event) {
      event.preventDefault();
      submitMemory(event.currentTarget);
    });

    /* 프로젝트 · 연습실 */
    $('project-form').addEventListener('submit', function (event) {
      event.preventDefault();
      submitProject(event.currentTarget);
    });

    var chips = document.querySelectorAll('.chip[data-filter]');
    for (var c = 0; c < chips.length; c += 1) {
      (function (chip) {
        chip.addEventListener('click', function () {
          state.projectFilter = chip.getAttribute('data-filter') || 'all';
          renderProjects();
        });
      })(chips[c]);
    }

    $('link-form').addEventListener('submit', function (event) {
      event.preventDefault();
      submitLink(event.currentTarget);
    });

    /* 사진 크게 보기 */
    $('viewer-close').addEventListener('click', function () {
      $('viewer').close();
    });
    $('viewer').addEventListener('click', function (event) {
      if (event.target === $('viewer')) $('viewer').close();
    });

    $('demo-banner').addEventListener('click', function () {
      if (!state.usingDemo) return;
      toast('config.js에 Supabase URL과 anon 키를 넣으면 실제 서비스로 바뀌어요.');
    });

    $('demo-reset').addEventListener('click', function (event) {
      event.stopPropagation();
      if (!state.usingDemo) return;
      try { localStorage.removeItem(DEMO_KEY); } catch (e) { /* ignore */ }
      location.reload();
    });
  }

  /* ───────────── Supabase 연결 ───────────── */

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error('Supabase 라이브러리를 불러오지 못했어요.')); };
      document.head.appendChild(script);
    });
  }

  async function connect() {
    if (!LIVE) {
      state.usingDemo = true;
      return;
    }
    try {
      if (!window.supabase || typeof window.supabase.createClient !== 'function') {
        await loadScript(SUPABASE_CDN);
      }
      if (!window.supabase || typeof window.supabase.createClient !== 'function') {
        throw new Error('Supabase 라이브러리를 불러오지 못했어요.');
      }
      state.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
      state.usingDemo = false;
      await restoreLiveSession();
    } catch (err) {
      state.usingDemo = true;
      state.sb = null;
      state.connectError = friendlyError(err);
    }
  }

  function updateModeUi() {
    var banner = $('demo-banner');
    var note = $('demo-login-note');

    if (state.usingDemo) {
      banner.hidden = false;
      if (state.connectError) {
        $('demo-message').textContent = 'Supabase에 연결하지 못해 미리보기 모드로 열었어요. config.js의 주소와 키를 확인해 주세요. (' + state.connectError + ')';
      }
      note.hidden = false;
    } else {
      banner.hidden = true;
      note.hidden = true;
    }
  }

  /* ───────────── 시작 ───────────── */

  async function init() {
    bindEvents();
    applyTheme(currentTheme());
    updatePostCounter();
    updateSecretCounter();
    updateMemoryCounter();
    if (!$('memory-date').value) $('memory-date').value = todayValue();

    if (SITE.title) {
      document.title = SITE.title;
      var brandTitle = document.querySelector('.brand-title');
      if (brandTitle) brandTitle.textContent = SITE.title;
    }
    if (SITE.tagline) {
      var brandTagline = document.querySelector('.brand-tagline');
      if (brandTagline) brandTagline.textContent = SITE.tagline;
    }

    var initialTab = location.hash === '#secret' ? 'secret' : 'talk';
    switchTab(initialTab);

    showLock();
    await connect();
    updateModeUi();

    if (state.session) {
      showSecret();
    } else {
      showLock();
    }

    await loadPosts(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
