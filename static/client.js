// WebSocket client for LiveMD
(function() {
    // --- Lazy enhancements: mermaid diagrams + KaTeX math ---
    // Both libraries are loaded from CDN only when their patterns are detected,
    // so the typical markdown-only use case stays free of extra weight.
    let mermaidPromise = null;
    function loadMermaid() {
        if (mermaidPromise) return mermaidPromise;
        mermaidPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js';
            s.onload = () => {
                window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
                resolve(window.mermaid);
            };
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return mermaidPromise;
    }

    let katexPromise = null;
    function loadKatex() {
        if (katexPromise) return katexPromise;
        katexPromise = new Promise((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css';
            document.head.appendChild(link);
            const s1 = document.createElement('script');
            s1.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js';
            s1.onload = () => {
                const s2 = document.createElement('script');
                s2.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js';
                s2.onload = () => resolve(window.renderMathInElement);
                s2.onerror = reject;
                document.head.appendChild(s2);
            };
            s1.onerror = reject;
            document.head.appendChild(s1);
        });
        return katexPromise;
    }

    function enhanceContent(root) {
        if (!root) return;
        // Mermaid: server emits <div class="mermaid">...</div>; reset processed
        // attributes so re-renders work after live updates.
        const mermaidNodes = root.querySelectorAll('.mermaid');
        if (mermaidNodes.length) {
            mermaidNodes.forEach(n => n.removeAttribute('data-processed'));
            loadMermaid().then(m => m.run({ nodes: mermaidNodes })).catch(() => {});
        }
        // Math: only load KaTeX if a $ appears in the content (cheap heuristic).
        if (root.textContent && root.textContent.indexOf('$') !== -1) {
            loadKatex().then(render => {
                render(root, {
                    delimiters: [
                        { left: '$$', right: '$$', display: true },
                        { left: '$',  right: '$',  display: false },
                        { left: '\\[', right: '\\]', display: true },
                        { left: '\\(', right: '\\)', display: false },
                    ],
                    throwOnError: false,
                });
            }).catch(() => {});
        }
    }

    // toggleChip makes a <button aria-pressed> behave like a checkbox to the
    // rest of this file: .checked reads and writes the pressed state, and a
    // click flips it and fires 'change'.
    function toggleChip(el) {
        Object.defineProperty(el, 'checked', {
            get() { return el.getAttribute('aria-pressed') === 'true'; },
            set(v) { el.setAttribute('aria-pressed', v ? 'true' : 'false'); },
        });
        el.addEventListener('click', () => {
            el.checked = !el.checked;
            el.dispatchEvent(new Event('change'));
        });
        return el;
    }

    const fileList = document.getElementById('file-list');
    const filterInput = document.getElementById('filter-input');
    const filterCount = document.getElementById('filter-count');
    const logList = document.getElementById('log-list');
    const changelogList = document.getElementById('changelog-list');
    const content = document.getElementById('content');
    const status = document.getElementById('status');
    const deletedBar = document.getElementById('deleted-bar');
    const removeDeletedBtn = document.getElementById('remove-deleted-btn');
    const clearBar = document.getElementById('clear-bar');
    const clearAllBtn = document.getElementById('clear-all-btn');
    const checkUpdateBtn = document.getElementById('check-update-btn');
    const updateStatusText = document.getElementById('update-status-text');
    const updatePanel = document.getElementById('update-panel');
    const updateVersion = document.getElementById('update-version');
    const updateCopyBtn = document.getElementById('update-copy-btn');
    const updateNotesBtn = document.getElementById('update-notes-btn');
    const updateLaterBtn = document.getElementById('update-later-btn');
    const versionLabel = document.getElementById('version-label');
    const deletedText = document.getElementById('deleted-text');
    const listSummary = document.getElementById('list-summary');
    const omnibox = document.getElementById('omnibox');
    const omniboxClear = document.getElementById('omnibox-clear');
    const omniboxTrackPath = document.getElementById('omnibox-track-path');
    const contentHeaderFilename = document.getElementById('content-header-filename');
    const contentHeaderPath = document.getElementById('content-header-path');
    const contentHeaderChanged = document.getElementById('content-header-changed');
    const trackBtn = document.getElementById('track-btn');
    const viewToggle = document.getElementById('view-toggle');
    const viewPreviewBtn = document.getElementById('view-preview-btn');
    const viewRawBtn = document.getElementById('view-raw-btn');
    const widthToggle = document.getElementById('width-toggle');
    const widthNormalBtn = document.getElementById('width-normal-btn');
    const widthWideBtn = document.getElementById('width-wide-btn');
    const addPathBtn = document.getElementById('add-path-btn');
    const optGitignore = toggleChip(document.getElementById('opt-gitignore'));
    const optDocsOnly = toggleChip(document.getElementById('opt-docs-only'));
    const addPathError = document.getElementById('add-path-error');
    const copyBtn = document.getElementById('copy-btn');
    const readonlyLock = document.getElementById('readonly-lock');
    const contentSubheader = document.getElementById('content-subheader');
    const lineInfo = document.getElementById('line-info');
    const inboxList = document.getElementById('inbox-list');
    const inboxCount = document.getElementById('inbox-count');
    const inboxPathBtn = document.getElementById('inbox-path');
    const inboxSortSelect = document.getElementById('inbox-sort');
    const sidebarToggle = document.getElementById('sidebar-toggle');
    const confirmDialog = document.getElementById('confirm-dialog');
    const confirmTitle = document.getElementById('confirm-title');
    const confirmBody = document.getElementById('confirm-body');
    const confirmOk = document.getElementById('confirm-ok');
    const confirmCancel = document.getElementById('confirm-cancel');

    let ws;
    let reconnectDelay = 1000;
    const maxReconnectDelay = 10000;

    let files = [];
    let folders = []; // followed folders (walked again on Refresh)
    // The inbox: one folder the daemon watches, listed in its own tab. Its
    // files are not tracked files — they never appear in the Files tree, and
    // removing one moves it to the OS trash.
    let inboxFiles = [];
    let inboxDir = '';
    let inboxNote = null; // { text, timer } — outcome of the last trash
    let logs = [];
    let activeFile = null;
    // The untracked file currently on screen, if any: reached by following a
    // markdown link to a neighbour, rendered without joining the watch list.
    // At most one at a time — it exists only as long as it is being viewed.
    let ephemeral = null;

    function findFollowedFolder(path) {
        // case-insensitive on Windows; assume server already normalized
        return folders.find(f => f.path.toLowerCase() === path.toLowerCase());
    }
    let collapsedFolders = new Set();
    // The sidebar filter: whitespace-separated terms, all of which must appear
    // in a file's path below the tree root. filterCursor indexes the matching
    // rows in tree order — the one Enter opens.
    let filterTerms = [];
    let filterCursor = 0;
    // Outcome of the most recent folder refresh: { path, text, busy, timer }.
    let refreshNote = null;
    let changelogLoaded = false;

    // --- Deep links: the address bar *is* the file's path, so
    // http://localhost:3000/home/me/notes.md is equally what you get after
    // clicking a link and what you can paste in from a terminal. ?file= is
    // still honoured for links saved before the switch. ---
    const winPathRe = /^[A-Za-z]:[\\/]/;

    // pathsEqual mirrors the daemon's comparison: separators normalized, and
    // case ignored on Windows only — two files on Linux may differ by case
    // alone.
    function pathsEqual(a, b) {
        if (!a || !b) return a === b;
        let na = a.replace(/\\/g, '/');
        let nb = b.replace(/\\/g, '/');
        if (winPathRe.test(a) || winPathRe.test(b)) {
            na = na.toLowerCase();
            nb = nb.toLowerCase();
        }
        return na === nb;
    }

    // encodeSegment escapes one path segment, then puts back the characters a
    // URL path may legally carry — chiefly the colon, so a Windows drive stays
    // readable as /C:/Users/... rather than /C%3A/Users/...
    function encodeSegment(seg) {
        return encodeURIComponent(seg).replace(/%(3A|40|26|3D|2B|24|2C)/gi, m => decodeURIComponent(m));
    }

    function pathToUrl(path, hash) {
        if (!path) return '/';
        let slashed = path.replace(/\\/g, '/');
        if (slashed[0] !== '/') slashed = '/' + slashed; // C:/Users/… → /C:/Users/…
        let url = slashed.split('/').map(encodeSegment).join('/');
        if (hasTwoViews(path) && viewMode(path) === 'raw') url += '?view=raw';
        // Keep the heading a link aimed at, so copying the URL copies the spot.
        if (hash) url += '#' + encodeURIComponent(hash);
        return url;
    }

    function urlToPath(pathname) {
        let p = pathname;
        try {
            p = decodeURIComponent(pathname);
        } catch (e) {
            /* hand-typed URL with a stray % — take it literally */
        }
        if (!p || p === '/') return null;
        if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1); // drop the URL's leading slash
        return p;
    }

    const initialParams = new URLSearchParams(location.search);
    let pendingUrlFile = initialParams.get('file') || urlToPath(location.pathname);
    const pendingUrlView = initialParams.get('view');
    // Consumed by the next render, so /doc.md#install lands on the heading.
    let pendingHash = location.hash ? location.hash.slice(1) : '';
    // True while a URL-supplied path is still being resolved, so the default
    // "select the first file" never races ahead of it.
    let urlResolving = false;
    // Whether the pending selection completes a navigation the reader started
    // (tracking a file from a link) or just restores the URL this page loaded
    // with. The first earns a history entry; the second would duplicate one.
    let pendingUrlPush = false;
    // Set while the content area shows something other than a file — an error,
    // the welcome screen — so a metadata broadcast doesn't quietly paint the
    // previous document back over it.
    let contentOverride = false;

    // syncUrl mirrors the selected file in the address bar. Navigation pushes a
    // history entry so Back returns to the previous document; a change to the
    // same file (the Preview/Raw toggle) replaces it, or Back would walk
    // backwards through view flips instead of through documents.
    function syncUrl(path, push, hash) {
        const url = pathToUrl(path, hash);
        if (push && url !== location.pathname + location.search) {
            history.pushState({ path: path }, '', url);
        } else {
            history.replaceState({ path: path }, '', url);
        }
    }

    // Back, Forward, and the mouse's side buttons all land here. The URL is the
    // source of truth: re-open whatever file it names, without pushing again.
    window.addEventListener('popstate', () => {
        const params = new URLSearchParams(location.search);
        const path = urlToPath(location.pathname) || params.get('file');
        if (!path) {
            activeFile = null;
            ephemeral = null;
            showWelcome();
            renderFileList();
            return;
        }
        if (params.get('view') === 'raw') {
            viewModes[path] = 'raw';
        } else {
            delete viewModes[path];
        }
        saveViewModes();
        openPath(path, { push: false, hash: location.hash.slice(1) });
    });

    function showOpenError(path, msg) {
        contentOverride = true;
        setViewKind('document');
        content.innerHTML = `
            <div class="welcome">
                <h1 class="has-text-danger">Cannot open file</h1>
                <p><code>${escapeHtml(path)}</code></p>
                <p>${escapeHtml(msg)}</p>
            </div>
        `;
        updateContentHeader(null);
    }

    function showWelcome() {
        contentOverride = true;
        setViewKind('document');
        content.innerHTML = `
            <div class="welcome">
                <h1>Nothing open yet</h1>
                <p>Pick a file in the sidebar, or bring one in:</p>
                <ul class="welcome-steps">
                    <li>Paste a file or folder path into the box at the top of the sidebar.</li>
                    <li>From a terminal: <code>livemd add README.md</code>, or <code>livemd add ./docs -r</code> for a folder.</li>
                    <li>Drop files into the inbox folder — <code>livemd inbox</code> prints where it is — and they show up in the Inbox tab.</li>
                </ul>
                <p class="welcome-hint">Whatever you open reloads as the file changes on disk.</p>
            </div>
        `;
        document.title = 'LiveMD';
        updateContentHeader(null);
    }

    // showOutsideRoots is the answer to a link that points somewhere livemd
    // will not read on its own. Tracking it is a deliberate act, so it gets a
    // button rather than happening behind the reader's back.
    function showOutsideRoots(path) {
        contentOverride = true;
        setViewKind('document');
        content.innerHTML = `
            <div class="welcome">
                <h1 class="has-text-danger">Outside the tracked paths</h1>
                <p><code>${escapeHtml(path)}</code></p>
                <p>Links open files inside a folder you follow, or beside a file you track.
                   This one is somewhere else.</p>
                <p><button class="button" id="track-anyway-btn">Track this file</button></p>
            </div>
        `;
        updateContentHeader(null);
        const btn = document.getElementById('track-anyway-btn');
        if (btn) btn.addEventListener('click', () => trackPath(path));
    }

    // trackPath promotes a path into the watch list — the one action that grows
    // it — and selects the file once the server broadcasts it back.
    function trackPath(path) {
        addPath(path).then(res => {
            if (!res.ok) {
                showOpenError(path, res.msg || 'Could not track this path.');
                return;
            }
            if (!res.folder) {
                pendingUrlPush = true;
                selectOnceTracked(path);
            }
        });
    }

    // selectOnceTracked opens a path the page just asked the daemon to track.
    // Usually the next file-list broadcast brings it, but the daemon sends
    // that broadcast before it answers the add request, so the list can
    // already hold the file by the time this runs. Waiting for another
    // broadcast then waits forever, leaving the page on the welcome screen.
    function selectOnceTracked(path) {
        pendingUrlFile = path;
        resolvePendingUrlFile.tried = false;
        if (files.some(f => pathsEqual(f.path, path) && !f.deleted)) resolvePendingUrlFile();
    }

    // fileFor resolves a path to something renderable: a tracked file, or the
    // untracked neighbour currently on screen.
    function fileFor(path) {
        const tracked = files.find(f => pathsEqual(f.path, path));
        if (tracked) return tracked;
        const dropped = inboxFileFor(path);
        if (dropped) return dropped;
        if (ephemeral && pathsEqual(ephemeral.path, path)) return ephemeral;
        return null;
    }

    function baseName(path) {
        return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
    }

    // Tracked paths arrive in the server's own form — C:\Users\… on Windows —
    // so the sidebar tree splits on either separator and rejoins with the one
    // the path already uses. Rejoining keeps folder paths identical to what
    // the server sent, which matters: they go back to it on Refresh and Remove.
    function splitPath(path) {
        return path.split(/[\\/]/);
    }

    function pathSep(path) {
        return path.includes('\\') ? '\\' : '/';
    }

    // openPath is the single way a file reaches the screen, whoever asked — the
    // sidebar, a markdown link, a pasted URL, Back. A tracked file is shown
    // straight away; anything else is offered to the server first, which
    // renders it only if it sits inside a tracked root. That is what lets a
    // link to a sibling document work without the watch list quietly growing.
    // opts.onMissing overrides the refusal message (the URL bar uses it to fall
    // back to tracking, since typing a path is itself a request to open it).
    function openPath(path, opts) {
        opts = opts || {};
        const tracked = files.find(f => pathsEqual(f.path, path)) || inboxFileFor(path);
        if (tracked) {
            selectFile(tracked.path, opts);
            return;
        }

        const mode = effectiveMode(path);
        const url = '/api/render?path=' + encodeURIComponent(path) + (mode === 'raw' ? '&mode=raw' : '');
        urlResolving = true;
        fetch(url)
            .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
            .then(d => {
                urlResolving = false;
                const actual = d.path || path;
                // The render is already in hand — seed the cache so selectFile
                // shows it without a second round trip.
                cachePut(cacheKey(actual, mode), { html: d.html, view: d.view });
                ephemeral = { path: actual, name: baseName(actual), untracked: true, readOnly: !!d.readOnly };
                selectFile(actual, opts);
            })
            .catch(() => {
                if (!opts.onMissing) {
                    urlResolving = false;
                    showOutsideRoots(path);
                    return;
                }
                // Stay "resolving" until the fallback settles, so the default
                // first-file selection doesn't slip in and steal the view.
                const done = opts.onMissing();
                if (done && done.then) done.then(clear, clear);
                else clear();
                function clear() { urlResolving = false; }
            });
    }

    // --- View options under the filter. Like the filter they narrow the tree
    // without touching the watch list, and they are remembered for the app as
    // a whole: someone reading notes wants the same view next time. Respect
    // .gitignore also decides whether a newly followed folder picks up ignored
    // files, so that turning it off has something to show. ---
    const VIEW_OPTIONS_STORE_KEY = 'livemd:viewOptions';
    const DOC_FILE = /\.(md|markdown|txt)$/i;

    // The server marks files git ignores in every file list it sends.
    function passesViewOptions(f) {
        if (optGitignore.checked && f.ignored) return false;
        if (optDocsOnly.checked && !DOC_FILE.test(f.path)) return false;
        return true;
    }

    try {
        const saved = JSON.parse(localStorage.getItem(VIEW_OPTIONS_STORE_KEY) || '{}') || {};
        if (typeof saved.gitignore === 'boolean') optGitignore.checked = saved.gitignore;
        if (typeof saved.docsOnly === 'boolean') optDocsOnly.checked = saved.docsOnly;
    } catch (e) {
        /* unreadable or unavailable — keep the defaults in the markup */
    }

    function saveViewOptions() {
        try {
            localStorage.setItem(VIEW_OPTIONS_STORE_KEY, JSON.stringify({
                gitignore: optGitignore.checked,
                docsOnly: optDocsOnly.checked,
            }));
        } catch (e) {
            /* private mode / quota — the options still apply this session */
        }
    }

    [optGitignore, optDocsOnly].forEach(el => el.addEventListener('change', () => {
        saveViewOptions();
        renderFileList();
    }));

    // folderOptionsNote describes how a followed folder was set up, for its
    // tooltip — otherwise a folder missing its .go files looks broken.
    function folderOptionsNote(folder) {
        const notes = [];
        if (folder.extensions && folder.extensions.length) notes.push('Only ' + folder.extensions.join(' '));
        if (folder.noGitignore) notes.push('Includes gitignored files');
        return notes.length ? '\n' + notes.join(' · ') : '';
    }

    // addPath tracks a file via the API; if the path turns out to be a
    // directory, falls back to following it as a folder.
    function addPath(path) {
        return fetch('/api/watch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path, active: true }),
        }).then(r => {
            if (r.ok) return { ok: true };
            return r.text().then(msg => {
                if (msg.indexOf('is a directory') !== -1) {
                    // Recursive, like `livemd add <folder> -r`: without it a
                    // refresh never reaches files in subfolders. The option is
                    // saved with the folder, so Refresh and a restart walk it
                    // the same way.
                    const folder = { path: path, recursive: true };
                    if (!optGitignore.checked) folder.noGitignore = true;
                    return fetch('/api/folders', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(folder),
                    }).then(fr => fr.ok ? { ok: true, folder: true } : fr.text().then(fm => ({ ok: false, msg: fm })));
                }
                return { ok: false, msg: msg };
            });
        }).catch(err => ({ ok: false, msg: String(err) }));
    }

    // applyPendingView lets a ?view= in the link win over the remembered
    // preference for that file.
    function applyPendingView(path) {
        if (pendingUrlView !== 'raw' && pendingUrlView !== 'preview') return;
        if (pendingUrlView === 'raw') {
            viewModes[path] = 'raw';
        } else {
            delete viewModes[path];
        }
        saveViewModes();
    }

    // resolvePendingUrlFile is called on every files broadcast until the
    // deep-linked file is on screen or opening it failed. Returns true while
    // it is still working, so the default first-file selection stays out of
    // the way.
    function resolvePendingUrlFile() {
        if (!pendingUrlFile) return urlResolving;

        const match = files.find(f => pathsEqual(f.path, pendingUrlFile) && !f.deleted);
        if (match) {
            pendingUrlFile = null;
            applyPendingView(match.path);
            const push = pendingUrlPush;
            pendingUrlPush = false;
            selectFile(match.path, { push: push, hash: pendingHash });
            pendingHash = '';
            return true;
        }

        if (!resolvePendingUrlFile.tried) {
            resolvePendingUrlFile.tried = true;
            const target = pendingUrlFile;
            pendingUrlFile = null;
            applyPendingView(target);
            const hash = pendingHash;
            pendingHash = '';
            // A path typed or pasted into the address bar is a request to open
            // that path, so when it falls outside every tracked root this does
            // what the Add box would: tracks the file, or follows it if it
            // turns out to be a directory. Clicking a link never does this —
            // reading a document is not consent to grow the watch list.
            openPath(target, {
                push: false,
                hash: hash,
                onMissing: () => addPath(target).then(res => {
                    if (!res.ok) {
                        showOpenError(target, res.msg || 'Could not open this path.');
                        return;
                    }
                    // A file comes back through the branch above once the
                    // server broadcasts it. A directory has nothing to select,
                    // so the default first-file pick takes over.
                    if (!res.folder) selectOnceTracked(target);
                }),
            });
        }
        return true;
    }

    function showAddPathError(msg) {
        addPathError.textContent = msg;
        addPathError.classList.remove('is-hidden');
    }

    // --- The omnibox: one field that filters the tree, and tracks a path when
    // what is in it is plainly one. Only absolute paths count — /…, ~/…, C:\…,
    // \\server\… — because a relative path means nothing to the daemon, and
    // "src/http" has to stay a filter. ---
    const absPathRe = /^(\/|~([\\/]|$)|[A-Za-z]:[\\/]|\\\\)/;

    function looksLikePath(v) {
        return absPathRe.test(v);
    }

    function updateOmnibox() {
        const value = filterInput.value.trim();
        const isPath = looksLikePath(value);
        omnibox.classList.toggle('is-path', isPath);
        omnibox.classList.toggle('has-value', filterInput.value !== '');
        addPathBtn.classList.toggle('is-hidden', !isPath);
        if (isPath) omniboxTrackPath.innerHTML = '<bdi>' + escapeHtml(value) + '</bdi>';
        addPathError.classList.add('is-hidden');
        // A path is not a filter: matching it against the tree would only
        // ever say "no files match".
        setFilter(isPath ? '' : filterInput.value);
    }

    function clearOmnibox() {
        filterInput.value = '';
        updateOmnibox();
    }

    function submitAddPath() {
        const path = filterInput.value.trim();
        if (!looksLikePath(path)) return;
        addPathError.classList.add('is-hidden');
        addPathBtn.disabled = true;
        addPath(path).then(res => {
            addPathBtn.disabled = false;
            if (res.ok) {
                clearOmnibox();
                if (!res.folder && !pendingUrlFile) selectOnceTracked(path);
            } else {
                showAddPathError(res.msg || 'Could not track this path.');
            }
        });
    }

    addPathBtn.addEventListener('click', submitAddPath);
    omniboxClear.addEventListener('click', e => {
        e.preventDefault(); // inside the <label>: don't bounce focus around
        clearOmnibox();
        filterInput.focus();
    });

    // Tab switching. Files and Inbox are where you work, so the one you were
    // in is remembered; Logs and Changelog are a look and back.
    const TAB_STORE_KEY = 'livemd:tab';
    function showTab(name) {
        const li = document.querySelector('.sidebar-tabs li[data-tab="' + name + '"]');
        if (!li) return;
        document.querySelectorAll('.sidebar-tabs li').forEach(l => l.classList.remove('is-active'));
        document.querySelectorAll('.tab-content').forEach(t => t.classList.add('is-hidden'));
        li.classList.add('is-active');
        document.getElementById(name + '-tab').classList.remove('is-hidden');
        if (name === 'changelog') loadChangelog();
        if (name === 'files' || name === 'inbox') {
            try { localStorage.setItem(TAB_STORE_KEY, name); } catch (e) { /* session only */ }
        }
    }
    document.querySelectorAll('.sidebar-tabs li').forEach(li => {
        li.addEventListener('click', () => showTab(li.dataset.tab));
    });
    try {
        if (localStorage.getItem(TAB_STORE_KEY) === 'inbox') showTab('inbox');
    } catch (e) {
        /* unavailable — Files it is */
    }

    // Remove all deleted files button
    removeDeletedBtn.addEventListener('click', () => {
        fetch('/api/files/remove-deleted', { method: 'POST' }).catch(err => {
            console.error('Failed to remove deleted files:', err);
        });
    });

    // Clear the whole watch list. The dialog says exactly what goes — and that
    // nothing on disk does — which a two-click arm could never tell you.
    clearAllBtn.addEventListener('click', () => {
        const what = [plural(files.length, 'file'), folders.length ? plural(folders.length, 'followed folder') : '']
            .filter(Boolean).join(' and ');
        confirmAction({
            title: 'Clear the watch list?',
            body: 'Stops tracking ' + what + '. Nothing is deleted from disk; add them back any time.',
            ok: 'Clear list',
        }).then(yes => {
            if (!yes) return;
            fetch('/api/clear', { method: 'POST' }).catch(err => {
                console.error('Failed to clear watch list:', err);
            });
        });
    });

    function plural(n, noun) {
        return n + ' ' + noun + (n === 1 ? '' : 's');
    }

    // --- Version and updates. The status is a button that is also the
    // answer: "Up to date", "Update available", "Couldn't check". It never
    // opens anything on its own — the panel appears only when asked, because
    // nothing in the chrome should move while you read. ---
    let updateInfo = null;
    let updateDismissed = false;

    // Only news gets words: an available update, or a check that failed.
    // Up to date shows as the version alone, which links to it on GitHub.
    const REPO_URL = 'https://github.com/erkantaylan/livemd';

    function setUpdateStatus(state, text, title) {
        checkUpdateBtn.dataset.state = state;
        updateStatusText.textContent = text;
        checkUpdateBtn.title = title;
        checkUpdateBtn.classList.toggle('is-hidden', state !== 'available' && state !== 'error');
    }

    // A release build links to its release page. A dev build (v2.4.1-3-g…,
    // or "dev") has no release of its own, so it links to the repository.
    function setVersion(version, note) {
        const isRelease = /^v\d+\.\d+\.\d+$/.test(version);
        versionLabel.textContent = version;
        versionLabel.href = isRelease ? REPO_URL + '/releases/tag/' + encodeURIComponent(version) : REPO_URL;
        versionLabel.title = (isRelease ? 'Release notes for ' + version : 'livemd on GitHub — ' + version + ' is a development build') +
            (note ? '\n' + note : '');
    }

    checkUpdateBtn.addEventListener('click', () => {
        if (checkUpdateBtn.dataset.state === 'available') {
            updatePanel.classList.toggle('is-hidden');
            return;
        }
        checkForUpdates();
    });


    updateCopyBtn.addEventListener('click', () => {
        copyText('livemd install').then(() => {
            updateCopyBtn.textContent = 'Copied';
            setTimeout(() => { updateCopyBtn.textContent = 'Copy'; }, 1500);
        }).catch(() => {});
    });
    updateNotesBtn.addEventListener('click', () => {
        setSidebarCollapsed(false);
        showTab('changelog');
    });
    updateLaterBtn.addEventListener('click', () => {
        updateDismissed = true;
        updatePanel.classList.add('is-hidden');
    });

    function checkForUpdates() {
        if (checkUpdateBtn.dataset.state === 'checking' && updateInfo) return;
        setUpdateStatus('checking', 'Checking…', 'Asking GitHub for the latest release');
        fetch('/api/version')
            .then(r => r.json())
            .then(info => {
                updateInfo = info;
                const when = 'Checked ' + new Date(info.checkedAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                setVersion(info.current, info.error ? '' : (info.updateAvailable ? info.latest + ' is available' : 'Up to date — ' + when.toLowerCase()));
                if (info.error) {
                    setUpdateStatus('error', 'Couldn’t check', when + ' — GitHub did not answer. Click to try again.');
                } else if (info.updateAvailable) {
                    updateVersion.textContent = info.latest;
                    setUpdateStatus('available', info.latest + ' available', when + ' — click for how to update');
                } else {
                    updatePanel.classList.add('is-hidden');
                    setUpdateStatus('current', '', '');
                }
            })
            .catch(err => {
                console.error('Failed to check for updates:', err);
                setUpdateStatus('error', 'Couldn’t check', 'The daemon did not answer. Click to try again.');
            });
    }

    // Release notes are markdown. The daemon renders them (goldmark, raw HTML
    // escaped) and sends bodyHtml; if that is missing — an older daemon, or a
    // body goldmark choked on — fall back to the plain text rather than an
    // empty entry.
    function releaseBody(r) {
        if (r.bodyHtml) {
            return '<div class="changelog-body">' + r.bodyHtml + '</div>';
        }
        if (r.body) {
            return '<div class="changelog-body is-plain">' + escapeHtml(r.body) + '</div>';
        }
        return '';
    }

    function loadChangelog() {
        if (changelogLoaded) return;
        changelogList.innerHTML = '<div class="empty-state"><p>Loading changelog...</p></div>';

        fetch('/api/releases')
            .then(r => r.json())
            .then(releases => {
                changelogLoaded = true;
                if (!releases || releases.length === 0) {
                    changelogList.innerHTML = '<div class="empty-state"><p>No releases found</p></div>';
                    return;
                }
                changelogList.innerHTML = releases.map(r => {
                    const date = r.published_at ? new Date(r.published_at).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
                    const title = r.name || r.tag_name;
                    return `
                        <div class="changelog-entry">
                            <div class="changelog-tag"><a href="${escapeHtml(r.html_url)}" target="_blank">${escapeHtml(title)}</a></div>
                            <div class="changelog-date">${escapeHtml(r.tag_name)} &middot; ${date}</div>
                            ${releaseBody(r)}
                        </div>
                    `;
                }).join('');
            })
            .catch(err => {
                console.error('Failed to load changelog:', err);
                changelogList.innerHTML = '<div class="empty-state"><p>Failed to load changelog</p></div>';
            });
    }

    // File extension to Devicon class mapping
    const extIconMap = {
        '.go': 'devicon-go-original-wordmark colored',
        '.js': 'devicon-javascript-plain colored',
        '.ts': 'devicon-typescript-plain colored',
        '.jsx': 'devicon-react-original colored',
        '.tsx': 'devicon-react-original colored',
        '.py': 'devicon-python-plain colored',
        '.rb': 'devicon-ruby-plain colored',
        '.rs': 'devicon-rust-original',
        '.java': 'devicon-java-plain colored',
        '.cs': 'devicon-csharp-plain colored',
        '.html': 'devicon-html5-plain colored',
        '.htm': 'devicon-html5-plain colored',
        '.css': 'devicon-css3-plain colored',
        '.json': 'devicon-json-plain colored',
        '.yaml': 'devicon-yaml-plain colored',
        '.yml': 'devicon-yaml-plain colored',
        '.xml': 'devicon-xml-plain colored',
        '.svg': 'devicon-xml-plain colored',
        '.md': 'devicon-markdown-original',
        '.markdown': 'devicon-markdown-original',
        '.sh': 'devicon-bash-plain',
        '.bash': 'devicon-bash-plain',
        '.docker': 'devicon-docker-plain colored',
        '.dockerfile': 'devicon-docker-plain colored',
        '.swift': 'devicon-swift-plain colored',
        '.kt': 'devicon-kotlin-plain colored',
        '.dart': 'devicon-dart-plain colored',
        '.php': 'devicon-php-plain colored',
        '.lua': 'devicon-lua-plain colored',
        '.c': 'devicon-c-plain colored',
        '.h': 'devicon-c-plain colored',
        '.cpp': 'devicon-cplusplus-plain colored',
        '.hpp': 'devicon-cplusplus-plain colored',
        '.scala': 'devicon-scala-plain colored',
        '.ex': 'devicon-elixir-plain colored',
        '.exs': 'devicon-elixir-plain colored',
        '.erl': 'devicon-erlang-plain colored',
        '.hs': 'devicon-haskell-plain colored',
        '.toml': 'devicon-tomcat-line colored',
        '.vue': 'devicon-vuejs-plain colored',
        '.svelte': 'devicon-svelte-plain colored',
        '.tf': 'devicon-terraform-plain colored',
        '.sql': 'devicon-azuresqldatabase-plain colored',
        '.r': 'devicon-r-plain colored',
        '.razor': 'devicon-dotnetcore-plain colored',
    };

    const filenameIconMap = {
        'makefile': 'devicon-cmake-plain colored',
        'dockerfile': 'devicon-docker-plain colored',
        'go.mod': 'devicon-go-original-wordmark colored',
        'go.sum': 'devicon-go-original-wordmark colored',
        'package.json': 'devicon-nodejs-plain colored',
        'tsconfig.json': 'devicon-typescript-plain colored',
        '.gitignore': 'devicon-git-plain colored',
    };

    function getFileIconClass(filename) {
        const lower = filename.toLowerCase();
        if (filenameIconMap[lower]) return filenameIconMap[lower];
        const dot = lower.lastIndexOf('.');
        if (dot >= 0) {
            const ext = lower.slice(dot);
            if (extIconMap[ext]) return extIconMap[ext];
        }
        return '';
    }

    // relativeTime says how long ago something happened the way a person
    // would — "just now", "4 min ago", "yesterday 14:05" — with the exact time
    // left to a tooltip. Anything older than a week gets a plain date.
    function relativeTime(isoString) {
        const date = new Date(isoString);
        const secs = (Date.now() - date.getTime()) / 1000;
        const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        if (secs < 45) return 'just now';
        if (secs < 3600) return Math.max(1, Math.round(secs / 60)) + ' min ago';
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        if (date >= startOfToday) return 'today ' + clock;
        const startOfYesterday = new Date(startOfToday.getTime() - 86400000);
        if (date >= startOfYesterday) return 'yesterday ' + clock;
        if (secs < 7 * 86400) return date.toLocaleDateString([], { weekday: 'long' }) + ' ' + clock;
        return date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function humanSize(n) {
        if (n < 1024) return n + ' B';
        const units = ['KB', 'MB', 'GB', 'TB'];
        let v = n / 1024;
        let i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
        return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ' + units[i];
    }

    function findCommonPrefix(paths) {
        if (paths.length === 0) return '';
        if (paths.length === 1) {
            const parts = splitPath(paths[0]);
            parts.pop();
            return parts.join(pathSep(paths[0]));
        }

        const splitPaths = paths.map(splitPath);
        const minLen = Math.min(...splitPaths.map(p => p.length));
        let commonParts = [];

        for (let i = 0; i < minLen - 1; i++) {
            const part = splitPaths[0][i];
            if (splitPaths.every(p => p[i] === part)) {
                commonParts.push(part);
            } else {
                break;
            }
        }

        return commonParts.join(pathSep(paths[0]));
    }

    // compactChains folds a folder holding nothing but one subfolder into a
    // single row — "skills/aspire/references" instead of three levels of
    // corridor. Real trees are mostly corridor, and each level costs both a row
    // and 12px of indent to say nothing.
    //
    // A followed folder is never folded away: it owns a Refresh button and has
    // to keep a row of its own.
    function compactChains(node) {
        for (const name of Object.keys(node.children)) {
            const original = node.children[name];
            compactChains(original); // depth first: fold the tail before the head
            let label = original.name;
            let deepest = original;
            while (deepest.files.length === 0 &&
                   Object.keys(deepest.children).length === 1 &&
                   !findFollowedFolder(deepest.path)) {
                const only = deepest.children[Object.keys(deepest.children)[0]];
                label += '/' + only.name;
                deepest = only;
            }
            if (deepest !== original) {
                delete node.children[name];
                // The row stands for the deepest folder — that is the path its
                // collapse state, Refresh and Remove all act on.
                node.children[label] = Object.assign({}, deepest, { name: label });
            }
        }
        return node;
    }

    function buildTree(files, commonPrefix) {
        const tree = { children: {}, files: [] };
        const prefixLen = commonPrefix ? commonPrefix.length + 1 : 0;

        for (const file of files) {
            const relativePath = file.path.slice(prefixLen);
            const parts = splitPath(relativePath);
            const fileName = parts.pop();
            const sep = pathSep(file.path);

            let current = tree;
            let currentPath = commonPrefix;

            for (const part of parts) {
                currentPath = currentPath ? currentPath + sep + part : part;
                if (!current.children[part]) {
                    current.children[part] = {
                        children: {},
                        files: [],
                        path: currentPath,
                        name: part
                    };
                }
                current = current.children[part];
            }

            current.files.push({ ...file, displayName: fileName });
        }

        // Followed folders get a node even with no files in them, so their
        // Refresh and remove buttons stay reachable. Built from files alone, a
        // followed folder whose files were all removed vanished from the
        // sidebar while livemd went on following it.
        // While filtering, a folder only shows as the parent of a match.
        for (const folder of filterTerms.length ? [] : folders) {
            const relativePath = folder.path.slice(prefixLen);
            if (!relativePath) continue;

            const sep = pathSep(folder.path);
            let current = tree;
            let currentPath = commonPrefix;
            for (const part of splitPath(relativePath)) {
                currentPath = currentPath ? currentPath + sep + part : part;
                if (!current.children[part]) {
                    current.children[part] = {
                        children: {},
                        files: [],
                        path: currentPath,
                        name: part
                    };
                }
                current = current.children[part];
            }
        }

        return tree;
    }

    // folderRefreshControl renders the Refresh button for a followed folder, plus
    // the result of the last refresh while it is still fresh. Returns nothing for
    // a directory that is merely part of a path — only followed folders can be
    // re-walked.
    // A stroked icon rather than the ⟳ character: that glyph is hairline thin in
    // most UI fonts, renders differently on every platform, and was the reason
    // the control read as decoration instead of a button.
    const refreshIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
        ' stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="23 4 23 10 17 10"/>' +
        '<path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>' +
        '</svg>';

    function followedNote(path) {
        const followed = findFollowedFolder(path);
        return followed ? folderOptionsNote(followed) : '';
    }

    function folderRefreshControl(path) {
        if (!findFollowedFolder(path)) return '';
        const noted = refreshNote && pathsEqual(refreshNote.path, path);
        const note = noted ? `<span class="folder-refresh-note">${escapeHtml(refreshNote.text)}</span>` : '';
        return `<button class="folder-refresh" data-path="${escapeHtml(path)}" title="Look for files added to this folder since it was followed"${noted && refreshNote.busy ? ' disabled' : ''}>${refreshIcon}</button>${note}`;
    }

    // folderLabel dims the corridor part of a compacted chain, so the eye lands
    // on the folder the row actually stands for.
    // folderLabel dims the corridor part of a compacted chain and, when the row
    // is too narrow, sacrifices the corridor rather than the leaf: the ellipsis
    // belongs in "…/planets/sharp-skills", never in "Desktop/projects/alte…",
    // which hides the one segment that identifies the row.
    function folderLabel(name) {
        const parts = name.split('/');
        const leaf = parts.pop();
        // <bdi> isolates the path text so the rtl trick in the stylesheet moves
        // only the ellipsis — without it ".claude/skills" reorders to
        // "/claude.skills", because "." and "/" take their direction from
        // whatever surrounds them.
        const lead = parts.length ? `<span class="path-lead"><bdi>${escapeHtml(parts.join('/'))}/</bdi></span>` : '';
        return lead + `<span class="path-leaf">${escapeHtml(leaf)}</span>`;
    }

    function renderTreeNode(node, depth = 0) {
        let html = '';
        const indent = depth * 12;

        const folderNames = Object.keys(node.children).sort();

        for (const folderName of folderNames) {
            const folder = node.children[folderName];
            // A match inside a collapsed folder is still a match: filtering
            // opens everything, and leaves the collapse state for afterwards.
            const isCollapsed = !filterTerms.length && collapsedFolders.has(folder.path);
            const chevron = isCollapsed ? '&#9654;' : '&#9660;';
            const folderSvg = isCollapsed
                ? '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M1.5 2h4l1 1h8a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5v-11a.5.5 0 0 1 .5-.5z" fill="#c09553"/></svg>'
                : '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M1.5 2h4l1 1h8a.5.5 0 0 1 .5.5V5H1V2.5a.5.5 0 0 1 .5-.5z" fill="#c09553"/><path d="M.5 5.5h14.5l-2 9H2z" fill="#dcb67a"/></svg>';

            const refreshControl = folderRefreshControl(folder.path);

            html += `
                <div class="tree-folder ${isCollapsed ? 'collapsed' : ''}" data-path="${escapeHtml(folder.path)}" style="padding-left: ${indent}px">
                    <span class="folder-toggle" data-path="${escapeHtml(folder.path)}">${chevron}</span>
                    <span class="folder-icon">${folderSvg}</span>
                    <span class="folder-name" title="${escapeHtml(folder.path + followedNote(folder.path))}">${folderLabel(folderName)}</span>
                    ${refreshControl}
                    <button class="folder-remove" data-path="${escapeHtml(folder.path)}" title="Stop tracking this folder — its files stay on disk">&#10005;</button>
                </div>
            `;

            if (!isCollapsed) {
                html += renderTreeNode(folder, depth + 1);
            }
        }

        const sortedFiles = [...node.files].sort((a, b) =>
            a.displayName.localeCompare(b.displayName)
        );

        for (const file of sortedFiles) {
            const isDeleted = file.deleted;
            const deletedClass = isDeleted ? 'deleted' : '';
            const stateClass = file.active ? 'watching' : 'registered';
            const iconClass = getFileIconClass(file.displayName);
            const iconHtml = iconClass ? `<i class="${iconClass}"></i>` : '<span class="file-icon-default">&#9679;</span>';

            html += `
                <div class="file-item tree-file ${file.path === activeFile ? 'active' : ''} ${stateClass} ${deletedClass}" data-path="${escapeHtml(file.path)}" style="padding-left: ${indent}px">
                    <span class="file-icon">${iconHtml}</span>
                    <span class="file-name" title="${escapeHtml(file.path)}">${highlightTerms(file.displayName)}</span>
                    <button class="file-remove" data-path="${escapeHtml(file.path)}" title="Stop tracking — the file stays on disk">&#10005;</button>
                </div>
            `;
        }

        return html;
    }

    // highlightTerms escapes a file name and marks every place a filter term
    // occurs in it. A term that matched only the folder part of the path has
    // nothing to mark here, which is fine: the folder row above says why.
    function highlightTerms(text) {
        if (!filterTerms.length) return escapeHtml(text);
        const lower = text.toLowerCase();
        const hit = new Array(text.length).fill(false);
        for (const term of filterTerms) {
            for (let i = lower.indexOf(term); i !== -1; i = lower.indexOf(term, i + 1)) {
                hit.fill(true, i, i + term.length);
            }
        }
        let html = '';
        for (let i = 0; i < text.length;) {
            let j = i;
            while (j < text.length && hit[j] === hit[i]) j++;
            const part = escapeHtml(text.slice(i, j));
            html += hit[i] ? `<mark class="filter-hit">${part}</mark>` : part;
            i = j;
        }
        return html;
    }

    function setFilter(query) {
        filterTerms = query.toLowerCase().split(/\s+/).filter(Boolean);
        filterCursor = 0;
        renderFileList();
    }

    function filterRows() {
        return [...fileList.querySelectorAll('.tree-file:not(.deleted)')];
    }

    function moveFilterCursor(delta) {
        const rows = filterRows();
        if (!rows.length) return;
        filterCursor = (filterCursor + delta + rows.length) % rows.length;
        markFilterCursor(rows);
        rows[filterCursor].scrollIntoView({ block: 'nearest' });
    }

    // Marking never scrolls: a re-render from a live update must not move the
    // list, only the arrow keys may.
    function markFilterCursor(rows) {
        rows.forEach((el, i) => el.classList.toggle('is-cursor', i === filterCursor));
    }

    filterInput.addEventListener('input', updateOmnibox);
    filterInput.addEventListener('keydown', e => {
        const isPath = omnibox.classList.contains('is-path');
        if (!isPath && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            moveFilterCursor(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter') {
            if (isPath) {
                submitAddPath();
                return;
            }
            const row = filterRows()[filterCursor];
            if (row) selectFile(row.dataset.path);
        } else if (e.key === 'Escape') {
            // First Escape clears, the second gives the keyboard back.
            if (filterInput.value) {
                clearOmnibox();
            } else {
                filterInput.blur();
            }
        }
    });

    // "/" jumps to the filter from anywhere outside a text field, switching to
    // the Files tab if another one is showing.
    document.addEventListener('keydown', e => {
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
        e.preventDefault();
        setSidebarCollapsed(false);
        showTab('files');
        filterInput.focus();
        filterInput.select();
    });

    function toggleFolder(path) {
        if (filterTerms.length) return; // everything is open while filtering
        if (collapsedFolders.has(path)) {
            collapsedFolders.delete(path);
        } else {
            collapsedFolders.add(path);
        }
        renderFileList();
    }

    function formatLogTime(isoString) {
        const date = new Date(isoString);
        return date.toLocaleTimeString('en-US', { hour12: false });
    }

    function updateDeletedBar() {
        const deleted = files.filter(f => f.deleted).length;
        deletedBar.classList.toggle('is-hidden', !deleted);
        if (deleted) deletedText.textContent = (deleted === 1 ? '1 file was' : deleted + ' files were') + ' deleted from disk';
    }

    // The footer under the tree: what is tracked, and the one control that
    // clears it. Only there when there is something to clear.
    function updateClearBar() {
        const hasAny = files.length > 0 || folders.length > 0;
        clearBar.classList.toggle('is-hidden', !hasAny);
        if (!hasAny) return;
        const parts = [plural(files.length, 'file')];
        if (folders.length) parts.push(plural(folders.length, 'folder'));
        listSummary.textContent = parts.join(' · ');
    }

    function renderFileList() {
        filterCount.textContent = '';
        if (files.length === 0 && folders.length === 0) {
            fileList.innerHTML = `
                <div class="empty-state">
                    <p>Nothing tracked yet.</p>
                    <p>Paste a path above, or run</p>
                    <code>livemd add file.md</code>
                </div>
            `;
            updateDeletedBar();
            updateClearBar();
            return;
        }

        // A folder path counts like a file path here: the common prefix stops
        // above it, so the folder renders as a node rather than as the root label.
        const paths = files.map(f => f.path).concat(folders.map(f => f.path));
        const commonPrefix = findCommonPrefix(paths);

        // The root comes from the whole list, not the matches, so the tree
        // does not re-root under you as you type. Terms match below the root:
        // "projects" should not match every file in ~/Desktop/projects.
        let shown = files.filter(passesViewOptions);
        if (filterTerms.length) {
            const prefixLen = commonPrefix ? commonPrefix.length + 1 : 0;
            shown = shown.filter(f => {
                // Forward slashes, so "src/http" matches src\http on Windows.
                const rel = f.path.slice(prefixLen).replace(/\\/g, '/').toLowerCase();
                return filterTerms.every(t => rel.includes(t));
            });
        }
        if (shown.length < files.length) {
            filterCount.textContent = `${shown.length} of ${files.length}`;
            if (shown.length === 0) {
                fileList.innerHTML = `
                    <div class="empty-state">
                        <p>No files match.</p>
                        <p>Esc clears the filter${optDocsOnly.checked || optGitignore.checked ? '; the chips under it hide some files too' : ''}.</p>
                    </div>
                `;
                updateDeletedBar();
                updateClearBar();
                return;
            }
        }
        const tree = compactChains(buildTree(shown, commonPrefix));

        let html = '';
        if (commonPrefix) {
            const rootName = splitPath(commonPrefix).pop() || commonPrefix;
            html += `<div class="tree-root" title="${escapeHtml(commonPrefix)}"><span class="root-name">${escapeHtml(rootName)}</span>${folderRefreshControl(commonPrefix)}</div>`;
        }

        html += renderTreeNode(tree, commonPrefix ? 1 : 0);

        fileList.innerHTML = html;
        updateDeletedBar();
        updateClearBar();

        if (filterTerms.length) {
            const rows = filterRows();
            filterCursor = Math.min(filterCursor, Math.max(rows.length - 1, 0));
            markFilterCursor(rows);
        }

        fileList.querySelectorAll('.tree-file').forEach(el => {
            el.addEventListener('click', (e) => {
                if (e.target.classList.contains('file-remove')) return;
                selectFile(el.dataset.path);
            });
        });

        fileList.querySelectorAll('.file-remove').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                removeFile(btn.dataset.path);
            });
        });

        fileList.querySelectorAll('.folder-toggle').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleFolder(el.dataset.path);
            });
        });

        fileList.querySelectorAll('.folder-remove').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                removeFolder(btn.dataset.path);
            });
        });

        fileList.querySelectorAll('.folder-refresh').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation(); // don't collapse the folder as well
                refreshFolder(btn.dataset.path);
            });
        });

        fileList.querySelectorAll('.tree-folder').forEach(el => {
            el.addEventListener('click', () => {
                toggleFolder(el.dataset.path);
            });
        });
    }

    // refreshFolder asks the daemon to walk a followed folder again and register
    // whatever has appeared since. The result has to outlive the re-render that
    // the refresh itself triggers, so it lives in state keyed by folder path
    // rather than on the button element, which is replaced by then.
    function refreshFolder(path) {
        setRefreshNote(path, '…', true);
        fetch('/api/folders/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path }),
        })
            .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
            .then(d => {
                // A pull adds and removes: show both sides when either moved,
                // e.g. "+2 −1", so a prune is not silent.
                const parts = [];
                if (d.added) parts.push('+' + d.added);
                if (d.removed) parts.push('−' + d.removed);
                setRefreshNote(path, parts.length ? parts.join(' ') : 'nothing new', false);
            })
            .catch(err => {
                console.error('Failed to refresh folder:', err);
                setRefreshNote(path, 'failed', false);
            });
    }

    function setRefreshNote(path, text, busy) {
        if (refreshNote) clearTimeout(refreshNote.timer);
        refreshNote = { path: path, text: text, busy: busy };
        if (!busy) {
            refreshNote.timer = setTimeout(() => {
                if (refreshNote && refreshNote.path === path) {
                    refreshNote = null;
                    renderFileList();
                }
            }, 2500);
        }
        renderFileList();
    }

    function removeFile(path) {
        fetch('/api/watch?path=' + encodeURIComponent(path), {
            method: 'DELETE'
        }).catch(err => {
            console.error('Failed to remove file:', err);
        });
    }

    function removeFolder(path) {
        fetch('/api/files/remove-folder?path=' + encodeURIComponent(path), {
            method: 'POST'
        }).catch(err => {
            console.error('Failed to remove folder:', err);
        });
    }

    function renderLogList() {
        if (logs.length === 0) {
            logList.innerHTML = `
                <div class="empty-state">
                    <p>No logs yet</p>
                </div>
            `;
            return;
        }

        const reversedLogs = [...logs].reverse();
        logList.innerHTML = reversedLogs.map(l => `
            <div class="log-entry ${l.level}">
                <span class="log-time">${formatLogTime(l.time)}</span>
                <span class="log-level">${l.level}</span>
                <span class="log-message">${escapeHtml(l.message)}</span>
            </div>
        `).join('');
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // --- Preview/Raw toggle. "Preview" is the rendered document (goldmark for
    // markdown, a sandboxed iframe for HTML); "Raw" is the server's
    // syntax-highlighted source. The choice is remembered per file in
    // localStorage, and a ?view= parameter in the URL overrides it. ---
    const VIEW_STORE_KEY = 'livemd:viewModes';

    function loadViewModes() {
        try {
            return JSON.parse(localStorage.getItem(VIEW_STORE_KEY) || '{}') || {};
        } catch (e) {
            return {};
        }
    }

    // Only non-default ('raw') entries are stored, so this stays small and
    // prunes itself as files are flipped back to Preview.
    const viewModes = loadViewModes();

    function saveViewModes() {
        try {
            localStorage.setItem(VIEW_STORE_KEY, JSON.stringify(viewModes));
        } catch (e) {
            /* private mode / quota — the toggle still works for this session */
        }
    }

    function isHtmlFile(path) {
        return /\.html?$/i.test(path || '');
    }

    function isMarkdownFile(path) {
        return /\.(md|markdown|mdown|mkd)$/i.test(path || '');
    }

    // File types with both a rendered and a source view.
    function hasTwoViews(path) {
        return isHtmlFile(path) || isMarkdownFile(path);
    }

    function viewMode(path) {
        return viewModes[path] === 'raw' ? 'raw' : 'preview';
    }

    // --- Normal/Wide. "Normal" is the centred reading column; "Wide" lets the
    // document fill the window, for tables and wide code that the measure
    // truncates. One setting for the app, not per file: it tracks the window
    // you are reading in, and flipping it back on every file would be noise. ---
    const WIDTH_STORE_KEY = 'livemd:layoutWidth';

    function loadLayoutWidth() {
        try {
            return localStorage.getItem(WIDTH_STORE_KEY) === 'wide' ? 'wide' : 'normal';
        } catch (e) {
            return 'normal';
        }
    }

    let layoutWidth = loadLayoutWidth();

    // The class goes on <body>, not on the article: setViewKind rewrites
    // content.className wholesale on every render and would drop it.
    function applyLayoutWidth() {
        document.body.classList.toggle('layout-wide', layoutWidth === 'wide');
        widthNormalBtn.classList.toggle('active', layoutWidth === 'normal');
        widthWideBtn.classList.toggle('active', layoutWidth === 'wide');
    }

    function setLayoutWidth(width) {
        layoutWidth = width === 'wide' ? 'wide' : 'normal';
        try {
            localStorage.setItem(WIDTH_STORE_KEY, layoutWidth);
        } catch (e) {
            /* private mode / quota — the toggle still works for this session */
        }
        applyLayoutWidth();
    }

    applyLayoutWidth();

    function updateViewToggle(file) {
        if (file && hasTwoViews(file.path)) {
            viewToggle.classList.remove('is-hidden');
            const mode = viewMode(file.path);
            viewPreviewBtn.classList.toggle('active', mode === 'preview');
            viewRawBtn.classList.toggle('active', mode === 'raw');
        } else {
            viewToggle.classList.add('is-hidden');
        }
    }

    // --- Content is fetched per file on demand. The WebSocket carries only
    // metadata, so the daemon never holds a render in memory and a 40MB file
    // costs nothing until you actually open it. ---
    const CACHE_LIMIT = 10;
    const contentCache = new Map(); // "path|mode" -> {html, view}, insertion-ordered

    function cacheKey(path, mode) {
        return path + '|' + mode;
    }

    function cachePut(key, entry) {
        contentCache.set(key, entry);
        while (contentCache.size > CACHE_LIMIT) {
            contentCache.delete(contentCache.keys().next().value);
        }
    }

    function invalidateCache(path) {
        for (const key of [...contentCache.keys()]) {
            if (key.slice(0, key.lastIndexOf('|')) === path) contentCache.delete(key);
        }
    }

    // fetchAndShow renders the given file+mode into the content area. Raw view
    // deliberately skips enhanceContent: mermaid and KaTeX must not run over
    // source text, or a $$...$$ block in raw markdown would be silently
    // replaced by rendered math.
    function fetchAndShow(file, mode, keepScroll) {
        const key = cacheKey(file.path, mode);
        const stale = () => file.path !== activeFile || effectiveMode(file.path) !== mode;

        const apply = (html, view) => {
            if (stale()) return;
            const scrollY = keepScroll ? content.scrollTop : 0;
            setViewKind(view);
            content.innerHTML = html;
            if (mode !== 'raw') enhanceContent(content);
            if (view === 'document') addCodeCopyButtons(content);
            content.scrollTop = scrollY;
            updateSubheader(file);
            updateViewToggle(file);
            if (!keepScroll) consumePendingHash();
        };

        if (contentCache.has(key)) {
            const hit = contentCache.get(key);
            apply(hit.html, hit.view);
            return;
        }

        // Only show a placeholder if the fetch is slow enough to notice,
        // so small files don't flash.
        const spinner = setTimeout(() => {
            if (stale()) return;
            setViewKind('document');
            content.innerHTML = '<div class="loading-state">Loading ' + escapeHtml(file.name) + '…</div>';
        }, 150);

        const url = '/api/render?path=' + encodeURIComponent(file.path) + (mode === 'raw' ? '&mode=raw' : '');
        fetch(url)
            .then(r => {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(d => {
                clearTimeout(spinner);
                // Nothing broadcasts an untracked file's state, so the render
                // is where it learns whether it is read-only.
                if (file.untracked) file.readOnly = !!d.readOnly;
                cachePut(key, { html: d.html, view: d.view });
                apply(d.html, d.view);
            })
            .catch(err => {
                clearTimeout(spinner);
                console.error('Failed to render:', err);
                if (!stale()) showOpenError(file.path, 'Could not render this file.');
            });
    }

    // setViewKind tells the stylesheet what it is laying out. Only "document"
    // gets the centred reading column; source dumps, tables and media take the
    // whole pane, because narrowing them destroys them.
    function setViewKind(view) {
        const kind = view || 'document';
        content.className = 'content view-' + kind;
        // Only the document view has a measure to widen. Source dumps, tables
        // and media already take the whole pane, so the control would be a
        // button that does nothing — hide it rather than lie.
        widthToggle.classList.toggle('is-hidden', kind !== 'document');
    }

    // effectiveMode collapses the view choice to what actually gets fetched:
    // HTML preview is an iframe, not a render, so it never hits the cache.
    function effectiveMode(path) {
        return hasTwoViews(path) && viewMode(path) === 'raw' ? 'raw' : 'preview';
    }

    // currentLineTotal reads the invisible marker the server embeds in source
    // renders; null for viewers without line counts (markdown preview, media).
    function currentLineTotal() {
        const marker = content.querySelector('.line-info');
        if (!marker) return null;
        const total = parseInt(marker.dataset.total, 10);
        return isNaN(total) ? null : total;
    }

    // --- Copy buttons on the code blocks of a rendered document. Each block
    // is wrapped so the button stays pinned to its corner while the code
    // scrolls sideways under it. The text comes from the DOM, which is the
    // source exactly: markdown fences render without line numbers. ---
    const copyIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.25"' +
        ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>';
    const copiedIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"' +
        ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 12 10 17 19 7"/></svg>';

    function addCodeCopyButtons(root) {
        root.querySelectorAll('pre').forEach(pre => {
            if (pre.parentElement.classList.contains('code-block')) return;
            const wrap = document.createElement('div');
            wrap.className = 'code-block';
            pre.parentNode.insertBefore(wrap, pre);
            wrap.appendChild(pre);

            const btn = document.createElement('button');
            btn.className = 'code-copy';
            btn.type = 'button';
            btn.title = 'Copy code';
            btn.setAttribute('aria-label', 'Copy code');
            btn.innerHTML = copyIcon;
            btn.addEventListener('click', () => {
                const code = pre.querySelector('code') || pre;
                copyText(code.textContent.replace(/\n$/, '')).then(() => {
                    btn.innerHTML = copiedIcon;
                    btn.classList.add('is-copied');
                    btn.title = 'Copied';
                    clearTimeout(btn._reset);
                    btn._reset = setTimeout(() => {
                        btn.innerHTML = copyIcon;
                        btn.classList.remove('is-copied');
                        btn.title = 'Copy code';
                    }, 1500);
                }).catch(() => { btn.title = 'Could not copy'; });
            });
            wrap.appendChild(btn);
        });
    }

    // --- Copy button: fetches the raw file and puts it on the clipboard.
    // Hidden for media files, where "copy the bytes" makes no sense. ---
    const mediaExtRe = /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg|pdf|mp3|wav|ogg|oga|m4a|flac|aac|opus|mp4|webm|mov|mkv|m4v)$/i;

    function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text);
        }
        // Fallback for non-secure contexts (e.g. viewing over LAN IP).
        return new Promise((resolve, reject) => {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            ok ? resolve() : reject(new Error('execCommand copy failed'));
        });
    }

    copyBtn.addEventListener('click', () => {
        if (!activeFile) return;
        fetch('/raw?path=' + encodeURIComponent(activeFile))
            .then(r => r.text())
            .then(copyText)
            .then(() => {
                copyBtn.textContent = 'Copied!';
                copyBtn.classList.add('copied');
            })
            .catch(() => {
                copyBtn.textContent = 'Failed';
            })
            .finally(() => {
                setTimeout(() => {
                    copyBtn.textContent = 'Copy';
                    copyBtn.classList.remove('copied');
                }, 1500);
            });
    });

    // updateSubheader keeps the second header row in sync: the line count where
    // one is meaningful, plus Copy for anything text-based. Hidden entirely for
    // media files and the welcome screen.
    function updateSubheader(file) {
        // A placeholder (binary, too large) has nothing to count or copy.
        if (!file || mediaExtRe.test(file.path) || content.querySelector(':scope > .file-placeholder')) {
            contentSubheader.classList.add('is-hidden');
            return;
        }
        contentSubheader.classList.remove('is-hidden');
        readonlyLock.classList.toggle('is-hidden', !file.readOnly);
        const total = currentLineTotal();
        lineInfo.textContent = total ? total.toLocaleString() + ' lines' : '';
    }

    // --- In-document links. The server rewrites markdown destinations into
    // real URLs for this app, so a plain click would already load the right
    // page — but as a full navigation, throwing away the WebSocket and the
    // file list to rebuild them a moment later. Intercept the ordinary click
    // and route it through the SPA; leave modified clicks to the browser,
    // where ctrl/cmd/middle-click opens the file in a new tab precisely
    // because the href is genuine. ---

    // consumePendingHash scrolls to the heading a #fragment named, once the
    // document it belongs to is on screen.
    function consumePendingHash() {
        const hash = pendingHash;
        pendingHash = '';
        if (!hash) return;
        scrollToAnchor(hash);
    }

    function scrollToAnchor(id) {
        let el = null;
        try {
            el = content.querySelector('#' + CSS.escape(id));
        } catch (e) {
            el = document.getElementById(id);
        }
        if (el) el.scrollIntoView();
    }

    // --- Task checkboxes write to the file. The server stamps each live box
    // with where its "[ ]" sits and a hash of the file as rendered; a click
    // asks for that one character to flip and the answer is a fresh render.
    // The box itself does not change until then, so what is on screen is
    // always what is on disk. Clicks queue behind each other: each one reads
    // its version off the page when it is sent, after the previous tick's
    // render is in, so quick ticks in a row never refuse each other. A
    // refusal means the file changed under the page (or turned read-only),
    // and the answer to that is to show the file as it now is. ---
    let taskQueue = Promise.resolve();

    content.addEventListener('click', e => {
        const box = e.target.closest && e.target.closest('input.task-check');
        if (!box) return;
        e.preventDefault(); // the reply's render decides what the box shows
        if (!box.dataset.taskOffset || !activeFile) return;
        const path = activeFile;
        const offset = box.dataset.taskOffset;
        // During a click the box already shows its new state; preventDefault
        // puts it back afterwards.
        const checked = box.checked;
        box.classList.add('is-pending');
        taskQueue = taskQueue.then(() => sendTask(path, offset, checked));
    });

    function sendTask(path, offset, checked) {
        const showing = () => path === activeFile && effectiveMode(path) === 'preview';
        if (!showing()) return;
        const box = content.querySelector('input.task-check[data-task-offset="' + offset + '"]');
        if (!box) return;
        return fetch('/api/task', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, offset: Number(offset), checked, version: box.dataset.taskVersion }),
        })
            .then(r => {
                if (r.ok) return r.json();
                if (r.status === 409 || r.status === 403) return null; // changed or locked
                throw new Error('HTTP ' + r.status);
            })
            .then(d => {
                const file = fileFor(path);
                invalidateCache(path);
                if (d) {
                    if (file && file.untracked) file.readOnly = !!d.readOnly;
                    cachePut(cacheKey(path, 'preview'), { html: d.html, view: d.view });
                }
                if (file && showing()) renderContent(file, true);
            })
            .catch(err => {
                console.error('Checkbox not saved:', err);
                box.classList.remove('is-pending');
            });
    }

    content.addEventListener('click', e => {
        if (e.defaultPrevented || e.button !== 0) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const anchor = e.target.closest && e.target.closest('a[href]');
        if (!anchor || anchor.target === '_blank') return;

        let url;
        try {
            url = new URL(anchor.getAttribute('href'), location.href);
        } catch (err) {
            return;
        }
        if (url.origin !== location.origin) return;
        if (url.pathname === '/raw') return; // a direct fetch of the bytes

        e.preventDefault();

        // A bare #fragment is a jump inside the open document, not a
        // navigation — no history entry, no re-render.
        if (url.pathname === location.pathname && url.hash) {
            scrollToAnchor(url.hash.slice(1));
            return;
        }

        const path = urlToPath(url.pathname);
        if (!path) return;
        if (url.searchParams.get('view') === 'raw') {
            viewModes[path] = 'raw';
            saveViewModes();
        }
        openPath(path, { push: true, hash: url.hash.slice(1) });
    });

    // Ctrl+A selects only the rendered content, not the whole page chrome.
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            const t = e.target;
            if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
            e.preventDefault();
            const range = document.createRange();
            range.selectNodeContents(content);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
    });

    // Single place that puts a file's content on screen. Raw view fetches the
    // source render; HTML preview gets a sandboxed iframe (the timestamp query
    // busts cache on live updates); everything else uses the HTML the server
    // already broadcast.
    function renderContent(file, keepScroll) {
        // HTML in preview mode is the file itself in a sandboxed iframe — no
        // render needed, the browser loads it straight from /raw.
        if (isHtmlFile(file.path) && viewMode(file.path) === 'preview') {
            const bust = file.lastChange ? new Date(file.lastChange).getTime() : 0;
            const src = '/raw?path=' + encodeURIComponent(file.path) + '&t=' + bust;
            setViewKind('media');
            content.innerHTML = '<div class="html-preview"><iframe class="html-preview-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" src="' + escapeHtml(src) + '"></iframe></div>';
            updateViewToggle(file);
            updateSubheader(file);
            pendingHash = ''; // nothing on this page for a fragment to find
            return;
        }
        fetchAndShow(file, effectiveMode(file.path), keepScroll);
    }

    function setViewMode(mode) {
        if (!activeFile) return;
        if (mode === 'raw') {
            viewModes[activeFile] = 'raw';
        } else {
            delete viewModes[activeFile];
        }
        saveViewModes();
        // Same document, different view: replace the history entry rather than
        // push one, so Back steps between files instead of view flips.
        syncUrl(activeFile, false);
        const file = fileFor(activeFile);
        if (file) renderContent(file);
    }

    viewPreviewBtn.addEventListener('click', () => setViewMode('preview'));
    viewRawBtn.addEventListener('click', () => setViewMode('raw'));
    widthNormalBtn.addEventListener('click', () => setLayoutWidth('normal'));
    widthWideBtn.addEventListener('click', () => setLayoutWidth('wide'));

    function updateContentHeader(file) {
        updateViewToggle(file);
        updateSubheader(file);
        trackBtn.classList.toggle('is-hidden', !file || !file.untracked);
        contentHeaderChanged.title = '';
        if (file) {
            contentHeaderFilename.textContent = file.name;
            contentHeaderPath.textContent = file.path;
            if (file.untracked) {
                // Nothing is watching this file — say so, since the whole
                // promise of the app is that the page follows the file.
                contentHeaderChanged.textContent = 'Not tracked — no live reload';
            } else if (file.lastChange) {
                contentHeaderChanged.textContent = (file.inbox ? 'Inbox · changed ' : 'Changed ') + relativeTime(file.lastChange);
                contentHeaderChanged.title = new Date(file.lastChange).toLocaleString();
            } else {
                contentHeaderChanged.textContent = '';
            }
        } else {
            contentHeaderFilename.textContent = 'No file selected';
            contentHeaderPath.textContent = '';
            contentHeaderChanged.textContent = '';
        }
    }

    trackBtn.addEventListener('click', () => {
        if (activeFile) trackPath(activeFile);
    });

    function selectFile(path, opts) {
        opts = opts || {};
        const file = fileFor(path);
        if (file && file.deleted) return; // Can't select deleted files

        contentOverride = false;
        const previousFile = activeFile;
        const previousTracked = previousFile && files.some(f => pathsEqual(f.path, previousFile));
        activeFile = path;
        if (!file || !file.untracked) ephemeral = null; // left the untracked view
        pendingHash = opts.hash || '';
        syncUrl(path, opts.push !== false && path !== previousFile, opts.hash);
        renderFileList();
        renderInboxList();

        if (file) {
            renderContent(file);
            document.title = file.name + ' - LiveMD';
            updateContentHeader(file);
        }

        // Watching is a property of tracked files; an untracked neighbour has
        // no watcher on the daemon side, so there is nothing to activate.
        if (path !== previousFile && file && !file.untracked && !file.inbox) {
            activateFile(path);
        }

        if (previousFile && previousFile !== path && previousTracked) {
            deactivateFile(previousFile);
        }
    }

    function activateFile(path) {
        fetch('/api/files/activate?path=' + encodeURIComponent(path), {
            method: 'POST'
        }).catch(err => {
            console.error('Failed to activate file:', err);
        });
    }

    function deactivateFile(path) {
        fetch('/api/files/deactivate?path=' + encodeURIComponent(path), {
            method: 'POST'
        }).catch(err => {
            console.error('Failed to deactivate file:', err);
        });
    }

    // ================================================================ Inbox ===
    // A flat folder the daemon watches and pushes. Files land here, show up in
    // their own tab, and leave by being moved to the OS trash — never by
    // untracking, because a dump folder has nothing to untrack.

    const INBOX_SORT_KEY = 'livemd:inboxSort';
    try {
        const savedSort = localStorage.getItem(INBOX_SORT_KEY);
        if (savedSort === 'name' || savedSort === 'newest') inboxSortSelect.value = savedSort;
    } catch (e) {
        /* unavailable — the markup's default stands */
    }
    inboxSortSelect.addEventListener('change', () => {
        try { localStorage.setItem(INBOX_SORT_KEY, inboxSortSelect.value); } catch (e) { /* session only */ }
        renderInboxList();
    });

    const trashIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
        ' stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="3 6 5 6 21 6"/>' +
        '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>' +
        '<path d="M10 11v6M14 11v6"/>' +
        '<path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>' +
        '</svg>';

    // inboxFileFor returns an inbox entry shaped like a tracked file, so the
    // header, the renderer and live reload treat it the same way.
    function inboxFileFor(path) {
        const f = inboxFiles.find(x => pathsEqual(x.path, path));
        if (!f) return null;
        return { path: f.path, name: f.name, lastChange: f.modTime, size: f.size, inbox: true, readOnly: !!f.readOnly };
    }

    function applyInbox(data) {
        // modTime and readOnly together: a chmod changes no mtime, but it
        // locks or unlocks the checkboxes, so the page has to render again.
        const previous = new Map(inboxFiles.map(f => [f.path, f.modTime + '|' + !!f.readOnly]));
        inboxFiles = data.files || [];
        inboxDir = data.dir || '';
        // <bdi>: the button truncates from the left (direction: rtl), and
        // without isolation the path's slashes would be reordered.
        inboxPathBtn.innerHTML = '<bdi>' + escapeHtml(inboxDir || 'Inbox unavailable') + '</bdi>';
        inboxPathBtn.disabled = !inboxDir;
        renderInboxList();

        if (!activeFile || !previous.has(activeFile)) return;
        const now = inboxFileFor(activeFile);
        if (!now) {
            // Trashed here, or removed on disk: either way it is gone.
            activeFile = null;
            syncUrl(null, false);
            contentOverride = true;
            setViewKind('document');
            content.innerHTML = `
                <div class="welcome">
                    <h1>No longer in the inbox</h1>
                    <p>The file was moved to the trash or deleted. Your system's trash can restore it.</p>
                </div>
            `;
            document.title = 'LiveMD';
            updateContentHeader(null);
            renderInboxList();
            return;
        }
        if (now.lastChange + '|' + now.readOnly !== previous.get(activeFile)) {
            // Rewritten: drop the cached render and show the new one in place.
            invalidateCache(activeFile);
            if (!contentOverride) renderContent(now, true);
        }
        updateContentHeader(now);
    }

    function sortedInbox() {
        const list = [...inboxFiles];
        if (inboxSortSelect.value === 'newest') {
            list.sort((a, b) => new Date(b.modTime) - new Date(a.modTime));
        } else {
            list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        }
        return list;
    }

    // splitName cuts a file name in two so a name too long for the row loses
    // its middle, not its end: the extension and the last few characters
    // before it — "-v2", "-final", a date — are often what tells two dropped
    // files apart. The head gives way; the tail always shows.
    function splitName(name) {
        const dot = name.lastIndexOf('.');
        const ext = dot > 0 ? name.length - dot : 0;
        const cut = name.length - Math.min(ext + 6, name.length);
        if (cut < 6) return escapeHtml(name);
        return `<span class="name-head">${escapeHtml(name.slice(0, cut))}</span><span class="name-tail">${escapeHtml(name.slice(cut))}</span>`;
    }

    // markCutNames flags the names whose head no longer fits. CSS's own
    // ellipsis drops whole characters and leaves the remainder as blank space
    // before the tail, which in a file name reads as a space that isn't there;
    // so the head clips exactly and the "…" goes on only where it is true.
    function markCutNames() {
        inboxList.querySelectorAll('.name-head').forEach(head => {
            head.parentElement.classList.toggle('is-cut', head.scrollWidth > head.clientWidth);
        });
    }
    // Widening the sidebar can un-cut a name, and narrowing it cut one.
    new ResizeObserver(markCutNames).observe(inboxList);

    function renderInboxList() {
        inboxCount.textContent = inboxFiles.length ? String(inboxFiles.length) : '';
        inboxCount.classList.toggle('is-hidden', !inboxFiles.length);

        const note = inboxNote ? `<div class="inbox-note">${escapeHtml(inboxNote.text)}</div>` : '';
        if (!inboxFiles.length) {
            inboxList.innerHTML = note + (inboxDir ? `
                <div class="empty-state">
                    <p>The inbox is empty.</p>
                    <p>Anything saved to the folder above shows up here as it lands. Agents can find it with</p>
                    <code>livemd inbox</code>
                </div>
            ` : `
                <div class="empty-state">
                    <p>The inbox could not be opened. The Logs tab says why.</p>
                </div>
            `);
            return;
        }

        inboxList.innerHTML = note + sortedInbox().map(f => {
            const iconClass = getFileIconClass(f.name);
            const iconHtml = iconClass ? `<i class="${iconClass}"></i>` : '<span class="file-icon-default">&#9679;</span>';
            const exact = new Date(f.modTime).toLocaleString();
            return `
                <div class="file-item inbox-file ${pathsEqual(f.path, activeFile) ? 'active' : ''}" data-path="${escapeHtml(f.path)}" tabindex="0">
                    <span class="file-icon">${iconHtml}</span>
                    <span class="file-info">
                        <span class="file-name inbox-name" title="${escapeHtml(f.path)}">${splitName(f.name)}</span>
                        <span class="inbox-meta" title="${escapeHtml(exact)}" data-time="${escapeHtml(f.modTime)}" data-size="${humanSize(f.size)}">${escapeHtml(relativeTime(f.modTime))} · ${humanSize(f.size)}</span>
                    </span>
                    <button class="file-trash" data-path="${escapeHtml(f.path)}" title="Move to trash" aria-label="Move ${escapeHtml(f.name)} to trash">${trashIcon}</button>
                </div>
            `;
        }).join('');

        markCutNames();

        inboxList.querySelectorAll('.inbox-file').forEach(el => {
            el.addEventListener('click', e => {
                if (e.target.closest('.file-trash')) return;
                selectFile(el.dataset.path);
            });
            el.addEventListener('keydown', e => {
                if (e.target !== el) return;
                if (e.key === 'Enter') selectFile(el.dataset.path);
                if (e.key === 'Delete') trashInboxFile(el.dataset.path);
            });
        });
        inboxList.querySelectorAll('.file-trash').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                trashInboxFile(btn.dataset.path);
            });
        });
    }

    function setInboxNote(text) {
        if (inboxNote) clearTimeout(inboxNote.timer);
        inboxNote = { text: text };
        inboxNote.timer = setTimeout(() => {
            inboxNote = null;
            renderInboxList();
        }, 2500);
        renderInboxList();
    }

    function trashInboxFile(path) {
        const name = baseName(path);
        confirmAction({
            title: 'Move “' + name + '” to the trash?',
            body: 'It leaves the inbox folder. You can restore it from your system’s trash.',
            ok: 'Move to trash',
        }).then(yes => {
            if (!yes) return;
            fetch('/api/inbox/trash', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: path }),
            })
                .then(r => r.ok ? null : r.text().then(t => Promise.reject(new Error(t.trim() || 'HTTP ' + r.status))))
                .then(() => setInboxNote('Moved ' + name + ' to the trash'))
                .catch(err => setInboxNote('Could not move ' + name + ': ' + err.message));
        });
    }

    inboxPathBtn.addEventListener('click', () => {
        if (!inboxDir) return;
        copyText(inboxDir)
            .then(() => setInboxNote('Path copied'))
            .catch(() => setInboxNote('Could not copy the path'));
    });

    // ======================================================= Confirm dialog ===
    // An in-page dialog, not window.confirm(): the native one freezes the page
    // (and anything automating it) and looks like nothing else in the app.
    // Escape and a click outside cancel; the confirm button has focus, so Enter
    // commits — the same keys a native dialog answers to.
    let confirmResolve = null;
    let confirmReturnFocus = null;

    function confirmAction(opts) {
        if (confirmResolve) confirmResolve(false); // one at a time
        confirmTitle.textContent = opts.title;
        confirmBody.textContent = opts.body || '';
        confirmOk.textContent = opts.ok || 'OK';
        confirmReturnFocus = document.activeElement;
        confirmDialog.classList.remove('is-hidden');
        confirmOk.focus();
        return new Promise(resolve => { confirmResolve = resolve; });
    }

    function closeConfirm(answer) {
        if (!confirmResolve) return;
        const resolve = confirmResolve;
        confirmResolve = null;
        confirmDialog.classList.add('is-hidden');
        if (confirmReturnFocus && document.contains(confirmReturnFocus)) confirmReturnFocus.focus();
        resolve(answer);
    }

    confirmOk.addEventListener('click', () => closeConfirm(true));
    confirmCancel.addEventListener('click', () => closeConfirm(false));
    confirmDialog.addEventListener('mousedown', e => {
        if (e.target === confirmDialog) closeConfirm(false);
    });
    document.addEventListener('keydown', e => {
        if (!confirmResolve) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            closeConfirm(false);
        } else if (e.key === 'Tab') {
            // Keep focus on the two buttons while the dialog is up.
            e.preventDefault();
            (document.activeElement === confirmOk ? confirmCancel : confirmOk).focus();
        }
    }, true);

    // ===================================================== Sidebar collapse ===
    // Hiding the sidebar gives the document the whole window. The choice is
    // remembered, like Normal/Wide: it belongs to the window you read in.
    const SIDEBAR_STORE_KEY = 'livemd:sidebarCollapsed';

    function applySidebarCollapsed(collapsed) {
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        const label = (collapsed ? 'Show' : 'Hide') + ' sidebar';
        sidebarToggle.title = label + ' (Ctrl+B)';
        sidebarToggle.setAttribute('aria-label', label);
        sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    }

    function setSidebarCollapsed(collapsed) {
        applySidebarCollapsed(collapsed);
        try { localStorage.setItem(SIDEBAR_STORE_KEY, collapsed ? '1' : '0'); } catch (e) { /* session only */ }
    }

    try {
        if (localStorage.getItem(SIDEBAR_STORE_KEY) === '1') applySidebarCollapsed(true);
    } catch (e) {
        /* unavailable — start open */
    }

    sidebarToggle.addEventListener('click', () => {
        setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
    });
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
            e.preventDefault();
            setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
        }
    });

    // Relative times go stale while the page sits open; refresh them twice a
    // minute. Only text changes — no layout moves, nothing scrolls.
    setInterval(() => {
        // Text only: a re-render would drop keyboard focus from the list.
        inboxList.querySelectorAll('.inbox-meta').forEach(el => {
            el.textContent = relativeTime(el.dataset.time) + ' · ' + el.dataset.size;
        });
        if (activeFile && !contentOverride) {
            const file = fileFor(activeFile);
            if (file) updateContentHeader(file);
        }
    }, 30000);

    // Connection state: a green dot while live, nothing to read. Only a lost
    // connection earns a word, because only then is there something to know.
    function setConnStatus(state) {
        const live = state === 'live';
        status.className = 'conn-status ' + (live ? 'is-live' : 'is-offline');
        status.querySelector('.conn-text').textContent = live ? '' : 'offline';
        const label = live ? 'Live — pages reload as files change' : 'Disconnected — reconnecting…';
        status.title = label;
        status.setAttribute('aria-label', label);
    }

    function connect() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

        ws.onopen = function() {
            setConnStatus('live');
            reconnectDelay = 1000;
            // Check version on connect
            checkForUpdates();
        };

        ws.onmessage = function(event) {
            const data = JSON.parse(event.data);

            switch (data.type) {
                case 'files':
                    files = data.files || [];
                    folders = data.folders || [];
                    renderFileList();

                    if (resolvePendingUrlFile()) {
                        // deep-linked file selected (or still being tracked)
                    } else if (!activeFile && files.length > 0) {
                        // Landing on the first file isn't navigation the
                        // reader did, so it replaces the entry rather than
                        // pushing one Back would have to step through.
                        const firstNonDeleted = files.find(f => !f.deleted);
                        if (firstNonDeleted) selectFile(firstNonDeleted.path, { push: false });
                    } else if (activeFile) {
                        const file = files.find(f => pathsEqual(f.path, activeFile));
                        if (file && file.untracked !== true && ephemeral && pathsEqual(ephemeral.path, activeFile)) {
                            // The untracked file on screen just joined the
                            // watch list (Track, or a folder picked it up).
                            ephemeral = null;
                            selectFile(file.path, { push: false });
                        } else if (file && !file.deleted && !contentOverride) {
                            // Metadata-only broadcast (another file was added,
                            // activated, ...) — served from cache, and
                            // keepScroll stops it jumping to the top.
                            renderContent(file, true);
                            updateContentHeader(file);
                        } else if (file && file.deleted) {
                            contentOverride = true;
                            setViewKind('document');
                            content.innerHTML = `
                                <div class="welcome">
                                    <h1 class="has-text-danger">File Deleted</h1>
                                    <p>${escapeHtml(file.name)} has been deleted from disk.</p>
                                </div>
                            `;
                            updateContentHeader(null);
                        }
                    }
                    break;

                case 'inbox':
                    applyInbox(data);
                    break;

                case 'logs':
                    logs = data.logs || [];
                    renderLogList();
                    break;

                case 'log':
                    if (data.log) {
                        logs.push(data.log);
                        if (logs.length > 100) {
                            logs = logs.slice(-100);
                        }
                        renderLogList();
                    }
                    break;

                case 'update':
                    if (data.file) {
                        invalidateCache(data.file.path); // stale after an edit
                        const idx = files.findIndex(f => f.path === data.file.path);
                        if (idx >= 0) {
                            files[idx] = data.file;
                        } else {
                            files.push(data.file);
                        }
                        renderFileList();

                        if (data.file.path === activeFile) {
                            // Scroll is restored inside the fetch callback.
                            renderContent(data.file, true);
                        }
                    }
                    break;

                case 'removed':
                    files = files.filter(f => f.path !== data.path);
                    renderFileList();

                    if (data.path === activeFile) {
                        activeFile = null;
                        ephemeral = null;
                        syncUrl(null, false);
                        const remaining = files.filter(f => !f.deleted);
                        if (remaining.length > 0) {
                            selectFile(remaining[0].path, { push: false });
                        } else {
                            showWelcome();
                        }
                    }
                    break;
            }
        };

        ws.onclose = function() {
            setConnStatus('offline');

            setTimeout(function() {
                reconnectDelay = Math.min(reconnectDelay * 1.5, maxReconnectDelay);
                connect();
            }, reconnectDelay);
        };

        ws.onerror = function(err) {
            console.error('WebSocket error:', err);
            ws.close();
        };
    }

    // Sidebar resizer
    const sidebar = document.querySelector('.sidebar');
    const resizer = document.getElementById('sidebar-resizer');

    let isResizing = false;

    // Pointer capture keeps the drag on the resizer: with plain document
    // mouse listeners Firefox delivers the release to an HTML preview iframe
    // or PDF embed under the cursor, the top document never sees it, and the
    // sidebar keeps following the mouse on hover. Every way a drag can end
    // funnels into stopResize so it cannot get stuck.
    function stopResize() {
        if (!isResizing) return;
        isResizing = false;
        document.body.classList.remove('sidebar-resizing');
        resizer.classList.remove('dragging');
    }

    resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        isResizing = true;
        resizer.setPointerCapture(e.pointerId);
        document.body.classList.add('sidebar-resizing');
        resizer.classList.add('dragging');
        e.preventDefault();
    });

    resizer.addEventListener('pointermove', (e) => {
        if (!isResizing) return;
        // No button held means the release happened somewhere we never heard
        // about; end the drag rather than resize on hover.
        if (e.buttons === 0) {
            stopResize();
            return;
        }
        // Clamp to the CSS min/max-width so the edge follows the pointer
        // right up to the limit instead of freezing short of it.
        const newWidth = Math.min(600, Math.max(140, e.clientX));
        sidebar.style.width = newWidth + 'px';
    });

    resizer.addEventListener('pointerup', stopResize);
    resizer.addEventListener('pointercancel', stopResize);
    resizer.addEventListener('lostpointercapture', stopResize);
    window.addEventListener('blur', stopResize);

    showWelcome();
    connect();
})();
