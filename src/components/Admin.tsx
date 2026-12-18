/**
 * 后台面板：发布 / 编辑 / 删除文章，上传图片，查看每篇热度。
 *
 * 设计取舍（为什么不做一个"全功能 CMS"）：
 *  - 这个站是纯静态托管，**仓库就是数据库**。面板的全部职责就是把一次
 *    「提交一个 markdown 文件」变成一个填表动作，其余交给 git 与 GitHub Actions。
 *  - 因此面板不做草稿自动保存（那是 git 的活）、不做定时发布（那是 Actions 的活）。
 *    少一层状态，就少一类"面板里的数据和仓库不一致"的 bug。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { animate } from 'motion/mini';
import { EASE_OUT } from '@/scripts/motion';
import { initSpoilers } from '@/scripts/spoilers';
import { GITHUB, COUNTER } from '@/consts';
import {
  coverThumbUrl,
  fetchCoverImageFile,
  searchCovers,
  type CoverResult,
  type CoverSource,
} from '@/lib/covers';
import {
  EMPTY_FRONTMATTER as EMPTY,
  mdToHtml,
  parsePost,
  serializePost as serialize,
  slugify,
  type Frontmatter,
} from '@/lib/post-format';
import {
  deleteFile,
  listDir,
  listImages,
  readFile,
  uploadCover,
  importCoverFromUrl,
  verifyToken,
  writeFile,
  type TreeEntry,
} from '@/lib/github';
import {
  EMPTY_SHELF,
  SHELF_PATH,
  normalizeMusicApiBase,
  normalizeNeteasePlaylistId,
  normalizeShelf,
  resolveMediaUrl,
  type Shelf,
  type ShelfItem,
} from '@/lib/shelf';

type View = 'list' | 'editor' | 'views' | 'shelf';

/** 令牌与草稿状态的本地存储键。只存在这台浏览器，不进仓库、不发第三方。 */
const TOKEN_KEY = 'blog:gh-token';
const EDITOR_DRAFT_KEY = 'blog:editor-draft';

interface EditorDraft {
  path?: string;
  sha?: string;
  fm: Frontmatter;
  body: string;
  savedAt: number;
}

interface CoverTarget {
  initialQuery: string;
  onPicked: (url: string) => void;
}

/** 编辑器入场的属性表：提成常量，避免内联字面量触发 motion 的 excess property 检查 */
const EDITOR_IN = { opacity: [0, 1], filter: ['blur(12px)', 'blur(0px)'], y: [16, 0] };

/* ── 面板 ─────────────────────────────────────────────────────────────────── */

