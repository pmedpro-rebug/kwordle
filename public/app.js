'use strict';
(() => {
  const $app = document.getElementById('app');
  let me = null;

  // ---------- tiny helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  async function api(path, body) {
    const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status });
    return data;
  }
  function toast(msg, ms = 1500) {
    const t = h('div', { class: 'toast' }, msg);
    document.getElementById('toasts').append(t);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, ms);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch { prompt('Copy this link:', text); }
  }
  function navigate(path) { history.pushState({}, '', path); render(); }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (a) { e.preventDefault(); navigate(a.getAttribute('href')); }
  });
  window.addEventListener('popstate', render);

  // ---------- header ----------
  function drawNav() {
    const left = document.getElementById('nav-left');
    const right = document.getElementById('nav-right');
    left.replaceChildren(); right.replaceChildren();
    if (!me) return;
    const p = location.pathname;
    const link = (href, label) => h('a', { href, 'data-link': true, class: 'navbtn' + (p === href ? ' active' : '') }, label);
    left.append(link('/', 'Play'), link('/leaderboard', 'Leaderboard'));
    right.append(
      h('span', { class: 'who' }, me.moniker),
      me.role === 'admin' ? link('/admin', 'Admin') : link('/invites', 'Invite'),
      h('button', { class: 'navbtn', onclick: async () => { await api('/api/logout', {}); me = null; navigate('/'); } }, 'Log out'),
    );
  }

  // ---------- router ----------
  let cleanup = null;
  async function render() {
    if (cleanup) { cleanup(); cleanup = null; }
    const p = location.pathname;
    const join = p.match(/^\/join\/([\w-]+)$/);
    drawNav();
    if (join) return viewJoin(join[1]);
    if (!me) return viewLogin();
    if (p === '/leaderboard') return viewLeaderboard();
    if (p === '/invites') return viewInvites();
    if (p === '/admin') return me.role === 'admin' ? viewAdmin() : navigate('/');
    return viewGame();
  }

  // ---------- login ----------
  function viewLogin() {
    const hint = h('input', { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'e.g. pet', required: true });
    const answer = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Your answer', required: true });
    const error = h('div', { class: 'error' });
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); error.textContent = '';
      try { me = (await api('/api/login', { hint: hint.value, answer: answer.value })).user; navigate('/'); }
      catch (err) { error.textContent = err.message; }
    } },
      h('label', {}, 'Your hint word'), hint,
      h('label', {}, 'Its answer'), answer,
      error,
      h('button', { class: 'btn block', type: 'submit' }, 'Log in'),
    );
    $app.replaceChildren(h('section', { class: 'page narrow' },
      h('h2', {}, 'Welcome back'),
      h('p', { class: 'lede' }, 'Type the one-word hint you chose when you joined, then its answer.'),
      form,
      h('p', { class: 'note' }, 'New here? Kwordle is invite-only. Ask a member for an invite link.'),
    ));
    hint.focus();
  }

  // ---------- join (invite link) ----------
  async function viewJoin(token) {
    $app.replaceChildren(h('section', { class: 'page narrow' }, h('p', { class: 'lede' }, 'Checking your invite…')));
    const { status, role } = await api('/api/invite/' + token);
    if (status !== 'open') {
      $app.replaceChildren(h('section', { class: 'page narrow' },
        h('h2', {}, 'Invite link not valid'),
        h('p', { class: 'lede' }, status === 'used' ? 'This link has already been used. Each invite link works for one person only.' : 'This link has been revoked or does not exist.'),
        h('a', { href: '/', 'data-link': true, class: 'btn secondary' }, me ? 'Go to the game' : 'Log in instead'),
      ));
      return;
    }
    const moniker = h('input', { maxlength: 20, autocomplete: 'off', placeholder: 'e.g. WordNerd', required: true });
    const hint = h('input', { maxlength: 30, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'e.g. pet', required: true });
    const answer = h('input', { type: 'password', maxlength: 60, autocomplete: 'off', placeholder: 'e.g. biscuit', required: true });
    const answer2 = h('input', { type: 'password', maxlength: 60, autocomplete: 'off', placeholder: 'Type it again', required: true });
    const error = h('div', { class: 'error' });
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); error.textContent = '';
      if (/\s/.test(hint.value.trim())) return (error.textContent = 'Your hint must be one word, with no spaces.');
      if (answer.value.trim().toLowerCase() !== answer2.value.trim().toLowerCase()) return (error.textContent = 'The two answers do not match.');
      try {
        me = (await api('/api/join', { token, moniker: moniker.value, hint: hint.value, answer: answer.value })).user;
        toast(`Welcome, ${me.moniker}!`, 2500);
        navigate('/');
      } catch (err) { error.textContent = err.message; }
    } },
      h('label', {}, 'Moniker ', h('small', {}, '— shown on the leaderboard')), moniker,
      h('label', {}, 'Your hint word ', h('small', {}, '— one word; you type this to log in')), hint,
      h('label', {}, 'Answer to your hint ', h('small', {}, '— acts as your password')), answer,
      h('label', {}, 'Confirm answer'), answer2,
      error,
      h('button', { class: 'btn block', type: 'submit' }, role === 'admin' ? 'Create admin account' : 'Join Kwordle'),
    );
    $app.replaceChildren(h('section', { class: 'page narrow' },
      h('h2', {}, role === 'admin' ? 'Set up your admin account' : 'You’re invited to Kwordle'),
      h('p', { class: 'lede' }, 'No email or password needed. Pick a moniker, then a one-word hint and its answer. To log in later you’ll type the hint and the answer, so choose something you’ll remember and others won’t guess. Answers are not case-sensitive.'),
      form,
    ));
    moniker.focus();
  }

  // ---------- game ----------
  async function viewGame() {
    const data = await api('/api/game');
    let game = data.game, stats = data.stats;
    let current = '';
    let busy = false;
    const keyState = {};

    const rows = Array.from({ length: 6 }, () => h('div', { class: 'row' }, Array.from({ length: 5 }, () => h('div', { class: 'tile' }))));
    const board = h('div', { class: 'board' }, rows);
    const keys = {};
    const mkKey = (k) => {
      const label = k === 'enter' ? 'Enter' : k === 'back' ? '⌫' : k;
      const b = h('button', { class: 'key' + (k.length > 1 ? ' wide' : ''), 'data-key': k, type: 'button', 'aria-label': k, onclick: () => press(k) }, label);
      keys[k] = b;
      return b;
    };
    const keyboard = h('div', { class: 'keyboard' },
      h('div', { class: 'krow' }, [...'qwertyuiop'].map(mkKey)),
      h('div', { class: 'krow' }, h('div', { class: 'spacer' }), [...'asdfghjkl'].map(mkKey), h('div', { class: 'spacer' })),
      h('div', { class: 'krow' }, mkKey('enter'), [...'zxcvbnm'].map(mkKey), mkKey('back')),
    );
    $app.replaceChildren(h('section', { class: 'game' },
      h('p', { class: 'puzzle-meta' }, `Puzzle #${game.number} · ${game.day}`),
      h('div', { class: 'board-wrap' }, board),
      keyboard,
    ));

    const rank = { absent: 1, present: 2, correct: 3 };
    function paintKey(letter, state) {
      const l = letter.toLowerCase();
      if ((rank[state] || 0) > (rank[keyState[l]] || 0)) {
        keyState[l] = state;
        keys[l].classList.remove('absent', 'present', 'correct');
        keys[l].classList.add(state);
      }
    }
    function paintRow(i, word, result) {
      [...rows[i].children].forEach((t, j) => {
        t.textContent = word[j] || '';
        t.className = 'tile' + (word[j] ? ' filled' : '') + (result ? ' ' + result[j] : '');
      });
    }
    // restore earlier guesses
    game.guesses.forEach((g, i) => {
      paintRow(i, g, game.results[i]);
      [...g].forEach((ch, j) => paintKey(ch, game.results[i][j]));
    });
    if (game.status !== 'playing') setTimeout(() => showStats(game, stats), 400);

    function drawCurrent() {
      const i = game.guesses.length;
      if (i >= 6) return;
      [...rows[i].children].forEach((t, j) => {
        const ch = current[j] || '';
        if (t.textContent !== ch) { t.textContent = ch; t.className = 'tile' + (ch ? ' filled' : ''); }
      });
    }
    async function reveal(i, word, result) {
      const tiles = [...rows[i].children];
      for (let j = 0; j < 5; j++) {
        const t = tiles[j];
        t.classList.add('flip');
        setTimeout(() => { t.classList.remove('filled'); t.classList.add(result[j]); }, 250);
        await sleep(300);
      }
      await sleep(250);
      tiles.forEach((t) => t.classList.remove('flip'));
      [...word].forEach((ch, j) => paintKey(ch, result[j]));
    }
    function jitter(i) {
      const r = rows[i];
      r.classList.remove('jitter'); void r.offsetWidth; r.classList.add('jitter');
      setTimeout(() => r.classList.remove('jitter'), 1000);
    }
    async function submit() {
      const i = game.guesses.length;
      if (current.length < 5) { jitter(i); toast('Not enough letters'); return; }
      busy = true;
      try {
        const res = await api('/api/guess', { guess: current });
        if (res.invalid) { jitter(i); toast(res.message); return; }
        const word = current.toUpperCase();
        current = '';
        await reveal(i, word, res.result);
        game = res.game; stats = res.stats;
        if (game.status === 'won') {
          rows[i].classList.add('win');                 // green flash for 1 second
          await sleep(1000);
          rows[i].classList.remove('win');
          toast(['Genius', 'Magnificent', 'Impressive', 'Splendid', 'Great', 'Phew'][i], 1800);
          setTimeout(() => showStats(game, stats), 1200);
        } else if (game.status === 'lost') {
          toast(game.answer, 3000);
          setTimeout(() => showStats(game, stats), 1600);
        }
      } catch (err) { toast(err.message, 2500); }
      finally { busy = false; }
    }
    function press(k) {
      if (busy || game.status !== 'playing') return;
      if (k === 'enter') return submit();
      if (k === 'back') { current = current.slice(0, -1); return drawCurrent(); }
      if (/^[a-z]$/.test(k) && current.length < 5) { current += k; drawCurrent(); }
    }
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal-bg')) return;
      const k = e.key === 'Enter' ? 'enter' : e.key === 'Backspace' ? 'back' : e.key.toLowerCase();
      if (k === 'enter' || k === 'back' || /^[a-z]$/.test(k)) { e.preventDefault(); press(k); }
    };
    document.addEventListener('keydown', onKey);
    cleanup = () => document.removeEventListener('keydown', onKey);
  }

  function showStats(game, s) {
    const max = Math.max(1, ...s.distribution);
    const close = () => bg.remove();
    const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-label': 'Statistics' },
        h('button', { class: 'close', onclick: close, 'aria-label': 'Close' }, '×'),
        h('h3', {}, 'Statistics'),
        h('div', { class: 'stat-row' },
          [[s.played, 'Played'], [s.winPct, 'Win %'], [s.currentStreak, 'Current Streak'], [s.maxStreak, 'Max Streak']]
            .map(([v, l]) => h('div', {}, h('b', {}, v), h('span', {}, l)))),
        h('h3', {}, 'Guess distribution'),
        h('div', { class: 'dist' }, s.distribution.map((n, i) => h('div', { class: 'dist-row' },
          h('span', {}, i + 1),
          h('div', { class: 'dist-bar' + (game.status === 'won' && game.guesses.length === i + 1 ? ' hl' : ''), style: `width:${Math.max(7, (n / max) * 100)}%` }, n)))),
        game.answer ? h('p', { class: 'answer-reveal' }, "Today's word: ", h('b', {}, game.answer)) : null,
        h('p', { class: 'answer-reveal' }, 'A new Kwordle arrives at midnight.'),
        h('div', { style: 'display:flex;gap:8px;justify-content:center' },
          h('a', { href: '/leaderboard', 'data-link': true, class: 'btn', onclick: close }, 'See leaderboard')),
      ));
    document.body.append(bg);
  }

  // ---------- leaderboard ----------
  async function viewLeaderboard() {
    const data = await api('/api/leaderboard');
    let tab = 'all';
    const body = h('div', { class: 'card scroll' });
    const tabs = h('div', { class: 'tabs' });
    function draw() {
      tabs.replaceChildren(
        h('button', { class: 'navbtn' + (tab === 'all' ? ' active' : ''), onclick: () => { tab = 'all'; draw(); } }, 'All time'),
        h('button', { class: 'navbtn' + (tab === 'today' ? ' active' : ''), onclick: () => { tab = 'today'; draw(); } }, `Today (#${data.number})`),
      );
      if (tab === 'all') {
        body.replaceChildren(h('table', {},
          h('thead', {}, h('tr', {}, ['#', 'Player', 'Wins', 'Played', 'Win %', 'Avg guesses', 'Streak', 'Best'].map((t, i) => h('th', { class: i > 1 ? 'num' : '' }, t)))),
          h('tbody', {}, data.rows.map((r, i) => h('tr', { class: r.moniker === me.moniker ? 'me' : '' },
            h('td', {}, i + 1), h('td', {}, r.moniker),
            h('td', { class: 'num' }, r.wins), h('td', { class: 'num' }, r.played), h('td', { class: 'num' }, r.winPct),
            h('td', { class: 'num' }, r.avgGuesses ?? '–'), h('td', { class: 'num' }, r.currentStreak), h('td', { class: 'num' }, r.maxStreak)))),
        ));
      } else {
        const order = (r) => (!r.today ? 9 : r.today.status === 'won' ? r.today.tries : r.today.status === 'lost' ? 7 : 8);
        const rows = [...data.rows].sort((a, b) => order(a) - order(b) || a.moniker.localeCompare(b.moniker));
        body.replaceChildren(h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', {}, 'Result'))),
          h('tbody', {}, rows.map((r) => h('tr', { class: r.moniker === me.moniker ? 'me' : '' },
            h('td', {}, r.moniker),
            h('td', {}, !r.today ? h('span', { class: 'note' }, 'Not played yet')
              : r.today.status === 'won' ? h('span', { class: 'pill won' }, `Solved in ${r.today.tries}/6`)
              : r.today.status === 'lost' ? h('span', { class: 'pill lost' }, 'X/6')
              : h('span', { class: 'pill playing' }, `In progress (${r.today.tries}/6)`))))),
        ));
      }
    }
    draw();
    $app.replaceChildren(h('section', { class: 'page' },
      h('h2', {}, 'Leaderboard'),
      h('p', { class: 'lede' }, 'Ranked by total wins, then by fewest average guesses.'),
      tabs, body,
    ));
  }

  // ---------- member: request invite links ----------
  async function viewInvites() {
    const { requests } = await api('/api/requests/mine');
    const note = h('input', { maxlength: 140, placeholder: 'Who is it for? (optional, e.g. "my sister Ana")' });
    const error = h('div', { class: 'error' });
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); error.textContent = '';
      try { await api('/api/requests', { note: note.value }); toast('Request sent to the admin'); viewInvites(); }
      catch (err) { error.textContent = err.message; }
    } },
      h('label', {}, 'Note for the admin'), note, error,
      h('button', { class: 'btn', type: 'submit' }, 'Request an invite link'),
    );
    const list = requests.length ? h('div', { class: 'card scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Requested'), h('th', {}, 'Note'), h('th', {}, 'Status'))),
      h('tbody', {}, requests.map((r) => h('tr', {},
        h('td', {}, fmtDate(r.createdAt)),
        h('td', {}, r.note || h('span', { class: 'note' }, '—'),
          r.link && r.linkStatus === 'open' ? h('div', { class: 'linkbox' }, h('code', {}, r.link), h('button', { class: 'btn small', type: 'button', onclick: () => copy(r.link) }, 'Copy')) : null),
        h('td', {}, h('span', { class: 'pill ' + (r.linkStatus === 'used' ? 'used' : r.linkStatus === 'revoked' ? 'revoked' : r.status) },
          r.linkStatus === 'used' ? 'Link used' : r.linkStatus === 'revoked' ? 'Link revoked' : r.status === 'approved' ? 'Link ready' : r.status)),
      ))),
    )) : h('p', { class: 'note' }, 'No requests yet.');
    $app.replaceChildren(h('section', { class: 'page' },
      h('h2', {}, 'Invite a friend'),
      h('p', { class: 'lede' }, 'Ask the admin for a unique invite link. Once approved, the link appears below for you to share. Each link works for one new person, once.'),
      form,
      h('h3', {}, 'Your requests'),
      list,
    ));
  }

  // ---------- admin ----------
  async function viewAdmin() {
    const { members, requests, invites } = await api('/api/admin/overview');
    const act = async (path, msg) => {
      try { await api(path, {}); if (msg) toast(msg); viewAdmin(); } catch (err) { toast(err.message, 2500); }
    };
    const pending = requests.filter((r) => r.status === 'pending');
    const linkCell = (link, status) => status === 'open'
      ? h('div', { class: 'linkbox' }, h('code', {}, link), h('button', { class: 'btn small', type: 'button', onclick: () => copy(link) }, 'Copy'))
      : null;

    $app.replaceChildren(h('section', { class: 'page' },
      h('h2', {}, 'Admin'),
      h('p', { class: 'lede' }, `${members.length} member${members.length === 1 ? '' : 's'} · ${pending.length} pending request${pending.length === 1 ? '' : 's'}`),

      h('h3', {}, 'Create an invite link'),
      h('div', { class: 'card' },
        h('p', { class: 'note', style: 'margin:0 0 12px' }, 'Each link lets exactly one new person create an account.'),
        h('button', { class: 'btn small', onclick: async () => {
          try { const { link } = await api('/api/admin/invites', {}); await copy(link); viewAdmin(); } catch (err) { toast(err.message); }
        } }, 'Generate new link'),
      ),

      h('h3', {}, 'Invite requests'),
      requests.length ? h('div', { class: 'card scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'From'), h('th', {}, 'Note'), h('th', {}, 'Status'), h('th', {}, ''))),
        h('tbody', {}, requests.map((r) => h('tr', {},
          h('td', {}, r.by, h('div', { class: 'note' }, fmtDate(r.createdAt))),
          h('td', {}, r.note || h('span', { class: 'note' }, '—'), linkCell(r.link, r.linkStatus)),
          h('td', {}, h('span', { class: 'pill ' + (r.linkStatus === 'used' ? 'used' : r.status) }, r.linkStatus === 'used' ? 'used' : r.status)),
          h('td', {}, r.status === 'pending' ? h('div', { class: 'actions' },
            h('button', { class: 'btn small', onclick: () => act(`/api/admin/requests/${r.id}/approve`, 'Approved — link created') }, 'Approve'),
            h('button', { class: 'btn small secondary', onclick: () => act(`/api/admin/requests/${r.id}/decline`, 'Declined') }, 'Decline')) : null),
        ))),
      )) : h('p', { class: 'note' }, 'No requests yet.'),

      h('h3', {}, 'Invite links'),
      invites.length ? h('div', { class: 'card scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Created'), h('th', {}, 'Link'), h('th', {}, 'Status'), h('th', {}, ''))),
        h('tbody', {}, invites.map((i) => h('tr', {},
          h('td', {}, fmtDate(i.createdAt), i.forRequestBy ? h('div', { class: 'note' }, 'for ' + i.forRequestBy) : null),
          h('td', {}, linkCell(i.link, i.status) || h('span', { class: 'note' }, i.usedBy ? 'used by ' + i.usedBy : '—')),
          h('td', {}, h('span', { class: 'pill ' + i.status }, i.status)),
          h('td', {}, i.status === 'open' ? h('button', { class: 'btn small secondary', onclick: () => confirm('Revoke this link? It will stop working.') && act(`/api/admin/invites/${i.token}/revoke`, 'Link revoked') }, 'Revoke') : null),
        ))),
      )) : h('p', { class: 'note' }, 'No links yet.'),

      h('h3', {}, 'Members'),
      h('div', { class: 'card scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Moniker'), h('th', {}, 'Role'), h('th', {}, 'Joined'), h('th', {}, 'Invited by'), h('th', {}, ''))),
        h('tbody', {}, members.map((m) => h('tr', {},
          h('td', {}, m.moniker), h('td', {}, m.role), h('td', {}, fmtDate(m.createdAt)), h('td', {}, m.invitedBy || '—'),
          h('td', {}, m.role !== 'admin' ? h('button', { class: 'btn small danger', onclick: () => confirm(`Remove ${m.moniker}? Their account and scores will be deleted.`) && act(`/api/admin/members/${m.id}/remove`, 'Member removed') }, 'Remove') : null),
        ))),
      )),
    ));
  }

  // ---------- boot ----------
  api('/api/me').then((d) => { me = d.user; render(); }).catch(() => render());
})();