export default function Admin() {
  const [token, setToken] = useState<string>('');
  const [tokenInput, setTokenInput] = useState('');
  const [who, setWho] = useState<{ login: string; canWrite: boolean } | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [view, setView] = useState<View>('list');
  const [posts, setPosts] = useState<TreeEntry[]>([]);
  const [images, setImages] = useState<TreeEntry[]>([]);

  const [editing, setEditing] = useState<{ path?: string; sha?: string; fm: Frontmatter; body: string }>({
    fm: { ...EMPTY },
    body: '',
  });
  const [preview, setPreview] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [coverTarget, setCoverTarget] = useState<CoverTarget | null>(null);
  const [pendingDraft, setPendingDraft] = useState<EditorDraft | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importMdRef = useRef<HTMLInputElement>(null);

  const openCoverSearch = useCallback((initialQuery: string, onPicked: (url: string) => void) => {
    setCoverTarget({ initialQuery, onPicked });
  }, []);
  const closeCoverSearch = useCallback(() => setCoverTarget(null), []);

  const say = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast(null), 4200);
  }, []);

  /* 启动：读本地 token 并校验 */
  useEffect(() => {
    const saved = localStorage.getItem(TOKEN_KEY);
    if (!saved) return;
    setToken(saved);
    verifyToken(saved).then((r) => {
      if (r.ok && r.data) setWho(r.data);
      else {
        localStorage.removeItem(TOKEN_KEY);
        setToken('');
      }
    });
  }, []);

  const refresh = useCallback(
    async (tk = token) => {
      if (!tk) return;
      setBusy('加载仓库…');
      const [p, im] = await Promise.all([listDir(GITHUB.postsDir, tk), listImages(tk)]);
      if (p.ok && p.data) setPosts(p.data.sort((a, b) => b.name.localeCompare(a.name)));
      else if (!p.ok) say('err', `读文章目录失败：${p.error}`);
      if (im.ok && im.data) setImages(im.data);
      setBusy(null);
    },
    [token, say],
  );

  useEffect(() => {
    if (who) void refresh();
  }, [who, refresh]);

  // 登录后检查本机是否有上次未提交的编辑器草稿。
  useEffect(() => {
    if (!who) return;
    try {
      const raw = localStorage.getItem(EDITOR_DRAFT_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as EditorDraft;
      if (draft && draft.fm && typeof draft.body === 'string' && (draft.fm.title?.trim() || draft.body.trim())) {
        setPendingDraft(draft);
      }
    } catch {
      try {
        localStorage.removeItem(EDITOR_DRAFT_KEY);
      } catch {
        /* ignore */
      }
    }
  }, [who]);

  // 编辑器停留时自动把未提交内容存进浏览器本地，防止误关页丢稿；提交成功后清掉。
  useEffect(() => {
    if (view !== 'editor' || !who) return;
    if (!editing.fm.title.trim() && !editing.body.trim()) return;
    const timer = window.setTimeout(() => {
      const payload: EditorDraft = { ...editing, savedAt: Date.now() };
      try {
        localStorage.setItem(EDITOR_DRAFT_KEY, JSON.stringify(payload));
        setDraftSavedAt(payload.savedAt);
      } catch {
        /* 隐私模式写不了，忽略 */
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [editing, view, who]);

  const clearEditorDraft = useCallback(() => {
    try {
      localStorage.removeItem(EDITOR_DRAFT_KEY);
    } catch {
      /* ignore */
    }
    setPendingDraft(null);
    setDraftSavedAt(null);
  }, []);

  const restoreDraft = () => {
    if (!pendingDraft) return;
    setEditing({
      path: pendingDraft.path,
      sha: pendingDraft.sha,
      fm: { ...EMPTY, ...pendingDraft.fm },
      body: pendingDraft.body,
    });
    setPendingDraft(null);
    setDraftSavedAt(pendingDraft.savedAt);
    setView('editor');
  };

  const connect = async () => {
    const tk = tokenInput.trim();
    if (!tk) return;
    setBusy('校验 token…');
    setAuthError(null);
    const r = await verifyToken(tk);
    setBusy(null);
    if (!r.ok || !r.data) {
      setAuthError(r.error ?? 'token 无效');
      return;
    }
    if (!r.data.canWrite) {
      setAuthError('这个 token 对该仓库没有写权限，请确认 Contents 权限为 Read and write。');
      return;
    }
    localStorage.setItem(TOKEN_KEY, tk);
    setToken(tk);
    setWho(r.data);
    setTokenInput('');
  };

  const disconnect = () => {
    localStorage.removeItem(TOKEN_KEY);
    setToken('');
    setWho(null);
    setPosts([]);
  };

  const loadPost = async (entry: TreeEntry) => {
    if (!token) return;
    setBusy(`打开 ${entry.name}`);
    const r = await readFile(entry.path, token);
    setBusy(null);
    if (!r.ok || !r.data) return say('err', `读取失败：${r.error}`);
    const { fm, body } = parsePost(r.data.text);
    setEditing({ path: r.data.path, sha: r.data.sha, fm, body });
    setView('editor');
    // 编辑器出现时给一次模糊化开（motion 的字符串选择器在这个 TS 版本里不参与重载，
    // 所以显式取 DOM 节点再动画，行为一样但不牺牲类型）
    const card = document.getElementById('editor-card');
    if (card) {
      animate(card, EDITOR_IN, { duration: 0.5, ease: EASE_OUT });
    }
  };

  const newPost = () => {
    setEditing({ fm: { ...EMPTY }, body: '在这里写正文。\n\n## 小标题\n\n支持 **加粗**、`代码`、列表和图片。\n' });
    setView('editor');
  };

  const onImportMarkdown = async (file: File) => {
    if (!token) return;
    setBusy('读取 Markdown…');
    try {
      const text = await file.text();
      const { fm, body } = parsePost(text);
      setEditing({ fm: { ...EMPTY, ...fm }, body });
      clearEditorDraft();
      setView('editor');
      say('ok', `已载入 ${file.name}，检查后可发布`);
    } catch (error) {
      say('err', `读取 ${file.name} 失败：${error instanceof Error ? error.message : '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const save = async (override?: Partial<Frontmatter>) => {
    if (!token) return;
    const fm = override ? { ...editing.fm, ...override } : editing.fm;
    if (!fm.title.trim()) return say('err', '标题不能为空');
    const isNew = !editing.path;
    const path = editing.path ?? `${GITHUB.postsDir}/${slugify(fm.title, fm.pubDate)}.md`;
    const body = serialize(fm, editing.body);
    const msg = isNew ? `post: ${fm.title}` : `post: update ${fm.title}`;
    const savingDraft = fm.draft;

    if (override) setEditing((s) => ({ ...s, fm: { ...s.fm, ...override } }));
    setBusy(savingDraft ? '保存草稿中…' : isNew ? '发布中…' : '保存中…');
    let r = await writeFile(path, body, msg, token, editing.sha);

    /**
     * 409 = 我们手里那个文件的 sha 已过期。
     *
     * 为什么会过期：任何在 GitHub 侧改动过这个文件的操作都会换掉它的 sha——
     * 在网页上编辑过、别人改过，或者**本地做过 rebase / amend**（rebase 会重写提交，
     * blob 的 sha 跟着变）。我自己就制造过一次：为了合并面板发出的提交做了 rebase，
     * 结果面板里一保存就 409，而当时的代码只能把错误甩给用户、让他自己刷新页面。
     *
     * 既然 409 明确表示"我的版本旧了"，那就自动取回最新 sha 再试一次。
     * 单人博客不存在并发编辑，这一次重试是安全的；正文以**编辑器里的内容**为准，
     * 所以"文件在别处被改过"的担心不适用。
     */
    let recovered = false;
    if (!r.ok && r.status === 409) {
      setBusy('文件指纹已更新，正在重试…');
      const fresh = await readFile(path, token);
      if (fresh.ok && fresh.data?.sha) {
        r = await writeFile(path, body, msg, token, fresh.data.sha);
        recovered = r.ok;
      }
    }

    setBusy(null);
    if (!r.ok) {
      return say(
        'err',
        `提交失败：${r.error}` +
          (r.status === 409 ? '（文件刚被其它操作改动过，请重新打开这篇文章再保存）' : ''),
      );
    }
    say(
      'ok',
      (savingDraft
        ? '草稿已保存，不会出现在线上；点「立即发布」或取消勾选草稿后再保存'
        : isNew
          ? '已提交，站点重建中（约 1 分钟）'
          : '已保存并发布，站点重建中（约 1 分钟）') +
        (recovered ? '（文件指纹已自动更新后重试成功）' : ''),
    );
    clearEditorDraft();
    setView('list');
    void refresh();
  };

  const remove = async (entry: TreeEntry) => {
    if (!token) return;
    if (!confirm(`删除《${entry.name}》？\n会提交一次删除，历史上仍可恢复。`)) return;
    setBusy('删除中…');
    const r = await deleteFile(entry.path, entry.sha, `post: delete ${entry.name}`, token);
    setBusy(null);
    if (!r.ok) return say('err', `删除失败：${r.error}`);
    say('ok', '已删除');
    void refresh();
  };

  const applyEdit = (
    transform: (body: string, start: number, end: number) => { body: string; start: number; end: number },
  ) => {
    const ta = textareaRef.current;
    const body = editing.body;
    const start = ta?.selectionStart ?? body.length;
    const end = ta?.selectionEnd ?? body.length;
    const next = transform(body, start, end);
    setEditing((e) => ({ ...e, body: next.body }));
    requestAnimationFrame(() => {
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(next.start, next.end);
    });
  };

  const insertText = (text: string) => {
    applyEdit((body, start, end) => ({
      body: body.slice(0, start) + text + body.slice(end),
      start: start + text.length,
      end: start + text.length,
    }));
  };

  const wrapSelection = (before: string, after: string, placeholder: string) => {
    applyEdit((body, start, end) => {
      const selected = body.slice(start, end) || placeholder;
      return {
        body: body.slice(0, start) + before + selected + after + body.slice(end),
        start: start + before.length,
        end: start + before.length + selected.length,
      };
    });
  };

  /** 插入 ||遮挡|| 或 ||遮挡||{批注}；选中文字时保留原文，光标停在可替换的正文上。 */
  const applySpoiler = (note = '') => {
    applyEdit((body, start, end) => {
      const selected = body.slice(start, end) || '被遮挡的文字';
      const safeText = selected.replace(/\|\|/g, '｜｜');
      const cleanNote = note
        .trim()
        .replace(/[{}]/g, (ch) => (ch === '{' ? '｛' : '｝'))
        .replace(/\|\|/g, '｜｜');
      const wrapped = `||${safeText}||${cleanNote ? `{${cleanNote}}` : ''}`;
      return {
        body: body.slice(0, start) + wrapped + body.slice(end),
        start: start + 2,
        end: start + 2 + safeText.length,
      };
    });
  };

  const onSpoilerNote = () => {
    const note = window.prompt('批注内容（显示在文字右上角）', '');
    if (note === null) return;
    applySpoiler(note);
  };

  const insertImageUrl = (url: string, alt = '') => insertText(`\n![${alt}](${url})\n`);

  const onPickImage = async (file: File) => {
    if (!token) return;
    setBusy('压缩并上传图片…');
    const r = await uploadCover(file, token, (p) => setBusy(`上传图片… ${p}%`), import.meta.env.BASE_URL);
    setBusy(null);
    if (!r.ok || !r.data) return say('err', `上传失败：${r.error}`);
    insertImageUrl(r.data.url, file.name.replace(/\.[^.]+$/, ''));
    say('ok', `图片已上传：${r.data.path}`);
    void refresh();
  };

  const onPasteEditor = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) return;
    e.preventDefault();
    void onPickImage(images[0]);
  };

  const onDropEditor = (e: DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    const md = files.find((f) => /\.(md|markdown)$/i.test(f.name));
    if (md) {
      void onImportMarkdown(md);
      return;
    }
    const image = files.find((f) => f.type.startsWith('image/'));
    if (image) void onPickImage(image);
  };

  const onUploadPostCover = async (file: File) => {
    if (!token) return;
    setBusy('压缩并上传封面…');
    const r = await uploadCover(file, token, (p) => setBusy(`上传封面… ${p}%`), import.meta.env.BASE_URL);
    setBusy(null);
    if (!r.ok || !r.data) return say('err', `封面上传失败：${r.error}`);
    setEditing((s) => ({ ...s, fm: { ...s.fm, cover: r.data!.url } }));
    say('ok', '封面已上传，保存文章后生效');
    void refresh();
  };

  const previewHtml = useMemo(() => mdToHtml(editing.body), [editing.body]);

  useEffect(() => {
    initSpoilers(previewRef.current);
  }, [previewHtml, preview]);

  /* ── 未连接：token 门 ─────────────────────────────────────────────────── */
  if (!who) {
    return (
      <div className="gate" data-reveal>
        <h1 className="gate-title">写文章</h1>
        <p className="gate-lead">
          这个面板直接往 GitHub 仓库提交文件，因此需要一个
          <strong> 只属于这个仓库 </strong>的访问令牌。
        </p>
        <ol className="gate-steps">
          <li>
            打开 GitHub → Settings → Developer settings →{' '}
            <a
              href="https://github.com/settings/personal-access-tokens/new"
              target="_blank"
              rel="noreferrer"
            >
              Fine-grained tokens
            </a>
          </li>
          <li>
            Repository access 只勾 <code>{GITHUB.user}/{GITHUB.repo}</code>
          </li>
          <li>
            Permissions → Repository permissions → <code>Contents: Read and write</code>
          </li>
          <li>生成后粘贴到下面（只存在这台浏览器本地）</li>
        </ol>
        <div className="gate-row">
          <input
            type="password"
            value={tokenInput}
            placeholder="github_pat_… 或 ghp_…"
            onChange={(e) => setTokenInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && connect()}
            autoComplete="off"
            spellCheck={false}
          />
          <button onClick={connect} disabled={!!busy || !tokenInput.trim()}>
            {busy ?? '连接'}
          </button>
        </div>
        {authError && <p className="gate-err">{authError}</p>}
        <p className="gate-note">
          令牌只保存在浏览器 localStorage，不会写进仓库、也不会发给任何第三方；
          请求直连 api.github.com。
        </p>
      </div>
    );
  }

  /* ── 已连接 ──────────────────────────────────────────────────────────── */
  return (
    <div className="admin">
      <header className="bar">
        <div className="bar-left">
          <span className="who mono">
            @{who.login} · {GITHUB.user}/{GITHUB.repo}
          </span>
        </div>
        <nav className="tabs">
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>
            文章
          </button>
          <button className={view === 'shelf' ? 'on' : ''} onClick={() => setView('shelf')}>
            收藏
          </button>
          <button className={view === 'views' ? 'on' : ''} onClick={() => setView('views')}>
            热度
          </button>
          <button className={view === 'editor' ? 'on' : ''} onClick={() => (editing.path || editing.body ? setView('editor') : newPost())}>
            编辑
          </button>
        </nav>
        <div className="bar-right">
          <button className="ghost" onClick={newPost}>
            ＋ 新文章
          </button>
          <button className="ghost" onClick={disconnect} title="清除本地令牌">
            断开
          </button>
        </div>
      </header>

      {busy && <div className="busy mono">{busy}</div>}

      {pendingDraft && view !== 'editor' && (
        <div className="draft-banner mono">
          <span>
            本机有未提交草稿：{pendingDraft.fm.title || '无标题'} ·{' '}
            {new Date(pendingDraft.savedAt).toLocaleString('zh-CN')}
          </span>
          <span className="draft-banner-actions">
            <button className="ghost" onClick={restoreDraft}>
              继续编辑
            </button>
            <button className="ghost" onClick={clearEditorDraft}>
              丢弃
            </button>
          </span>
        </div>
      )}

      {view === 'shelf' && <ShelfPanel token={token} onToast={say} openCoverSearch={openCoverSearch} />}

      {view === 'list' && (
        <section className="list">
          {posts.length === 0 && (
            <p className="none">
              仓库里还没有文章。点右上「＋ 新文章」发布第一篇。
            </p>
          )}
          {posts.map((p) => (
            <div className="row" key={p.path}>
              <div className="row-main">
                <span className="row-name">{p.name.replace(/\.md$/, '')}</span>
                <span className="row-path mono">{p.path}</span>
              </div>
              <div className="row-actions">
                <button onClick={() => loadPost(p)}>编辑</button>
                <button className="danger" onClick={() => remove(p)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {view === 'views' && <ViewsPanel posts={posts} token={token} />}

      {view === 'editor' && (
        <section className="editor" id="editor-card">
          <div className="fields">
            <label>
              <span>标题</span>
              <input
                value={editing.fm.title}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, title: e.target.value } }))}
                placeholder="文章标题"
              />
            </label>
            <label className="wide">
              <span>摘要（列表页与分享卡片用）</span>
              <input
                value={editing.fm.description}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, description: e.target.value } }))}
                placeholder="一句话说清这篇讲什么"
              />
            </label>
            <label>
              <span>日期</span>
              <input
                type="date"
                value={editing.fm.pubDate}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, pubDate: e.target.value } }))}
              />
            </label>
            <label>
              <span>标签（逗号分隔）</span>
              <input
                value={editing.fm.tags}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, tags: e.target.value } }))}
                placeholder="前端, 随笔"
              />
            </label>
            <label className="wide">
              <span>封面图 URL（可留空）</span>
              <div className="cover-row">
                <input
                  value={editing.fm.cover}
                  onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, cover: e.target.value } }))}
                  placeholder="/blog/images/xxx.jpg"
                />
                <select
                  value=""
                  onChange={(e) => e.target.value && setEditing((s) => ({ ...s, fm: { ...s.fm, cover: e.target.value } }))}
                >
                  <option value="">从已上传图片选…</option>
                  {images.map((im) => (
                    <option key={im.path} value={`${import.meta.env.BASE_URL.replace(/\/$/, '')}/images/${im.name}`}>
                      {im.name}
                    </option>
                  ))}
                </select>
                <label className="ghost filebtn">
                  上传封面
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void onUploadPostCover(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  className="ghost"
                  type="button"
                  onClick={() =>
                    openCoverSearch(editing.fm.title, (url) =>
                      setEditing((s) => ({ ...s, fm: { ...s.fm, cover: url } })),
                    )
                  }
                >
                  搜封面
                </button>
              </div>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={editing.fm.draft}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, draft: e.target.checked } }))}
              />
              <span>草稿（开启时不会出现在线上）</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={editing.fm.featured}
                onChange={(e) => setEditing((s) => ({ ...s, fm: { ...s.fm, featured: e.target.checked } }))}
              />
              <span>首页置顶大卡</span>
            </label>
            {editing.fm.draft && (
              <p className="draft-warning mono">
                当前是草稿：保存后不会显示在首页；点「立即发布」或取消勾选草稿再保存。
              </p>
            )}
          </div>

          <div className="body-head">
            <span className="mono">正文 · Markdown</span>
            {draftSavedAt && (
              <span className="mono draft-status">
                本机草稿 {new Date(draftSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
            <div className="body-tools">
              <button className="ghost" type="button" onClick={() => importMdRef.current?.click()}>
                导入 .md
              </button>
              <input
                ref={importMdRef}
                type="file"
                accept=".md,.markdown,text/markdown"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onImportMarkdown(f);
                  e.target.value = '';
                }}
              />
              <button className="ghost" type="button" onClick={() => fileRef.current?.click()}>
                插入图片
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onPickImage(f);
                  e.target.value = '';
                }}
              />
              <button className="ghost" type="button" onClick={() => setPreview((v) => !v)}>
                {preview ? '只看编辑' : '显示预览'}
              </button>
              {editing.fm.draft && (
                <button
                  className="primary"
                  type="button"
                  onClick={() => void save({ draft: false })}
                  disabled={!!busy}
                  title="取消草稿并立即发布"
                >
                  立即发布
                </button>
              )}
              <button
                className={editing.fm.draft ? 'ghost' : 'primary'}
                type="button"
                onClick={() => void save()}
                disabled={!!busy}
              >
                {editing.fm.draft ? '保存草稿' : editing.path ? '保存并发布' : '发布'}
              </button>
            </div>
          </div>

          <div className="md-toolbar" role="toolbar" aria-label="Markdown 工具栏">
            <button type="button" onClick={() => wrapSelection('\n## ', '\n', '小标题')}>H2</button>
            <button type="button" onClick={() => wrapSelection('**', '**', '加粗文字')}>B</button>
            <button type="button" onClick={() => wrapSelection('*', '*', '斜体文字')}>I</button>
            <button type="button" title="遮挡文字；悬停 2 秒后显示" onClick={() => applySpoiler()}>遮挡</button>
            <button type="button" title="遮挡并添加右上角批注" onClick={onSpoilerNote}>批注</button>
            <button type="button" title="删除线：保留文字但划掉" onClick={() => wrapSelection('~~', '~~', '被划掉的文字')}>划线</button>
            <button type="button" onClick={() => wrapSelection('\n> ', '\n', '引用')}>引用</button>
            <button type="button" onClick={() => wrapSelection('`', '`', '代码')}>代码</button>
            <button type="button" onClick={() => wrapSelection('\n```\n', '\n```\n', '代码块')}>代码块</button>
            <button type="button" onClick={() => wrapSelection('[', '](https://)', '链接文字')}>链接</button>
            <button type="button" onClick={() => insertText('\n- 列表项\n')}>列表</button>
            <button type="button" onClick={() => insertText('\n---\n')}>分隔线</button>
          </div>

          <div className={preview ? 'body-grid' : 'body-grid single'}>
            <textarea
              ref={textareaRef}
              value={editing.body}
              onChange={(e) => setEditing((s) => ({ ...s, body: e.target.value }))}
              onPaste={onPasteEditor}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDropEditor}
              className={dragging ? 'dragging' : undefined}
              spellCheck={false}
              placeholder="正文…（支持 Markdown，可直接粘贴/拖入图片，或拖入 .md 文件）"
            />
            {preview && (
              <div className="preview">
                <div ref={previewRef} className="prose" dangerouslySetInnerHTML={{ __html: previewHtml }} />
                {images.length > 0 && (
                  <details className="imgpick">
                    <summary className="mono">已上传图片（点击插入）</summary>
                    <div className="imgpick-grid">
                      {images.map((im) => {
                        const url = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/images/${im.name}`;
                        return (
                          <button key={im.path} onClick={() => insertImageUrl(url, im.name)} title={im.name}>
                            <img src={url} alt={im.name} loading="lazy" />
                          </button>
                        );
                      })}
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {coverTarget &&
        createPortal(
          <CoverSearchDialog
            initialQuery={coverTarget.initialQuery}
            token={token}
            onClose={closeCoverSearch}
            onPicked={(url) => {
              coverTarget.onPicked(url);
              closeCoverSearch();
            }}
            onToast={say}
          />,
          document.body,
        )}

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
      <AdminStyles />
    </div>
  );
}

/* ── 热度面板 ─────────────────────────────────────────────────────────────── */

/* ── 收藏清单（关于我：番剧 + 音乐）───────────────────────────────────────────
   数据存在 public/shelf.json，通过 GitHub API 读写。这里刻意做成"改完立刻提交"，
   而不是像文章编辑那样有草稿态——清单是小数据，没有草稿的必要，
   即时保存的手感更好，也不会有"忘了点保存"的坑。
   代价是**并发写入**：每个输入框的 onBlur 都是一次提交，所以必须串行化，
   否则连续编辑会互相抢 sha（详见 persist 的注释）。
   ------------------------------------------------------------------------- */

function ShelfPanel({
  token,
  onToast,
  openCoverSearch,
}: {
  token: string;
  onToast: (k: 'ok' | 'err', m: string) => void;
  openCoverSearch: (initialQuery: string, onPicked: (url: string) => void) => void;
}) {
  /**
   * 这里原本是**自动保存**：每个输入框的 onBlur 就提交一次。
   * 那个设计是错的，用户直接反馈了症状：
   *   「不能一起改，只能等一个生效了另一个才能改」
   * 连续编辑会触发多次并发写入、互相抢 sha，于是不断报 409；
   * 更糟的是它把"编辑"这件本该自由的事变成了要排队等待的操作。
   *
   * 现在改成**整份草稿 + 一个保存按钮**：
   *   · 所有改动只落在本地 draft，不碰网络
   *   · 按「保存并发布」才提交一次（只有一个在途请求，结构上不可能再抢 sha）
   *   · 与上次保存的内容逐字比较（JSON），有差异才允许提交
   *   · 离开页面/切标签页时若有未保存改动，提示一下，避免白改
   */
  const [baseline, setBaseline] = useState<Shelf>(EMPTY_SHELF);
  const [draft, setDraft] = useState<Shelf>(EMPTY_SHELF);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const shaRef = useRef<string | undefined>(undefined);
  const allowLeaveRef = useRef(false);

  const bodyOf = (s: Shelf) => `${JSON.stringify(s, null, 2)}\n`;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await readFile(SHELF_PATH, token);
    if (r.ok && r.data) {
      let next = EMPTY_SHELF;
      try {
        next = normalizeShelf(JSON.parse(r.data.text));
      } catch {
        onToast('err', 'shelf.json 解析失败，已用空清单打开（保存会覆盖它）');
      }
      setBaseline(next);
      setDraft(next);
      shaRef.current = r.data.sha;
    } else if (r.status === 404) {
      setBaseline(EMPTY_SHELF);
      setDraft(EMPTY_SHELF);
      shaRef.current = undefined;
    } else {
      onToast('err', `读取清单失败：${r.error}`);
    }
    setLoading(false);
  }, [token, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // 有未保存改动时，关页面/切走给一次拦截（浏览器只允许提示，不能自定义文案）
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirty || allowLeaveRef.current) return;
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  /** 提交：唯一会写仓库的地方。只有一次在途请求，所以不存在 sha 竞争 */
  const publish = async () => {
    if (!dirty) return;
    // 歌单链接在保存时统一提取成数字 ID；提取不到就直接拦住，避免把无效地址发布出去。
    const rawPlaylist = draft.neteasePlaylistId.trim();
    const playlistId = normalizeNeteasePlaylistId(rawPlaylist);
    if (rawPlaylist && !playlistId) {
      return onToast('err', '没有识别到网易云歌单 ID，请粘贴歌单链接或纯数字 ID。');
    }
    const rawApiBase = draft.musicApiBase.trim();
    const musicApiBase = normalizeMusicApiBase(rawApiBase);
    if (rawApiBase && !musicApiBase) {
      return onToast('err', 'Meting API 地址格式不对，请填写以 http:// 或 https:// 开头的完整地址。');
    }
    const next = { ...draft, neteasePlaylistId: playlistId, musicApiBase };
    setBusy('保存中…');
    let r = await writeFile(SHELF_PATH, bodyOf(next), 'shelf: 更新清单', token, shaRef.current);

    // 409＝手里的 sha 过期（比如上次在 GitHub 网页上改过）。重取一次再写。
    if (!r.ok && r.status === 409) {
      const fresh = await readFile(SHELF_PATH, token);
      if (fresh.ok && fresh.data?.sha) {
        shaRef.current = fresh.data.sha;
        r = await writeFile(SHELF_PATH, bodyOf(next), 'shelf: 更新清单', token, fresh.data.sha);
      }
    }

    if (!r.ok) {
      setBusy(null);
      return onToast('err', `保存失败：${r.error}`);
    }

    const after = await readFile(SHELF_PATH, token);
    if (after.ok && after.data?.sha) shaRef.current = after.data.sha;
    setBusy(null);
    allowLeaveRef.current = true;
    setDraft(next);
    setBaseline(next);
    onToast('ok', '已发布，站点约 1 分钟后更新');
  };

  /** 丢弃未保存改动，回到上次保存的状态 */
  const discard = () => {
    setDraft(baseline);
    onToast('ok', '已丢弃未保存的改动');
  };

  /**
   * 上传：图片/音频**立刻**进仓库（它们是独立文件，不冲突），
   * 但把地址填回表单后仍需按保存才会写进清单——这样"发布"这个动作只有一个。
   */
  const onUploadCover = async (i: number, file: File) => {
    setBusy('压缩并上传封面…');
    const r = await uploadCover(file, token, (p) => setBusy(`上传封面… ${p}%`), import.meta.env.BASE_URL);
    setBusy(null);
    if (!r.ok || !r.data) return onToast('err', `封面上传失败：${r.error}`);
    setDraft((d) => ({ ...d, anime: d.anime.map((a, j) => (j === i ? { ...a, cover: r.data!.url } : a)) }));
    onToast('ok', '封面已上传并填入新地址，记得按「保存并发布」写进清单');
  };

  /** 把当前行的外链封面（如 Bangumi 图床）读取并转存进仓库，避免外链日后失效。 */
  const onImportCover = async (i: number, url: string) => {
    if (!url.trim()) return onToast('err', '先把 Bangumi 封面链接填进「封面 URL」再点转存。');
    setBusy('读取远程封面…');
    const r = await importCoverFromUrl(url, token, (p) => setBusy(`转存封面… ${p}%`), import.meta.env.BASE_URL);
    setBusy(null);
    if (!r.ok || !r.data) return onToast('err', `转存失败：${r.error}`);
    setDraft((d) => ({ ...d, anime: d.anime.map((a, j) => (j === i ? { ...a, cover: r.data!.url } : a)) }));
    onToast('ok', '封面已转存进仓库，记得按「保存并发布」');
  };

  const setText = (
    patch: Partial<
      Pick<Shelf, 'animeTitle' | 'animeNote' | 'musicTitle' | 'musicNote' | 'neteasePlaylistId' | 'musicApiBase'>
    >,
  ) => setDraft((d) => ({ ...d, ...patch }));
  const patchAnime = (i: number, patch: Partial<ShelfItem>) =>
    setDraft((d) => ({ ...d, anime: d.anime.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));
  const addAnime = () => setDraft((d) => ({ ...d, anime: [...d.anime, { title: '新番剧', stars: 4 }] }));

  if (loading) return <p className="none">读取收藏清单…</p>;

  return (
    <section className="shelfpanel">
      <p className="mono shelfpanel-hint">
        清单放在仓库的 <code>{SHELF_PATH}</code>。这里改什么都只留在本地，按下面的「保存并发布」才提交（一次提交，约 1 分钟后站点更新）。
        番剧封面可以点「搜封面」用豆瓣搜索（国内直连、不依赖 Bangumi），也可以粘贴外链后点「转存网址」，或直接点「换封面」上传本地图片。
        封面会自动压缩成适合网页的尺寸，并用带内容指纹的新文件名写入 <code>public/images/covers/</code>，不会覆盖旧图或命中旧缓存。
      </p>

      {/* ── 番剧 ── */}
      <div className="shelfpanel-group">
        <div className="shelfpanel-head">
          <input
            className="mono titleinput"
            value={draft.animeTitle}
            onChange={(e) => setText({ animeTitle: e.target.value })}
          />
          <input
            className="mono noteinput"
            placeholder="一句说明（可留空）"
            value={draft.animeNote}
            onChange={(e) => setText({ animeNote: e.target.value })}
          />
          <button className="ghost" onClick={addAnime}>
            ＋ 加一部
          </button>
        </div>

        {draft.anime.map((a, i) => (
          <div className="shelfrow" key={`a${i}`}>
            <div className="shelfrow-cover">
              <CoverThumb src={a.cover} />
            </div>
            <div className="shelfrow-fields">
              <input value={a.title} placeholder="标题" onChange={(e) => patchAnime(i, { title: e.target.value })} />
              <input value={a.sub ?? ''} placeholder="年份 / 补充" onChange={(e) => patchAnime(i, { sub: e.target.value })} />
              <input value={a.cover ?? ''} placeholder="封面 URL（Bangumi / AniList，或已转存的站内地址）" onChange={(e) => patchAnime(i, { cover: e.target.value })} />
              <input value={a.note ?? ''} placeholder="短评（可留空）" onChange={(e) => patchAnime(i, { note: e.target.value })} />
            </div>
            <div className="shelfrow-side">
              <select value={a.stars ?? 0} onChange={(e) => patchAnime(i, { stars: Number(e.target.value) || undefined })}>
                <option value={0}>未评分</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>{'★'.repeat(n)}</option>
                ))}
              </select>
              <label className="ghost filebtn">
                换封面
                <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onUploadCover(i, f); e.target.value = ''; }} />
              </label>
              <button
                className="ghost"
                type="button"
                onClick={() =>
                  openCoverSearch(a.title, (url) =>
                    setDraft((d) => ({
                      ...d,
                      anime: d.anime.map((x, j) => (j === i ? { ...x, cover: url } : x)),
                    })),
                  )
                }
              >
                搜封面
              </button>
              <button className="ghost" type="button" disabled={!a.cover || !!busy} onClick={() => void onImportCover(i, a.cover ?? '')}>
                转存网址
              </button>
              <button className="ghost danger" onClick={() => setDraft((d) => ({ ...d, anime: d.anime.filter((_, j) => j !== i) }))}>
                删除
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* ── 音乐：只嵌网易云官方公开歌单 ── */}
      <div className="shelfpanel-group">
        <div className="shelfpanel-head">
          <input
            className="mono titleinput"
            value={draft.musicTitle}
            onChange={(e) => setText({ musicTitle: e.target.value })}
          />
          <input
            className="mono noteinput"
            placeholder="一句说明（可留空）"
            value={draft.musicNote}
            onChange={(e) => setText({ musicNote: e.target.value })}
          />
        </div>

        <p className="mono shelfpanel-warn">
          播放器只播放这一张网易云歌单，不再接受本地音频或任意歌曲上传。
          网易云官方外链（未填 API）只能播放公开且非会员的曲目；要播放会员歌曲，需要部署仓库里的
          <code>music-api</code>（Cookie 只放在服务端环境变量里，不进入仓库），再把 API 地址填到下面。
          “我喜欢的音乐”是登录保护歌单，请用你账号下可公开访问的歌单链接。
        </p>

        <label className="music-id-field">
          <span className="mono">网易云歌单 ID 或链接</span>
          <input
            className="music-id-input"
            value={draft.neteasePlaylistId}
            placeholder="https://music.163.com/#/playlist?id=17890836906"
            onChange={(e) => setText({ neteasePlaylistId: e.target.value })}
            spellCheck={false}
          />
        </label>
        <label className="music-id-field">
          <span className="mono">Meting API 地址（会员播放，可选）</span>
          <input
            className="music-id-input"
            value={draft.musicApiBase}
            placeholder="https://你的-meting-api.vercel.app/api/meting"
            onChange={(e) => setText({ musicApiBase: e.target.value })}
            spellCheck={false}
          />
        </label>
        <p className="mono shelfpanel-status">
          不填 API：使用网易云官方 iframe（会员曲目不可播）。
          填了 API：优先用 APlayer + 自建 Meting API；接口失败时自动回退官方 iframe。
          部署步骤见仓库 <code>music-api/README.md</code>。
        </p>
        {(() => {
          const id = normalizeNeteasePlaylistId(draft.neteasePlaylistId);
          if (id) {
            return (
              <p className="mono shelfpanel-status">
                已识别歌单 ID：{id} · 首页和右下角只播放这个歌单。
                <a href={`https://music.163.com/#/playlist?id=${id}`} target="_blank" rel="noopener noreferrer">
                  在网易云打开 ↗
                </a>
              </p>
            );
          }
          return draft.neteasePlaylistId.trim() ? (
            <p className="mono shelfpanel-status is-err">没有识别到歌单 ID，请粘贴包含 id= 数字的歌单链接。</p>
          ) : (
            <p className="mono shelfpanel-status">未绑定歌单时，首页不显示音乐分组，右下角也不显示播放器。</p>
          );
        })()}
      </div>

      {/* 保存条：挪到内容之后、并吸底，改完直接就能按到 */}
      <div className="shelfbar" data-dirty={dirty ? 'true' : 'false'}>
        <span className="mono shelfbar-state">
          {busy ? busy : dirty ? '有未保存的改动' : '已与仓库一致'}
        </span>
        <span className="shelfbar-actions">
          <button className="ghost" onClick={discard} disabled={!dirty || !!busy}>
            丢弃改动
          </button>
          <button className="primary" onClick={() => void publish()} disabled={!dirty || !!busy}>
            保存并发布
          </button>
        </span>
      </div>
    </section>
  );
}


function ViewsPanel({ posts, token }: { posts: TreeEntry[]; token: string }) {
  const [data, setData] = useState<Record<string, number | null>>({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (posts.length === 0) return;
    let alive = true;
    setLoading(true);
    const slugs = posts.map((p) => p.name.replace(/\.md$/, ''));
    Promise.all(
      slugs.map(async (s) => {
        try {
          const r = await fetch(`${COUNTER.endpoint}/get/${COUNTER.namespace}/${encodeURIComponent(s)}`);
          if (!r.ok) return [s, null] as const;
          const j = (await r.json()) as { value?: number };
          return [s, typeof j.value === 'number' ? j.value : null] as const;
        } catch {
          return [s, null] as const;
        }
      }),
    ).then((rows) => {
      if (!alive) return;
      setData(Object.fromEntries(rows));
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [posts, token]);

  const rows = posts
    .map((p) => ({ name: p.name.replace(/\.md$/, ''), views: data[p.name.replace(/\.md$/, '')] ?? null }))
    .sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
  const total = rows.reduce((s, r) => s + (r.views ?? 0), 0);

  return (
    <section className="views">
      <div className="views-head">
        <div className="stat">
          <span className="stat-label">合计阅读</span>
          <span className="stat-value">{loading ? '…' : total.toLocaleString('zh-CN')}</span>
        </div>
        <p className="mono views-note">
          计数源：{COUNTER.endpoint.replace('https://', '')} · 同一访客 24 小时只计一次
        </p>
      </div>
      <div className="list">
        {rows.map((r) => {
          const max = Math.max(1, ...rows.map((x) => x.views ?? 0));
          const pct = ((r.views ?? 0) / max) * 100;
          return (
            <div className="vrow" key={r.name}>
              <span className="vname mono">{r.name}</span>
              <span className="vbar">
                <i style={{ width: `${pct}%` }} />
              </span>
              <span className="vnum mono">{r.views === null ? '—' : r.views.toLocaleString('zh-CN')}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ── 样式（面板是独立的"工作台"，比博客正文更冷、更工具化）────────────────── */

/** 收藏行封面缩略图：地址失效时明确显示"加载失败"，而不是浏览器破图图标。 */
function CoverThumb({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  const url = resolveMediaUrl(src, import.meta.env.BASE_URL);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url) return <span className="mono cover-fail">无图</span>;
  if (failed) return <span className="mono cover-fail">加载失败</span>;
  return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

/** 豆瓣封面搜索弹窗：搜索 → 选中 → 通过代理取图 → 压缩上传到仓库 → 回填 URL。 */
function CoverSearchDialog({
  initialQuery,
  token,
  onClose,
  onPicked,
  onToast,
}: {
  initialQuery: string;
  token: string;
  onClose: () => void;
  onPicked: (url: string) => void;
  onToast: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<CoverResult[]>([]);
  const [source, setSource] = useState<CoverSource | null>(null);
  const [fallback, setFallback] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const runSearch = async (term = query) => {
    const q = term.trim();
    if (!q) return;
    setLoading(true);
    setError('');
    setSource(null);
    setFallback(false);
    try {
      const found = await searchCovers(q);
      setResults(found.items);
      setSource(found.source);
      setFallback(found.fallback);
      if (found.items.length === 0) setError('Bangumi 和豆瓣都没有找到条目，换个关键词试试。');
    } catch (err) {
      setResults([]);
      setError(err instanceof Error ? err.message : '封面搜索暂时不可用');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    if (initialQuery.trim()) void runSearch(initialQuery);
    return () => {
      document.body.style.overflow = prevOverflow;
    };
    // 只在打开弹窗时执行一次；后续搜索由表单/按钮触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = async (result: CoverResult) => {
    const key = result.id || result.image;
    if (uploading) return;
    setUploading(key);
    setError('');
    try {
      const file = await fetchCoverImageFile(result);
      const uploaded = await uploadCover(file, token, undefined, import.meta.env.BASE_URL);
      if (!uploaded.ok || !uploaded.data) throw new Error(uploaded.error || '上传失败');
      onPicked(uploaded.data.url);
      onToast('ok', `封面已转存：${result.title}（${source === 'bangumi' ? 'Bangumi' : '豆瓣'}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '封面转存失败';
      setError(msg);
      onToast('err', msg);
    } finally {
      setUploading(null);
    }
  };

  return (
    <div
      className="cover-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="搜索封面"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cover-dialog-card">
        <header className="cover-dialog-head">
          <div>
            <p className="mono cover-dialog-kicker">COVER SEARCH / BANGUMI · DOUBAN</p>
            <h3>搜索封面</h3>
          </div>
          <button className="ghost cover-dialog-close" type="button" onClick={onClose} aria-label="关闭封面搜索">
            ×
          </button>
        </header>
        <form
          className="cover-search-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
        >
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入番剧 / 电影 / 文章主题，例如：葬送的芙莉莲"
            spellCheck={false}
          />
          <button className="primary" type="submit" disabled={loading || !query.trim()}>
            {loading ? '搜索中…' : '搜索'}
          </button>
        </form>
        <p
          className="mono cover-dialog-hint"
          data-cover-source={source ?? 'auto'}
          data-cover-fallback={fallback ? 'true' : 'false'}
        >
          {source === 'bangumi' && '来源：Bangumi · 选中后自动压缩并转存到仓库'}
          {source === 'douban' &&
            (fallback
              ? '来源：豆瓣（Bangumi 搜索失败/无结果，已自动切换）'
              : '来源：豆瓣 · 选中后自动压缩并转存到仓库')}
          {!source && '来源：Bangumi 优先，失败自动转豆瓣 · 选中后压缩并转存到仓库'}
        </p>
        {error && <p className="cover-dialog-err">{error}</p>}
        <div className="cover-results">
          {results.map((result) => {
            const key = result.id || result.image;
            return (
              <button
                key={key}
                type="button"
                className="cover-result"
                disabled={!!uploading}
                onClick={() => void pick(result)}
                title={`使用《${result.title}》封面`}
              >
                <img src={coverThumbUrl(result)} alt={`${result.title} 封面`} />
                <span className="cover-result-title">{result.title}</span>
                <span className="mono cover-result-meta">
                  {[result.year, result.subtitle].filter(Boolean).join(' · ') || '—'}
                </span>
                {uploading === key && <span className="mono cover-result-busy">转存中…</span>}
              </button>
            );
          })}
          {!loading && results.length === 0 && !error && (
            <p className="mono cover-empty">输入番剧名或关键词，点「搜索」。</p>
          )}
        </div>
      </div>
    </div>
  );
}

function AdminStyles() {
  return (
    <style>{`
      .admin, .gate { display: grid; gap: 1.25rem; }

      .gate { max-width: 44rem; }
      .gate-title { font-size: var(--step-3); margin: 0; }
      .gate-lead { color: var(--ink-2); margin: 0; max-width: 46ch; }
      .gate-steps { color: var(--ink-2); display: grid; gap: .5rem; padding-left: 1.2rem; margin: 0; }
      .gate-steps code { font-family: var(--mono); font-size: .84em; background: var(--bg-soft); border: 1px solid var(--line); padding: .1em .35em; }
      .gate-steps a { border-bottom: 1px solid var(--accent); }
      .gate-row { display: flex; gap: .6rem; flex-wrap: wrap; }
      .gate-row input {
        flex: 1 1 22rem; font-family: var(--mono); font-size: .84rem;
        background: var(--bg-soft); border: 1px solid var(--line-2); color: var(--ink);
        padding: .7rem .9rem;
      }
      .gate-row input:focus { outline: none; border-color: var(--accent); }
      .gate-err { color: #ff8f7a; margin: 0; font-size: .88rem; }
      .gate-note { color: var(--ink-3); font-size: .82rem; margin: 0; }

      .bar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;
             border: 1px solid var(--line); padding: .6rem .8rem; background: var(--bg-soft); }
      .bar-left, .bar-right { display: flex; gap: .5rem; align-items: center; }
      .who { color: var(--ink-3); text-transform: none; letter-spacing: .04em; }
      .tabs { display: flex; gap: .25rem; }
      .tabs button, .bar button, .row-actions button, .body-tools button {
        font: inherit; font-size: .82rem; color: var(--ink-2); background: transparent;
        border: 1px solid transparent; padding: .4rem .75rem; cursor: pointer;
        transition: color var(--dur-1) var(--ease-out), background var(--dur-1) var(--ease-out), border-color var(--dur-1) var(--ease-out);
      }
      .tabs button:hover, .bar button:hover, .row-actions button:hover { color: var(--ink); border-color: var(--line-2); }
      .tabs button.on { color: var(--ink); background: var(--bg); border-color: var(--line-2); }
      .ghost { border: 1px solid var(--line-2) !important; }
      .primary { background: var(--accent) !important; color: #fff !important; border-color: var(--accent) !important; }
      .primary:disabled { opacity: .5; cursor: default; }
      .danger:hover { color: #ff8f7a !important; border-color: #ff8f7a !important; }

      .busy { color: var(--accent); }

      .draft-banner { display: flex; align-items: center; justify-content: space-between; gap: .75rem;
                      flex-wrap: wrap; padding: .6rem .8rem; border: 1px solid var(--accent);
                      background: color-mix(in srgb, var(--accent) 7%, var(--bg-soft));
                      color: var(--ink-2); font-size: .7rem; text-transform: none; letter-spacing: .02em; }
      .draft-banner-actions { display: flex; gap: .4rem; }
      .draft-banner-actions button { font: inherit; font-size: .76rem; color: var(--ink-2);
                                     background: transparent; padding: .35rem .7rem; cursor: pointer; }

      .list { border: 1px solid var(--line); }
      .row { display: flex; align-items: center; justify-content: space-between; gap: 1rem;
             padding: .7rem .9rem; border-bottom: 1px solid var(--line); }
      .row:last-child { border-bottom: 0; }
      .row-main { display: grid; gap: .15rem; min-width: 0; }
      .row-name { font-family: var(--serif); font-size: 1.02rem; }
      .row-path { color: var(--ink-3); text-transform: none; letter-spacing: .02em; font-size: .7rem;
                  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .row-actions { display: flex; gap: .25rem; flex: none; }
      .none { color: var(--ink-2); margin: 0; }

      .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: .9rem;
                border: 1px solid var(--line); padding: 1rem; background: var(--bg-soft); }
      .fields label { display: grid; gap: .35rem; }
      .fields label.wide { grid-column: 1 / -1; }
      .fields span { font-family: var(--mono); font-size: .68rem; letter-spacing: .08em;
                     text-transform: uppercase; color: var(--ink-3); }
      .fields input[type='text'], .fields input:not([type]), .fields input[type='date'] {
        font: inherit; font-size: .92rem; background: var(--bg); border: 1px solid var(--line-2);
        color: var(--ink); padding: .55rem .7rem;
      }
      .fields input:focus { outline: none; border-color: var(--accent); }
      .cover-row { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
      .cover-row input { flex: 1 1 13rem; min-width: 10rem; }
      .cover-row select { font: inherit; font-size: .82rem; background: var(--bg); color: var(--ink-2);
                          border: 1px solid var(--line-2); padding: .55rem .6rem; flex: 1 1 9rem; max-width: 14rem; }
      .cover-row .filebtn, .cover-row button { font: inherit; font-size: .78rem; color: var(--ink-2);
                                               padding: .45rem .7rem; background: transparent; cursor: pointer; }
      .check { grid-auto-flow: column; justify-content: start; align-items: center; gap: .5rem; }
      .check span { text-transform: none; letter-spacing: .02em; font-family: var(--sans); font-size: .86rem; color: var(--ink-2); }

      .body-head { display: flex; align-items: center; justify-content: space-between; gap: .6rem 1rem; flex-wrap: wrap; }
      .body-tools { display: flex; flex-wrap: wrap; gap: .4rem; }
      .draft-status { color: var(--ink-3); font-size: .62rem; text-transform: none; letter-spacing: .02em; }
      .draft-warning { grid-column: 1 / -1; margin: 0; padding: .45rem .6rem; color: var(--ink-2);
                       border-left: 2px solid var(--accent); background: color-mix(in srgb, var(--accent) 6%, var(--bg));
                       font-size: .66rem; text-transform: none; letter-spacing: .02em; }
      .md-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem;
                    padding: .45rem .55rem; border: 1px solid var(--line-2); border-bottom: 0;
                    background: var(--bg-soft); }
      .md-toolbar button { font: inherit; font-size: .68rem; color: var(--ink-2); background: transparent;
                           border: 1px solid transparent; padding: .32rem .55rem; cursor: pointer;
                           transition: color var(--dur-1) var(--ease-out), border-color var(--dur-1) var(--ease-out); }
      .md-toolbar button:hover { color: var(--ink); border-color: var(--line-2); }
      .body-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; align-items: start; }
      .body-grid.single { grid-template-columns: 1fr; }
      @media (max-width: 60rem) { .body-grid { grid-template-columns: 1fr; } }
      .body-grid textarea {
        font-family: var(--mono); font-size: .86rem; line-height: 1.75;
        background: var(--bg-soft); border: 1px solid var(--line-2); color: var(--ink);
        padding: 1rem; min-height: 32rem; resize: vertical;
      }
      .body-grid textarea:focus { outline: none; border-color: var(--accent); }
      .body-grid textarea.dragging { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--bg-soft)); }
      @media (max-width: 44rem) {
        .cover-results { grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr)); }
        .cover-search-row { flex-wrap: wrap; }
        .cover-search-row button { width: 100%; }
      }
      .preview { border: 1px solid var(--line); padding: 2.2rem 1.2rem 1rem; max-height: 32rem; overflow: auto; }
      .preview .prose { font-size: .95rem; }
      .preview h1 { font-size: 1.5rem; } .preview h2 { font-size: 1.25rem; margin-top: 1.4em; }
      .preview h3 { font-size: 1.1rem; margin-top: 1.2em; }
      .preview p { margin: 0 0 .9em; color: var(--ink-2); }
      .preview img { border: 1px solid var(--line); }
      .preview code { font-family: var(--mono); font-size: .84em; background: var(--bg-soft);
                      border: 1px solid var(--line); padding: .1em .3em; }
      .preview pre { background: var(--bg-soft); border: 1px solid var(--line); padding: .8rem; overflow: auto; }
      .preview blockquote { margin: 0 0 .9em; padding-left: .9rem; border-left: 2px solid var(--accent); color: var(--ink-2); }

      .imgpick { margin-top: 1rem; border-top: 1px solid var(--line); padding-top: .8rem; }
      .imgpick summary { cursor: pointer; color: var(--ink-3); }
      .imgpick-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(5rem, 1fr)); gap: .4rem; margin-top: .6rem; }
      .imgpick-grid button { padding: 0; border: 1px solid var(--line-2); background: none; cursor: pointer; overflow: hidden; }
      .imgpick-grid img { width: 100%; height: 3.5rem; object-fit: cover; display: block;
                          transition: transform var(--dur-2) var(--ease-out); }
      .imgpick-grid button:hover img { transform: scale(1.08); }

      /* ── 封面搜索弹窗 ───────────────────────────────────────────────────── */
      .cover-dialog { position: fixed; inset: 0; z-index: 220; display: grid; place-items: center;
                      padding: 1rem; background: rgba(0, 0, 0, .74); backdrop-filter: blur(6px); }
      .cover-dialog-card { width: min(58rem, 100%); max-height: min(86vh, 54rem); overflow: auto;
                           padding: 1rem 1.15rem 1.2rem; background: var(--bg);
                           border: 1px solid var(--line-2); box-shadow: 8px 8px 0 rgba(0, 0, 0, .45); }
      .cover-dialog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
      .cover-dialog-kicker { margin: 0 0 .25rem; color: var(--accent); font-size: .58rem; letter-spacing: .1em; }
      .cover-dialog-head h3 { margin: 0; font-family: var(--serif); font-size: var(--step-2); line-height: 1.1; }
      .cover-dialog-close { width: 2rem; height: 2rem; padding: 0 !important; font-size: 1.1rem !important; }
      .cover-search-row { display: flex; gap: .5rem; margin-top: .9rem; }
      .cover-search-row input { flex: 1; min-width: 0; font: inherit; background: var(--bg-soft);
                                border: 1px solid var(--line-2); color: var(--ink); padding: .6rem .8rem; }
      .cover-search-row input:focus { outline: none; border-color: var(--accent); }
      .cover-search-row button { font: inherit; font-size: .82rem; padding: .55rem 1rem; cursor: pointer; }
      .cover-search-row button:disabled { opacity: .5; cursor: default; }
      .cover-dialog-hint { margin: .55rem 0 0; color: var(--ink-3); font-size: .62rem;
                           text-transform: none; letter-spacing: .02em; }
      .cover-dialog-err { margin: .6rem 0 0; color: #ff8f7a; font-size: .78rem; }
      .cover-results { display: grid; grid-template-columns: repeat(auto-fill, minmax(8.2rem, 1fr));
                       gap: .8rem; margin-top: .9rem; }
      .cover-result { position: relative; display: flex; flex-direction: column; gap: .35rem;
                      padding: .35rem; text-align: left; background: transparent; color: var(--ink);
                      border: 1px solid var(--line); cursor: pointer; overflow: hidden;
                      transition: border-color var(--dur-1) var(--ease-out); }
      .cover-result:hover:not(:disabled) { border-color: var(--accent); }
      .cover-result:disabled { opacity: .62; cursor: wait; }
      .cover-result img { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; display: block;
                          background: var(--line); }
      .cover-result-title { font-size: .78rem; line-height: 1.4; overflow: hidden;
                            display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
      .cover-result-meta { color: var(--ink-3); font-size: .58rem; text-transform: none;
                           letter-spacing: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .cover-result-busy { position: absolute; left: 0; right: 0; bottom: 0; padding: .3rem;
                           background: color-mix(in srgb, var(--bg) 86%, transparent);
                           color: var(--accent); font-size: .6rem; text-align: center; text-transform: none; }
      .cover-empty { grid-column: 1 / -1; margin: 1rem 0; color: var(--ink-3); font-size: .72rem;
                     text-transform: none; letter-spacing: .02em; }

      /* ── 收藏清单面板 ─────────────────────────────────────────────────────
         一行一条，左侧封面缩略图、中间输入框、右侧操作。
         输入框用 onBlur 触发保存，所以视觉上要能看出"这是一行可编辑的数据"
         而不是一个表单——所以保持极简边框，焦点时才亮。 */
      .shelfpanel { display: grid; gap: 2.5rem; }

      /* 保存条：吸在视口底部，改完不用往上找按钮。
         有未保存改动时描边亮起 —— 这是"当前状态"里最重要的一条信息。 */
      .shelfbar { position: sticky; bottom: 0; display: flex; align-items: center;
                  justify-content: space-between; gap: 1rem; flex-wrap: wrap;
                  padding: .8rem 1rem;
                  background: color-mix(in srgb, var(--bg) 92%, transparent);
                  backdrop-filter: blur(10px);
                  border: 1px solid var(--line-2); }
      .shelfbar[data-dirty='true'] { border-color: var(--accent); }
      .shelfbar-state { color: var(--ink-3); text-transform: none; letter-spacing: .02em;
                        font-size: .72rem; margin: 0; }
      .shelfbar[data-dirty='true'] .shelfbar-state { color: var(--accent); }
      .shelfbar-actions { display: flex; gap: .5rem; margin-left: auto; }
      .shelfbar button[disabled] { opacity: .4; cursor: not-allowed; }
      .shelfpanel-hint { color: var(--ink-3); text-transform: none; letter-spacing: .02em;
                         font-size: .72rem; line-height: 1.8; margin: 0; }
      .shelfpanel-hint code { color: var(--accent); }
      .shelfpanel-warn { color: var(--ink-3); text-transform: none; letter-spacing: .02em;
                         font-size: .7rem; line-height: 1.7; margin: 0 0 .5rem;
                         border-left: 2px solid var(--accent); padding-left: .7rem; }
      .shelfpanel-group { display: grid; gap: .75rem; }
      .shelfpanel-head { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center;
                         border-bottom: 1px solid var(--line); padding-bottom: .75rem; }
      .shelfpanel-head .titleinput { flex: 0 1 12rem; font-family: var(--serif); font-size: 1.02rem; }
      .shelfpanel-head .noteinput { flex: 1 1 10rem; }

      .shelfrow { display: grid; grid-template-columns: 3.2rem minmax(0, 1fr) auto;
                  gap: .75rem; align-items: start; padding: .7rem 0;
                  border-bottom: 1px solid var(--line); }
      .shelfrow-cover { aspect-ratio: 2 / 3; border: 1px solid var(--line); overflow: hidden;
                        display: grid; place-items: center; background: var(--line);
                        color: var(--ink-3); font-size: .6rem; }
      .shelfrow-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .cover-fail { text-transform: none; letter-spacing: 0; font-size: .58rem; text-align: center; padding: .1rem; }
      .shelfrow-fields { display: grid; gap: .35rem; min-width: 0; }
      .music-id-field { display: grid; gap: .45rem; }
      .music-id-field > span { font-size: .68rem; }
      .music-id-input { font-family: var(--mono); font-size: .78rem; width: 100%;
                        background: var(--bg-soft); border: 1px solid var(--line-2); color: var(--ink);
                        padding: .7rem .8rem; }
      .music-id-input:focus { outline: none; border-color: var(--accent); }
      .shelfpanel-status { color: var(--ink-3); text-transform: none; letter-spacing: .02em;
                           font-size: .7rem; line-height: 1.7; margin: 0; }
      .shelfpanel-status a { color: var(--accent); border-bottom: 1px solid var(--accent); }
      .shelfpanel-status.is-err { color: #ff8f7a; }
      .shelfrow-side { display: flex; flex-direction: column; gap: .3rem; align-items: stretch; }
      .shelfrow-side select { font-family: var(--mono); font-size: .7rem; background: var(--bg);
                              color: var(--ink); border: 1px solid var(--line-2); padding: .3rem; }
      .filebtn { text-align: center; cursor: pointer; }
      .danger { color: #d9736a !important; }
      .danger:hover { color: #ff8b80 !important; }

      @media (max-width: 40rem) {
        .shelfrow { grid-template-columns: 2.6rem minmax(0, 1fr); }
        .shelfrow-side { grid-column: 1 / -1; flex-direction: row; flex-wrap: wrap; }
      }

      .views-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }      .views-note { color: var(--ink-3); text-transform: none; letter-spacing: .02em; margin: 0; }
      .stat { display: grid; gap: .3rem; }
      .stat-label { font-family: var(--mono); font-size: .68rem; letter-spacing: .08em;
                    text-transform: uppercase; color: var(--ink-3); }
      .stat-value { font-family: var(--serif); font-size: var(--step-2); line-height: 1; font-variant-numeric: tabular-nums; }
      .vrow { display: grid; grid-template-columns: minmax(0, 1fr) 8rem 4rem; align-items: center; gap: 1rem;
              padding: .6rem .9rem; border-bottom: 1px solid var(--line); }
      .vrow:last-child { border-bottom: 0; }
      .vname { color: var(--ink-2); text-transform: none; letter-spacing: .02em; font-size: .74rem;
               overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .vbar { height: 4px; background: var(--line); display: block; overflow: hidden; }
      .vbar i { display: block; height: 100%; background: var(--accent); width: 0;
                transition: width 700ms var(--ease-out); }
      .vnum { text-align: right; color: var(--ink-2); }

      .toast { position: fixed; left: 50%; bottom: 1.5rem; transform: translateX(-50%);
               padding: .65rem 1rem; font-size: .86rem; z-index: 260; border: 1px solid var(--line-2);
               background: var(--bg-soft); animation: toast-in 420ms var(--ease-out) both; }
      .toast.ok { border-color: var(--accent); }
      .toast.err { border-color: #ff8f7a; color: #ff8f7a; }
      @keyframes toast-in { from { opacity: 0; transform: translate(-50%, 12px); filter: blur(8px); } }
    `}</style>
  );
}
