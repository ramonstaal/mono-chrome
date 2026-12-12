/* MAINFRAME/READER — a phosphor-CRT text-only web reader. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const out = $('output');
  const input = $('input');
  const typedEl = $('typed');
  const cursorEl = $('cursor');
  const afterEl = $('typed-after');
  const canvas = $('matrix');

  const THEMES = {
    green: { cls: 'theme-green', label: 'P31 GREEN' },
    amber: { cls: 'theme-amber', label: 'P3 AMBER' },
    white: { cls: 'theme-white', label: 'P4 PAPER WHITE' },
  };
  const THEME_ALIASES = { p31: 'green', p3: 'amber', p4: 'white', paper: 'white', green: 'green', amber: 'amber', white: 'white' };
  const BAUDS = [300, 1200, 2400, 9600, 19200, 57600];

  const store = {
    get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  const loadJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const saveJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  // A shared link: index.html?url=en.wikipedia.org/wiki/VT100 opens that page after boot.
  const sharedUrl = (new URLSearchParams(location.search).get('url') || '').trim();

  const state = {
    theme: THEMES[store.get('mf.theme')] ? store.get('mf.theme') : 'green',
    upper: store.get('mf.upper') === '1',
    images: store.get('mf.images', '1') === '1',
    cols: [40, 64, 80, 132].includes(Number(store.get('mf.cols'))) ? Number(store.get('mf.cols')) : 132,
    visits: loadJSON('mf.visits', []),   // page history, newest first
    saved: loadJSON('mf.saved', []),     // offline copies, newest first
    doc: null,
    docEnd: null,                        // last output element belonging to the document
    sound: ['off', 'keys', 'all'].includes(store.get('mf.sound')) ? store.get('mf.sound') : 'off',
    find: { term: '', hits: [], i: -1 },
    gen: 0,          // bumps on every navigation; older renders see the change and stop
    booting: false,
    flash: null,     // short message shown in the status bar
    fsAsk: null,     // the "switch to full screen?" line while it awaits an answer
    baud: Number(store.get('mf.baud', 9600)) || 9600,
    busy: false,
    abort: null,
    history: [],
    hIdx: 0,
    backStack: [],
    url: null,
    title: null,
    links: [],
    bytes: 0,
    bootedAt: Date.now(),
    matrix: null,
  };

  let skip = false;      // Esc fast-forwards typing
  let stick = true;      // auto-scroll while the reader is at the bottom

  const sleep = (ms) => new Promise((r) => setTimeout(r, skip ? 0 : ms));
  const cps = () => state.baud / 10; // 8N1 ~ 10 bits per character

  /* ---------------- Output primitives ---------------- */

  const outCursor = document.createElement('span');
  outCursor.className = 'out-cursor';

  out.addEventListener('scroll', () => {
    stick = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  });

  function autoscroll() {
    if (stick) out.scrollTop = out.scrollHeight;
  }

  // While a page renders, command output is collected here instead of mixing into the page.
  let capture = null;

  function line(text = '', cls = 't-md') {
    const el = document.createElement('div');
    el.className = 'line ' + cls;
    el.textContent = text;
    if (capture) { capture.push(el); return el; }
    out.appendChild(el);
    autoscroll();
    return el;
  }

  function typeLine(text, cls = 't-md', speed = cps()) {
    const el = line('', cls);
    return typeInto(el, text, speed).then(() => el);
  }

  function typeInto(el, text, speed) {
    return new Promise((resolve) => {
      const node = document.createTextNode('');
      el.append(node, outCursor);
      if (skip || !text) { node.data = text; autoscroll(); return resolve(); }
      const gen = state.gen;
      let i = 0;
      let acc = 0;
      let last = performance.now();
      const step = (now) => {
        if (gen !== state.gen) return resolve();   // halted or replaced: stop mid-line
        if (skip) { node.data = text; autoscroll(); return resolve(); }
        acc += ((now - last) / 1000) * speed;
        last = now;
        const n = Math.floor(acc);
        if (n > 0) {
          if (state.sound === 'all') tick(0.25);
          acc -= n;
          i = Math.min(text.length, i + n);
          node.data = text.slice(0, i);
          autoscroll();
        }
        if (i >= text.length) return resolve();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  function rule(ch = '─') {
    return line(ch.repeat(240), 'rule');
  }

  // The share link for a page: this app's address with ?url=<page>.
  function shareLink(url) {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    // Slashes and colons are fine in a query string; leaving them unescaped keeps links readable.
    const page = encodeURIComponent(url.replace(/^https:\/\//i, '')).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
    return `${u.href}?url=${page}`;
  }

  // Keep the address bar pointing at the page on screen, so it can be copied and shared.
  function setShareUrl(url, title) {
    try { history.replaceState(null, '', shareLink(url)); } catch { /* file:// etc. */ }
    document.title = title ? `${title} · MAINFRAME/READER` : 'MAINFRAME/READER';
  }

  function clearScreen() {
    out.innerHTML = '';
    stick = true;
    state.docEnd = null;
    state.find = { term: '', hits: [], i: -1 };
    updateStatusBar();
  }

  function setBusy(b) {
    state.busy = b;
    document.body.classList.toggle('busy', b);
    if (!b) { outCursor.remove(); skip = false; state.abort = null; }
  }

  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------------- Status bar ---------------- */

  function updateStatusBar() {
    const host = state.url ? new URL(state.url).host.toUpperCase() : 'MAINFRAME/READER V1.0';
    $('sb-left').textContent = host;
    const f = state.find;
    $('sb-mid').textContent = state.flash && Date.now() < state.flash.until
      ? state.flash.text
      : f.term
      ? `FIND "${f.term.toUpperCase()}": ${f.hits.length ? `${f.i + 1}/${f.hits.length}` : 'NONE'}  ·  F3 NEXT  ·  ⇧F3 PREV`
      : `${THEMES[state.theme].label}  ·  ${state.cols} COL  ·  ${state.baud} BAUD`;
    const d = new Date();
    $('sb-right').textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  }
  setInterval(updateStatusBar, 1000);

  /* ---------------- Column mode (screen resolution) ---------------- */

  const COLS = [40, 64, 80, 132];

  // Width of one character as a fraction of the font size, measured in the font in use.
  function charRatio() {
    const probe = document.createElement('span');
    probe.textContent = 'M'.repeat(100);
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font-size:100px;font-family:inherit';
    document.body.appendChild(probe);
    const r = probe.getBoundingClientRect().width / 10000;
    probe.remove();
    return r || 0.5;
  }

  // Size the base font so a line of body text holds `state.cols` characters (VT100 had 80 and 132-column modes; 132 is the default here).
  function fitColumns() {
    const cs = getComputedStyle(out);
    const avail = out.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const px = Math.max(14, Math.min(72, avail / (state.cols * charRatio())));
    document.documentElement.style.fontSize = `${px.toFixed(2)}px`;
  }
  window.addEventListener('resize', fitColumns);
  document.addEventListener('fullscreenchange', () => requestAnimationFrame(fitColumns));

  function setCols(n) {
    state.cols = n;
    store.set('mf.cols', String(n));
    fitColumns();
    updateStatusBar();
  }

  /* ---------------- Settings ---------------- */

  // Map the 4 brightness steps of the image filter onto the theme's palette.
  function updatePhosphorFilter() {
    const css = getComputedStyle(document.body);
    const rgb = ['--void', '--dim', '--text', '--bright'].map((v) => {
      const hex = css.getPropertyValue(v).trim().replace('#', '');
      return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    });
    ['r', 'g', 'b'].forEach((c, i) => {
      $('ph-' + c).setAttribute('tableValues', rgb.map((x) => x[i].toFixed(3)).join(' '));
    });
  }

  function applyTheme(name) {
    state.theme = name;
    document.body.classList.remove(...Object.values(THEMES).map((t) => t.cls));
    document.body.classList.add(THEMES[name].cls);
    store.set('mf.theme', name);
    updatePhosphorFilter();
    updateStatusBar();
  }

  function applyUpper(on) {
    state.upper = on;
    document.body.classList.toggle('upper', on);
    store.set('mf.upper', on ? '1' : '0');
    updateStatusBar();
  }

  /* ---------------- Boot sequence ---------------- */

  async function boot() {
    state.booting = true;
    setBusy(true);
    document.body.classList.add('booting');
    clearScreen();
    const fast = 900;
    await typeLine('MDS-31 PHOSPHOR TERMINAL SUBSYSTEM   ROM BIOS V3.1.0', 'hi', fast);
    await typeLine('(C) 1983 MAINFRAME DATA SYSTEMS. ALL RIGHTS RESERVED.', 't-md', fast);
    line('');
    await sleep(250);

    const mem = line('', 't-md');
    for (let k = 0; k <= 4096; k += 64) {
      mem.textContent = `MEMORY TEST ........... ${String(k).padStart(4, '0')}K`;
      autoscroll();
      await sleep(12);
    }
    mem.textContent += '  OK';

    const checks = [
      ['CPU  MC68000 @ 8 MHZ ....', 'OK'],
      ['FPU  MC68881 ............', 'OK'],
      ['CRT CONTROLLER 6845 .....', 'OK'],
      [`PHOSPHOR ${THEMES[state.theme].label} `.padEnd(25, '.'), 'OK'],
      ['KEYBOARD LK201 ..........', 'OK'],
      [`SERIAL LINE ${String(state.baud).padStart(5, ' ')} 8N1 ...`, 'OK'],
      ['TCP/IP GATEWAY (PROXY) ..', 'OK'],
      ['TEXT RENDERER (3 SIZES) .', 'OK'],
      ['RASTER IMAGES 4-SHADE ...', state.images ? 'OK' : 'OFF'],
    ];
    for (const [label, ok] of checks) {
      const el = await typeLine(label + ' ', 't-md', fast);
      await sleep(120 + Math.random() * 180);
      outCursor.remove();
      el.append(ok);
    }
    line('');
    await sleep(200);
    await typeLine('MAINFRAME/READER READY.', 'bloom', fast);
    await typeLine('ENTER A WEB ADDRESS (E.G. EXAMPLE.COM) TO READ IT, OR TYPE HELP.', 'hi', fast);
    await typeLine(`PRESS ${MENU_KEY} FOR THE SYSTEM MENU, OR TYPE EXPLORE FOR SUGGESTED PAGES.`, 'hi', fast);
    line('');
    state.booting = false;
    setBusy(false);
    document.body.classList.remove('booting');
    askFullscreen();
  }

  /* ---------------- Full screen ---------------- */

  // Browsers only allow full screen from a key press or click, so the app asks.
  const fsSupported = () => !!(document.fullscreenEnabled && document.documentElement.requestFullscreen);
  const fsAskAtStart = () => store.get('mf.fsask', '1') === '1';

  function enterFullscreen() {
    if (!fsSupported()) return Promise.resolve(false);
    // Called straight from the key or click handler, so the browser accepts it.
    return document.documentElement.requestFullscreen({ navigationUI: 'hide' })
      .then(() => {
        // Chromium: let Esc reach the app (stop loading etc.); hold Esc to leave full screen.
        navigator.keyboard?.lock?.(['Escape']).catch(() => {});
        return true;
      })
      .catch(() => false);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen(); return 'FULL SCREEN OFF.'; }
    if (!fsSupported()) return '?FULL SCREEN IS NOT AVAILABLE IN THIS BROWSER.';
    enterFullscreen();
    return 'FULL SCREEN ON. HOLD ESC OR TYPE FULLSCREEN TO LEAVE.';
  }

  function askFullscreen() {
    if (sharedUrl) return; // a shared page opens straight away instead
    if (!fsSupported() || document.fullscreenElement || !fsAskAtStart()) return;
    const el = line('', 'bloom');
    el.innerHTML = 'SWITCH TO FULL SCREEN?  <span class="choice" data-fs="y">[Y] YES</span>  <span class="choice" data-fs="n">[N] NO</span>';
    state.fsAsk = el;
  }

  function answerFullscreen(yes) {
    const el = state.fsAsk;
    state.fsAsk = null;
    el.textContent = `SWITCH TO FULL SCREEN? ${yes ? 'YES' : 'NO'}`;
    if (yes) enterFullscreen().then((ok) => { if (!ok) line('?FULL SCREEN WAS REFUSED BY THE BROWSER.', 'inv'); });
    else line('TYPE FULLSCREEN ANY TIME TO SWITCH. TURN THIS QUESTION OFF IN THE MENU (SETTINGS).', 'dimtx');
  }

  /* ---------------- Commands ---------------- */

  const HELP = [
    ['<ADDRESS>', 'OPEN A WEB PAGE IN READER VIEW (E.G. EN.WIKIPEDIA.ORG/WIKI/VT100)'],
    ['OPEN <ADDRESS>', 'SAME AS ABOVE'],
    ['GO <N> | <N>', 'FOLLOW LINK [N] ON THE CURRENT PAGE'],
    ['LINKS', 'LIST LINKS ON THE CURRENT PAGE'],
    ['BACK', 'RETURN TO THE PREVIOUS PAGE'],
    ['RELOAD', 'LOAD THE CURRENT PAGE AGAIN'],
    ['SAVE', 'SAVE THE CURRENT PAGE FOR OFFLINE READING'],
    ['SHARE', 'COPY A LINK THAT OPENS THIS PAGE IN THE READER'],
    ['MENU', 'OPEN THE SYSTEM MENU (ALSO F10 OR ALT/⌥+M)'],
    ['EXPLORE', 'SUGGESTED PAGES: MAINFRAMES, TERMINALS, MSX...'],
    ['HISTORY | SAVED | CONTENTS', 'OPEN THE MENU ON THAT TAB'],
    ['FIND <TEXT> | /TEXT', 'HIGHLIGHT TEXT ON THE PAGE (F3 / CTRL+G NEXT)'],
    ['EXPORT', 'DOWNLOAD SAVED PAGES + HISTORY AS A BACKUP FILE'],
    ['IMPORT', 'LOAD A BACKUP FILE'],
    ['SOUND [OFF|KEYS|ALL]', 'KEYBOARD CLICKS / ALSO WHILE TEXT TYPES'],
    ['FULLSCREEN | FS', 'TOGGLE FULL SCREEN'],
    ['COLS [40|64|80|132]', 'SCREEN WIDTH IN CHARACTERS (TEXT SIZE)'],
    ['HELP', 'SHOW THIS LIST'],
    ['STATUS', 'SHOW SYSTEM STATUS'],
    ['CLEAR', 'CLEAR THE SCREEN (CTRL+L)'],
    ['THEME [GREEN|AMBER|WHITE]', 'SWITCH PHOSPHOR: P31 GREEN, P3 AMBER, P4 PAPER WHITE'],
    ['UPPER', 'TOGGLE UPPERCASE DISPLAY'],
    ['IMAGES [ON|OFF]', 'SHOW OR HIDE 4-SHADE PHOSPHOR IMAGES'],
    ['BAUD [300..57600]', 'SET LINE SPEED (PAGE RENDER RATE)'],
    ['MATRIX', 'DIGITAL RAIN. ANY KEY TO EXIT'],
    ['PRINCE', 'PLAY PRINCE OF PERSIA (PRINCEJS.COM)'],
    ['GAMES', 'LIST GAMES'],
    ['REBOOT', 'RUN THE BOOT SEQUENCE AGAIN'],
  ];

  const commands = {
    help() {
      line('AVAILABLE COMMANDS', 'bloom');
      HELP.forEach(([c, d]) => line(`  ${c.padEnd(27, ' ')} ${d}`, 't-md'));
      line('  KEYS: F10 OR ALT/⌥+M MENU · ↑/↓ PREVIOUS COMMANDS · PGUP/PGDN SCROLL · ESC STOPS LOADING', 'dimtx');
    },

    status() {
      const up = Math.floor((Date.now() - state.bootedAt) / 1000);
      const hms = [up / 3600, (up % 3600) / 60, up % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
      const fontPx = parseFloat(document.documentElement.style.fontSize) || 22;
      const rows = [
        ['UPTIME', hms],
        ['PHOSPHOR', THEMES[state.theme].label],
        ['LINE SPEED', `${state.baud} BAUD (${cps()} CPS)`],
        ['CASE', state.upper ? 'UPPER' : 'MIXED'],
        ['IMAGES', state.images ? 'ON (4-SHADE)' : 'OFF'],
        ['SOUND', state.sound.toUpperCase()],
        ['FULL SCREEN', document.fullscreenElement ? 'ON' : fsSupported() ? 'OFF' : 'NOT AVAILABLE'],
        ['SAVED PAGES', `${state.saved.length} (${kb((localStorage.getItem('mf.saved') || '').length)})`],
        ['DOCUMENT', state.url || 'NONE'],
        ['RECEIVED', state.url ? `${state.bytes.toLocaleString('en-US')} BYTES` : '-'],
        ['LINKS', String(state.links.length)],
        ['BACK STACK', `${state.backStack.length} PAGE(S)`],
        ['DISPLAY', `${window.innerWidth}x${window.innerHeight} PX · ${state.cols} COLUMNS @ ${fontPx.toFixed(0)}PX`],
        ['HOST MEMORY', navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'UNKNOWN'],
        ['NETWORK', navigator.onLine ? 'ONLINE' : 'OFFLINE'],
      ];
      line('SYSTEM STATUS', 'bloom');
      rows.forEach(([k, v]) => line(`  ${k.padEnd(12, '.')}.. ${v}`, 't-md'));
    },

    clear() { clearScreen(); },

    theme(arg) {
      let name;
      if (!arg) {
        const order = Object.keys(THEMES);
        name = order[(order.indexOf(state.theme) + 1) % order.length];
      } else {
        name = THEME_ALIASES[arg.toLowerCase()];
        if (!name) return line(`?UNKNOWN PHOSPHOR "${arg.toUpperCase()}". USE GREEN, AMBER OR WHITE.`, 'inv');
      }
      applyTheme(name);
      line(`PHOSPHOR SET TO ${THEMES[name].label}.`, 'hi');
    },

    images(arg) {
      const a = (arg || '').toLowerCase();
      if (a && a !== 'on' && a !== 'off') return line('?USAGE: IMAGES [ON|OFF]', 'inv');
      state.images = a ? a === 'on' : !state.images;
      store.set('mf.images', state.images ? '1' : '0');
      line(`IMAGES ${state.images ? 'ON' : 'OFF'}.${state.url ? ' TYPE RELOAD TO APPLY.' : ''}`, 'hi');
    },

    menu() { openMenu(); },

    // Games play in a frame over the screen, loaded from their own sites (see games/).
    prince() { return commands.play('prince'); },
    play(arg) {
      const id = (arg || '').toLowerCase();
      if (!window.MainframeGames?.has(id)) return commands.games();
      if (state.busy) stopLoading();
      line(`LOADING ${window.MainframeGames.list().find((g) => g.id === id).title}... ESC OR [CLOSE] TO RETURN.`, 'hi');
      window.MainframeGames.open(id);
    },
    games() {
      const list = window.MainframeGames?.list() || [];
      if (!list.length) return line('?NO GAMES INSTALLED.', 'inv');
      line('GAMES', 'bloom');
      list.forEach((g) => line(`  ${g.id.toUpperCase().padEnd(10)} ${g.title} (${g.credit})`, 't-md'));
      line('  TYPE THE NAME TO PLAY. THE GAME LOADS FROM ITS OWN SITE.', 'dimtx');
    },

    cols(arg) {
      const n = Number(arg);
      if (!arg) {
        setCols(COLS[(COLS.indexOf(state.cols) + 1) % COLS.length]);
      } else if (!COLS.includes(n)) {
        return line(`?USAGE: COLS ${COLS.join('|')}`, 'inv');
      } else {
        setCols(n);
      }
      line(`DISPLAY SET TO ${state.cols} COLUMNS.`, 'hi');
    },

    fullscreen() {
      const msg = toggleFullscreen();
      line(msg, msg.startsWith('?') ? 'inv' : 'hi');
    },

    find(arg) {
      if (!arg) {
        if (!state.find.hits.length) return line('?USAGE: FIND <TEXT>  (OR /TEXT)', 'inv');
        return findStep(1);
      }
      const n = findInPage(arg.trim());
      if (!n) line(`?"${arg.trim().toUpperCase()}" NOT FOUND${state.docEnd ? ' ON THIS PAGE' : ''}.`, 'inv');
    },
    next() { return commands.find(''); },

    sound(arg) {
      const a = (arg || '').toLowerCase();
      const modes = ['off', 'keys', 'all'];
      if (a && !modes.includes(a)) return line('?USAGE: SOUND [OFF|KEYS|ALL]', 'inv');
      setSound(a || modes[(modes.indexOf(state.sound) + 1) % modes.length]);
      line(`SOUND: ${state.sound.toUpperCase()}.`, 'hi');
    },

    export() {
      const r = exportSaved();
      line(r.msg, r.ok ? 'hi' : 'inv');
    },
    import() {
      importPicker.click();
      line('SELECT A MAINFRAME/READER BACKUP FILE (.JSON)...', 'dimtx');
    },
    explore() { openMenu(tabIndex('EXPLORE')); },
    history() { openMenu(tabIndex('HISTORY')); },
    saved() { openMenu(tabIndex('SAVED')); },
    contents() { openMenu(tabIndex('CONTENTS')); },
    share() {
      if (!state.url) return line('?NO PAGE TO SHARE. OPEN ONE FIRST.', 'inv');
      const link = shareLink(state.url);
      const done = (copied) => {
        if (copied) flashOrLine('LINK COPIED TO CLIPBOARD:', link);
        else flashOrLine('SHARE THIS LINK:', link);
      };
      navigator.clipboard?.writeText(link).then(() => done(true), () => done(false)) ?? done(false);
    },

    save() {
      const r = savePage();
      line(r.msg, r.ok ? 'hi' : 'inv');
    },

    upper() {
      applyUpper(!state.upper);
      line(`DISPLAY CASE: ${state.upper ? 'UPPER' : 'MIXED'}.`, 'hi');
    },

    baud(arg) {
      const n = Number(arg);
      if (!arg) return line(`LINE SPEED IS ${state.baud} BAUD. OPTIONS: ${BAUDS.join(', ')}.`, 'hi');
      if (!BAUDS.includes(n)) return line(`?INVALID RATE. OPTIONS: ${BAUDS.join(', ')}.`, 'inv');
      state.baud = n;
      store.set('mf.baud', String(n));
      updateStatusBar();
      line(`LINE SPEED SET TO ${n} BAUD.`, 'hi');
    },

    matrix() { startMatrix(); },

    reboot() { state.bootedAt = Date.now(); return boot(); },

    open(arg) {
      if (!arg) return line('?USAGE: OPEN <ADDRESS>', 'inv');
      return openUrl(arg);
    },

    go(arg) {
      const n = parseInt(arg, 10);
      const link = state.links[n - 1];
      if (!link) return line(state.links.length ? `?NO LINK [${arg}]. VALID: 1-${state.links.length}.` : '?NO LINKS ON SCREEN.', 'inv');
      return openUrl(link.href);
    },

    links() {
      if (!state.links.length) return line('?NO LINKS ON SCREEN.', 'inv');
      printLinks();
    },

    back() {
      const prev = state.backStack.pop();
      if (!prev) return line('?NOTHING TO GO BACK TO.', 'inv');
      return openUrl(prev, { push: false });
    },

    reload() {
      if (!state.url) return line('?NO DOCUMENT LOADED.', 'inv');
      return openUrl(state.url, { push: false });
    },
  };
  commands.link = commands.go;
  commands.fs = commands.fullscreen;
  commands.cls = commands.clear;
  commands['?'] = commands.help;

  async function run(raw) {
    const text = raw.trim();
    line(`USER@MAINFRAME:~$ ${text}`, 'echo');
    if (!text) return;
    state.history.push(text);
    state.hIdx = state.history.length;
    return dispatch(text);
  }

  // Commands typed while a page is still rendering. Navigation takes over as usual;
  // anything else runs at once and its output goes to the status bar or a pop-up.
  async function runDuringRender(raw) {
    const text = raw.trim();
    if (!text) return;
    if (isNavigation(text)) return run(text);
    state.history.push(text);
    state.hIdx = state.history.length;

    const cmd = text.split(/\s+/)[0].toLowerCase();
    if (cmd === 'clear' || cmd === 'cls') { await stopLoading(); clearScreen(); return; }
    if (cmd === 'reboot') { await stopLoading(); return commands.reboot(); }

    capture = [];
    let lines;
    try { dispatch(text); } finally { lines = capture; capture = null; }
    if (lines.length === 1) flash(lines[0].textContent);
    else if (lines.length > 1) showPopup(text, lines);
  }

  // The share result arrives after the clipboard answers, so pick output by state at that moment.
  function flashOrLine(msg, link) {
    if (state.busy) {
      capture = [];
      line(msg, 'hi');
      line(link, 't-md');
      const els = capture;
      capture = null;
      return showPopup('SHARE', els);
    }
    line(msg, 'hi');
    line(link, 't-md');
  }

  function flash(text) {
    state.flash = { text, until: Date.now() + 3500 };
    updateStatusBar();
    setTimeout(updateStatusBar, 3600);
  }

  // Stop the page that is loading without starting a new one.
  async function stopLoading() {
    if (!state.busy) return;
    state.gen++;
    skip = true;
    state.abort?.abort();
    await new Promise((r) => setTimeout(r, 120));
    setBusy(false);
  }

  // Esc while a page types out: freeze it exactly where it is.
  async function haltRender() {
    await stopLoading();
    outCursor.remove();
    state.docEnd = out.lastElementChild;
    line('-- TRANSFER HALTED BY OPERATOR --  RELOAD TO READ THE REST', 'inv');
  }

  function dispatch(text) {
    const [head, ...rest] = text.split(/\s+/);
    const cmd = head.toLowerCase();
    const arg = rest.join(' ');

    if (/^\d+$/.test(cmd)) return commands.go(cmd);
    if (text.startsWith('/')) return commands.find(text.slice(1));
    if (Object.hasOwn(commands, cmd)) return commands[cmd](arg);
    if (looksLikeUrl(text)) return openUrl(text);
    line(`?SYNTAX ERROR: "${head.toUpperCase()}" IS NOT A COMMAND. TYPE HELP.`, 'inv');
  }

  const isNavigation = (raw) => {
    const t = raw.trim();
    return looksLikeUrl(t) || /^(\d+|(go|link|open)\s+\S+|back|reload)$/i.test(t);
  };

  const looksLikeUrl = (s) => !/\s/.test(s) && (/^https?:\/\//i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s));

  /* ---------------- Network ---------------- */

  // Browsers block cross-origin reads, so pages are fetched through
  // Jina Reader (r.jina.ai), a public relay that needs no key or sign-up.
  const ROUTES = [
    { name: 'JINA', url: (u) => `https://r.jina.ai/${u}`, headers: { 'X-Return-Format': 'html' } },
  ];

  async function fetchPage(url, signal, onRoute) {
    let lastErr = new Error('NO ROUTE');
    for (const route of ROUTES) {
      if (signal.aborted) break;
      onRoute(route.name);
      const ctrl = new AbortController();
      const kill = () => ctrl.abort();
      const timer = setTimeout(kill, 30000);
      signal.addEventListener('abort', kill);
      try {
        const res = await fetch(route.url(url), { signal: ctrl.signal, headers: route.headers || {} });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.text();
        if (body.length < 40) throw new Error('EMPTY RESPONSE');
        return body;
      } catch (e) {
        lastErr = e;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', kill);
      }
    }
    if (signal.aborted) throw new Error('ABORTED BY OPERATOR');
    throw lastErr;
  }

  /* ---------------- Reader extraction ---------------- */

  const BLOCK_SEL = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,dt,dd,figcaption';

  // Pick the srcset candidate closest to (but not above) ~900px wide.
  function pickSrc(srcset) {
    if (!srcset) return null;
    const c = srcset.split(/,\s+/).map((part) => {
      const [u, d = ''] = part.trim().split(/\s+/);
      return { u, w: parseFloat(d) || 0 };
    }).filter((x) => x.u);
    if (!c.length) return null;
    const fit = c.filter((x) => x.w && x.w <= 900).sort((a, b) => b.w - a.w)[0];
    return (fit || c[0]).u;
  }

  function imageInfo(img, base) {
    const w = parseInt(img.getAttribute('width'), 10) || 0;
    const h = parseInt(img.getAttribute('height'), 10) || 0;
    if ((w && w < 64) || (h && h < 64)) return null; // icons, spacers, tracking pixels
    const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset')
      || img.closest('picture')?.querySelector('source[srcset]')?.getAttribute('srcset');
    let src = pickSrc(srcset) || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || img.getAttribute('src');
    if (!src || src.startsWith('data:')) return null;
    try { src = new URL(src, base).href; } catch { return null; }
    if (!/^https?:/i.test(src)) return null;
    return { src, alt: (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim() };
  }

  function extract(html, pageUrl) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
    let base = pageUrl;
    try { if (baseHref) base = new URL(baseHref, pageUrl).href; } catch { /* keep pageUrl */ }

    doc.querySelectorAll(
      'script,style,noscript,svg,canvas,iframe,form,button,select,template,nav,aside,dialog,' +
      '[hidden],[aria-hidden="true"],[role="navigation"],.visually-hidden,.sr-only,.screen-reader-text,[class*="VisuallyHidden"],[role="banner"],[role="contentinfo"],.mw-editsection,.reference,.navbox'
    ).forEach((n) => n.remove());
    doc.querySelectorAll('header,footer').forEach((n) => { if (!n.closest('article,main')) n.remove(); });

    const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content');
    const title = (ogTitle || doc.title || new URL(pageUrl).host).replace(/\s+/g, ' ').trim();

    // Pick the element holding most of the prose.
    const pText = (el) => [...el.querySelectorAll('p')].reduce((n, p) => n + p.textContent.length, 0);
    const body = doc.body || doc.documentElement;
    const total = pText(body) || 1;
    let root = body;
    let best = 0;
    doc.querySelectorAll('article,main,[role="main"],#content,#main,.post,.article,.entry-content,#mw-content-text').forEach((el) => {
      const s = pText(el);
      if (s > best) { best = s; root = el; }
    });
    if (best < total * 0.4) root = body;

    const links = [];
    const linkIndex = new Map();
    const blocks = [];
    let prev = '';

    const seenImages = new Set();
    for (const el of root.querySelectorAll(BLOCK_SEL + ',img')) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'img') {
        const info = !el.closest('pre') && seenImages.size < 40 && imageInfo(el, base);
        if (info && !seenImages.has(info.src)) {
          seenImages.add(info.src);
          blocks.push({ kind: 'img', size: 'md', text: '', ...info });
        }
        continue;
      }
      if (tag !== 'pre' && el.querySelector(BLOCK_SEL)) continue; // containers: use the leaves
      if (el.closest('pre') && tag !== 'pre') continue;

      const raw = el.textContent.replace(/\s+/g, ' ').trim();
      if (!raw) continue;

      // Drop link farms (menus, tag clouds).
      const linkLen = [...el.querySelectorAll('a')].reduce((n, a) => n + a.textContent.trim().length, 0);
      if ((tag === 'li' || tag === 'dd') && raw.length < 80 && linkLen / raw.length > 0.8) continue;

      // Mark each link as \u0001label\u0002n\u0003 so it can be numbered and made clickable.
      // A block sitting inside a link (e.g. a headline wrapped in <a>) becomes one link itself.
      const outer = el.parentElement?.closest('a[href]');
      const anchors = [...el.querySelectorAll('a[href]')];
      if (outer && !anchors.length) {
        const inner = doc.createElement('a');
        inner.setAttribute('href', outer.getAttribute('href'));
        inner.append(...el.childNodes);
        el.append(inner);
        anchors.push(inner);
      }

      anchors.forEach((a) => {
        const label = a.textContent.replace(/\s+/g, ' ').trim();
        if (!label) return;
        let href;
        try { href = new URL(a.getAttribute('href'), base).href; } catch { return; }
        if (!/^https?:/i.test(href) || href.split('#')[0] === pageUrl.split('#')[0]) return;
        let n = linkIndex.get(href);
        if (!n) {
          links.push({ href, label });
          n = links.length;
          linkIndex.set(href, n);
        }
        a.prepend(doc.createTextNode('\u0001'));
        a.append(doc.createTextNode(`\u0002${n}\u0003`));
      });

      let text = tag === 'pre' ? el.textContent.replace(/\n+$/, '') : el.textContent.replace(/\s+/g, ' ').trim();
      if (text === prev) continue;
      prev = text;

      let size = 'md';
      let kind = 'para';
      if (tag === 'h1') size = 'xl';
      else if (tag === 'h2' || tag === 'h3') size = 'lg';
      else if (/^h[4-6]$/.test(tag)) kind = 'h';
      else if (tag === 'li' || tag === 'dd') { kind = 'li'; text = (tag === 'li' ? '* ' : '  ') + text; }
      else if (tag === 'pre') kind = 'pre';
      else if (tag === 'blockquote' || el.closest('blockquote')) kind = 'quote';

      const plain = text.replace(/\u0001/g, '').replace(/\u0002(\d+)\u0003/g, ' [$1]');
      blocks.push({ size, kind, text: plain, marked: text });
      if (blocks.length >= 600) break;
    }

    // Avoid printing the title twice.
    if (blocks[0]?.size === 'xl' && title.toLowerCase().includes(blocks[0].text.replace(/\s*\[\d+\]/g, '').toLowerCase())) {
      blocks.shift();
    }

    return { title, blocks, links, imageCount: seenImages.size };
  }

  /* ---------------- Page loading ---------------- */

  // Start a new navigation, stopping whatever page is still downloading or typing out.
  async function takeOver() {
    const gen = ++state.gen;
    if (state.busy) {
      skip = true;               // fast-forward pending typing, sleeps, image sweeps
      state.abort?.abort();      // cancel a download in flight
      await new Promise((r) => setTimeout(r, 120)); // let the old render notice and unwind
      if (gen !== state.gen) return gen;
      skip = false;
    }
    setBusy(true);
    return gen;
  }
  const stale = (gen) => gen !== state.gen;

  async function openUrl(raw, { push = true } = {}) {
    let url = raw.trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try { url = new URL(url).href; } catch { return line('?BAD ADDRESS.', 'inv'); }
    const host = new URL(url).host.toUpperCase();

    const gen = await takeOver();
    if (stale(gen)) return;
    const ctrl = new AbortController();
    state.abort = ctrl;

    clearScreen();
    await typeLine(`ATDT ${host}`, 'hi', 120);
    if (stale(gen)) return;
    await typeLine('CONNECT ' + state.baud, 't-md', 300);
    if (stale(gen)) return;

    // Animated progress while the request is in flight.
    const prog = line('', 't-md');
    const spin = '|/-\\';
    let route = '';
    let tick = 0;
    const t0 = performance.now();
    const timer = setInterval(() => {
      tick++;
      const w = 24;
      const pos = tick % (w * 2);
      const p = pos < w ? pos : w * 2 - pos;
      const bar = '░'.repeat(w).split('');
      for (let i = p; i < Math.min(w, p + 4); i++) bar[i] = '█';
      prog.textContent = `${spin[tick % 4]} RECEIVING VIA ${route.padEnd(8)} [${bar.join('')}] ${((performance.now() - t0) / 1000).toFixed(1)}S`;
    }, 90);

    let html;
    try {
      html = await fetchPage(url, ctrl.signal, (name) => { route = name; });
    } catch (e) {
      clearInterval(timer);
      if (stale(gen)) return; // replaced by a newer navigation
      prog.textContent = '';
      if (ctrl.signal.aborted) {
        line('?TRANSFER CANCELLED BY OPERATOR.', 'inv');
        line('PRESS ↑ THEN ENTER TO RETRY.', 'dimtx');
      } else {
        line(`?CARRIER LOST: ${String(e.message || e).toUpperCase()}`, 'inv');
        line(/429/.test(e.message)
          ? 'RELAY RATE LIMIT REACHED. WAIT A MINUTE AND TRY AGAIN.'
          : 'THE SITE MAY BLOCK THE RELAY, OR THE NETWORK IS DOWN. TRY ANOTHER ADDRESS.', 'dimtx');
      }
      setBusy(false);
      updateStatusBar();
      return;
    }
    clearInterval(timer);
    if (stale(gen)) return;
    state.abort = null; // from here on, Esc halts the render where it is
    prog.textContent = `RECEIVED ${html.length.toLocaleString('en-US')} BYTES IN ${((performance.now() - t0) / 1000).toFixed(1)}S. PARSING...`;

    const doc = extract(html, url);
    await sleep(350);
    if (stale(gen)) return;
    await showDocument(doc, url, { push, bytes: html.length, gen });
  }

  // Render an extracted document (freshly fetched, or a saved copy from disk).
  async function showDocument(doc, url, { push = true, bytes = 0, fromDisk = false, gen = state.gen } = {}) {
    setBusy(true);
    if (push && state.url && state.url !== url) state.backStack.push(state.url);
    state.url = url;
    state.title = doc.title;
    state.links = doc.links;
    state.bytes = bytes;
    state.doc = doc;
    addVisit(url, doc.title);
    setShareUrl(url, doc.title);
    updateStatusBar();
    clearScreen();
    stick = false; // keep the view at the top while the page types out; scroll down to follow it

    await typeLine(doc.title, 't-xl');
    if (stale(gen)) return;
    line(fromDisk ? `${url}  · SAVED COPY` : url, 'dimtx');
    rule();

    if (!doc.blocks.length) {
      line('?NO READABLE TEXT FOUND. THE PAGE MAY NEED JAVASCRIPT TO RENDER.', 'inv');
    }

    for (const b of doc.blocks) {
      if (b.kind === 'img') {
        await renderImage(b);
        if (stale(gen)) return;
        continue;
      }
      const cls = b.size === 'xl' ? 't-xl' : b.size === 'lg' ? 't-lg' : `t-md ${b.kind === 'h' ? 'hi para' : b.kind}`;
      const el = await typeLine(b.text, cls);
      if (stale(gen)) return;
      if (b.marked !== b.text) el.innerHTML = linkify(b.marked);
    }

    rule();
    state.docEnd = out.lastElementChild;
    line(`-- END OF DOCUMENT --  ${doc.blocks.length - doc.imageCount} BLOCKS · ${doc.imageCount} IMAGES · ${doc.links.length} LINKS`, 'bloom');
    line('GO <N> FOLLOWS A LINK · LINKS LISTS THEM · BACK RETURNS', 'dimtx');
    line('');
    setBusy(false);
  }

  // Resolves when the image loads or fails, after `ms`, or when loading is skipped or halted.
  function waitForImage(img, ms) {
    return new Promise((resolve) => {
      if (img.complete && img.naturalWidth) return resolve('load');
      const t0 = performance.now();
      const done = (r) => { clearInterval(poll); img.onload = img.onerror = null; resolve(r); };
      img.onload = () => done('load');
      img.onerror = () => done('error');
      const poll = setInterval(() => {
        if (skip) done('skip');
        else if (performance.now() - t0 > ms) done('timeout');
      }, 100);
    });
  }

  async function renderImage(b) {
    const label = b.alt ? `[IMAGE: ${b.alt}]` : '[IMAGE]';
    if (!state.images) { line(label, 't-md dimtx para'); return; }

    const wrap = document.createElement('div');
    wrap.className = 'img-block';
    const frame = document.createElement('div');
    frame.className = 'img-frame';
    const img = new Image();
    img.alt = b.alt;
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    const beam = document.createElement('div');
    beam.className = 'beam';
    const caption = document.createElement('div');
    caption.className = 'line t-md dimtx img-caption';
    caption.textContent = 'RECEIVING RASTER...';
    frame.append(img, beam);
    wrap.append(frame, caption);
    out.appendChild(wrap);
    autoscroll();

    const gen = state.gen;
    img.src = b.src;
    const result = await waitForImage(img, 12000);
    if (gen !== state.gen) {
      // Halted before the picture arrived.
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      frame.remove();
      caption.textContent = `${label} NOT RECEIVED`;
      return;
    }
    const setCaption = () => { if (b.alt) caption.textContent = b.alt; else caption.remove(); };

    if (result === 'error') {
      wrap.replaceWith(line(`${label} UNAVAILABLE`, 't-md dimtx para'));
      return;
    }
    if (result !== 'load') {
      // Esc or slow server: let it finish in the background, without the sweep.
      setCaption();
      frame.classList.add('done');
      img.onload = autoscroll;
      img.onerror = () => wrap.replaceWith(line(`${label} UNAVAILABLE`, 't-md dimtx para'));
      return;
    }

    autoscroll();
    // Sweep the picture in scanline by scanline, at a pace tied to the baud rate.
    const h = frame.clientHeight;
    const duration = Math.min(6, Math.max(0.6, (frame.clientWidth * h) / (cps() * 40))) * 1000;
    const t0 = performance.now();
    await new Promise((resolve) => {
      const step = (now) => {
        if (gen !== state.gen) { beam.remove(); return resolve(); } // halted: keep what was drawn
        const p = skip ? 1 : Math.min(1, (now - t0) / duration);
        const shown = Math.round((p * h) / 2) * 2;
        img.style.clipPath = `inset(0 0 ${h - shown}px 0)`;
        beam.style.top = `${shown}px`;
        if (p >= 1) return resolve();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    if (gen !== state.gen) return;
    img.style.clipPath = '';
    frame.classList.add('done');
    setCaption();
    autoscroll();
  }

  // Turn \u0001label\u0002n\u0003 markers into clickable links.
  function linkify(marked) {
    return escapeHtml(marked).replace(/\u0001([^\u0001\u0002]*)\u0002(\d+)\u0003/g, (_, label, n) => {
      const link = state.links[n - 1];
      if (!link) return label;
      return `<a class="link" href="${escapeHtml(link.href)}" data-n="${n}">${label}</a><span class="ref"> [${n}]</span>`;
    });
  }

  function linkEl(n, text) {
    const a = document.createElement('a');
    a.className = 'link';
    a.href = state.links[n - 1].href;
    a.dataset.n = n;
    a.textContent = text;
    return a;
  }

  // Clicking a link opens it in the reader; Cmd/Ctrl/Shift-click keeps the normal browser behaviour.
  out.addEventListener('click', (e) => {
    const choice = e.target.closest('[data-fs]');
    if (choice && state.fsAsk?.contains(choice)) { answerFullscreen(choice.dataset.fs === 'y'); return; }
    const a = e.target.closest('a.link');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (state.booting) return;
    line(`USER@MAINFRAME:~$ go ${a.dataset.n}`, 'echo');
    openUrl(a.href);
  });

  function printLinks() {
    line(`LINKS ON ${new URL(state.url).host.toUpperCase()}`, 'bloom');
    const w = String(state.links.length).length;
    state.links.forEach((l, i) => {
      const label = l.label.length > 60 ? l.label.slice(0, 57) + '...' : l.label;
      const el = line(`  [${String(i + 1).padStart(w)}] `, 't-md li');
      el.append(linkEl(i + 1, label), `  →  ${l.href}`);
    });
  }

  /* ---------------- History & saved pages ---------------- */

  function addVisit(url, title) {
    state.visits = [{ url, title, t: Date.now() }, ...state.visits.filter((v) => v.url !== url)].slice(0, 100);
    saveJSON('mf.visits', state.visits);
  }

  function savePage() {
    if (!state.doc) return { ok: false, msg: '?NO DOCUMENT TO SAVE.' };
    const entry = { url: state.url, title: state.doc.title, t: Date.now(), size: state.bytes, doc: state.doc };
    const next = [entry, ...state.saved.filter((x) => x.url !== state.url)];
    if (!saveJSON('mf.saved', next)) return { ok: false, msg: '?DISK FULL. DELETE A SAVED PAGE FIRST.' };
    state.saved = next;
    return { ok: true, msg: `SAVED "${entry.title}" TO DISK.` };
  }

  function deleteSaved(url) {
    state.saved = state.saved.filter((x) => x.url !== url);
    saveJSON('mf.saved', state.saved);
  }

  async function openSaved(entry) {
    const gen = await takeOver();
    if (stale(gen)) return;
    clearScreen();
    await typeLine(`LOAD "${entry.title}",8,1`, 'hi', 300);
    await typeLine('READING FROM DISK...', 't-md', 300);
    await sleep(400);
    if (stale(gen)) return;
    await showDocument(entry.doc, entry.url, { bytes: entry.size, fromDisk: true, gen });
  }

  const stamp = (t) => {
    const d = new Date(t);
    const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getMonth()];
    return `${String(d.getDate()).padStart(2, '0')}-${mon} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const kb = (n) => `${Math.max(1, Math.round(n / 1024))}K`;

  /* ---------------- Find in page ---------------- */

  function clearFind() {
    out.querySelectorAll('mark.hit').forEach((m) => {
      const parent = m.parentNode;
      m.replaceWith(document.createTextNode(m.textContent));
      parent.normalize();
    });
    state.find = { term: '', hits: [], i: -1 };
  }

  function findInPage(term) {
    clearFind();
    if (!term) return 0;
    // Search the document if one is on screen, otherwise everything but echoed commands.
    const roots = [];
    for (const el of out.children) {
      if (!el.classList.contains('echo')) roots.push(el);
      if (el === state.docEnd) break;
    }
    const needle = term.toLowerCase();
    const hits = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (let node of nodes) {
        let idx;
        while ((idx = node.data.toLowerCase().indexOf(needle)) !== -1) {
          const match = node.splitText(idx);
          node = match.splitText(term.length);
          const mark = document.createElement('mark');
          mark.className = 'hit';
          match.replaceWith(mark);
          mark.append(match);
          hits.push(mark);
        }
      }
    }
    state.find = { term, hits, i: -1 };
    if (hits.length) findStep(1);
    else updateStatusBar();
    return hits.length;
  }

  function findStep(d) {
    const f = state.find;
    if (!f.hits.length) return;
    f.hits[f.i]?.classList.remove('cur');
    f.i = (f.i + d + f.hits.length) % f.hits.length;
    const m = f.hits[f.i];
    m.classList.add('cur');
    m.scrollIntoView({ block: 'center' });
    stick = false;
    updateStatusBar();
  }

  /* ---------------- Sound ---------------- */

  let audio = null;
  let lastTick = 0;

  // A short filtered noise burst: the clack of a terminal key or relay.
  function tick(volume = 1) {
    if (state.sound === 'off') return;
    const now = performance.now();
    if (now - lastTick < 28) return;
    lastTick = now;
    try {
      audio ??= new AudioContext();
      if (audio.state === 'suspended') audio.resume();
      const t = audio.currentTime;
      const len = Math.floor(audio.sampleRate * 0.025);
      const buf = audio.createBuffer(1, len, audio.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
      const src = audio.createBufferSource();
      src.buffer = buf;
      const filter = audio.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1800 + Math.random() * 900;
      filter.Q.value = 1.4;
      const gain = audio.createGain();
      gain.gain.value = 0.55 * volume;
      src.connect(filter).connect(gain).connect(audio.destination);
      src.start(t);
    } catch { /* audio unavailable */ }
  }

  function setSound(mode) {
    state.sound = mode;
    store.set('mf.sound', mode);
    tick();
  }

  /* ---------------- Export / import ---------------- */

  function exportSaved() {
    if (!state.saved.length && !state.visits.length) return { ok: false, msg: '?NOTHING TO EXPORT YET.' };
    const data = { app: 'mainframe-reader', version: 1, exported: new Date().toISOString(), saved: state.saved, visits: state.visits };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mainframe-reader-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return { ok: true, msg: `EXPORTED ${state.saved.length} SAVED PAGE(S) AND ${state.visits.length} HISTORY ENTRIES TO ${a.download.toUpperCase()}.` };
  }

  const isWeb = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

  // Only keep well-formed entries with http(s) addresses from an imported file.
  function cleanEntry(x) {
    if (!x || !isWeb(x.url) || !x.doc || !Array.isArray(x.doc.blocks)) return null;
    const links = (Array.isArray(x.doc.links) ? x.doc.links : []).map((l) => (isWeb(l?.href) ? { href: l.href, label: String(l.label || '') } : { href: 'https://invalid.invalid/', label: '' }));
    const blocks = x.doc.blocks.filter((b) => b && typeof b.text === 'string' && (b.kind !== 'img' || isWeb(b.src)))
      .map((b) => ({ size: ['xl', 'lg', 'md'].includes(b.size) ? b.size : 'md', kind: String(b.kind || 'para'), text: b.text, marked: typeof b.marked === 'string' ? b.marked : b.text, src: b.src, alt: String(b.alt || '') }));
    return {
      url: x.url, title: String(x.title || x.url), t: Number(x.t) || Date.now(), size: Number(x.size) || 0,
      doc: { title: String(x.doc.title || x.title || x.url), blocks, links, imageCount: blocks.filter((b) => b.kind === 'img').length },
    };
  }

  const importPicker = document.createElement('input');
  importPicker.type = 'file';
  importPicker.accept = '.json,application/json';
  importPicker.addEventListener('change', async () => {
    const file = importPicker.files[0];
    importPicker.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { return line('?NOT A VALID BACKUP FILE.', 'inv'); }
    if (data?.app !== 'mainframe-reader') return line('?NOT A MAINFRAME/READER BACKUP FILE.', 'inv');
    const incoming = (data.saved || []).map(cleanEntry).filter(Boolean);
    const byUrl = new Map(state.saved.map((x) => [x.url, x]));
    incoming.forEach((x) => { if (!byUrl.has(x.url) || byUrl.get(x.url).t < x.t) byUrl.set(x.url, x); });
    const merged = [...byUrl.values()].sort((a, b) => b.t - a.t);
    if (!saveJSON('mf.saved', merged)) return line('?DISK FULL. DELETE SOME SAVED PAGES AND TRY AGAIN.', 'inv');
    state.saved = merged;
    const visits = (data.visits || []).filter((v) => isWeb(v?.url)).map((v) => ({ url: v.url, title: String(v.title || ''), t: Number(v.t) || 0 }));
    const vByUrl = new Map([...visits, ...state.visits].map((v) => [v.url, v]));
    state.visits = [...vByUrl.values()].sort((a, b) => b.t - a.t).slice(0, 100);
    saveJSON('mf.visits', state.visits);
    line(`IMPORTED ${incoming.length} SAVED PAGE(S) FROM ${file.name.toUpperCase()}.`, 'hi');
    if (menu.open) renderMenu();
  });

  /* ---------------- System menu (F10 / Alt+M) ---------------- */

  const menuEl = $('menu');
  const TABS = ['EXPLORE', 'HISTORY', 'SAVED', 'CONTENTS', 'SETTINGS', 'HELP'];
  const tabIndex = (name) => TABS.indexOf(name);

  // A starter set of pages that suit the terminal, and are about the machines it imitates.
  const EXPLORE = [
    ['Mainframe_computer', 'MAINFRAME COMPUTER', 'THE BIG IRON'],
    ['IBM_System/360', 'IBM SYSTEM/360', '1964 MAINFRAME FAMILY'],
    ['IBM_3270', 'IBM 3270', 'MAINFRAME TERMINAL'],
    ['VT100', 'DEC VT100', 'THE 80/132-COLUMN TERMINAL'],
    ['Teletype_Model_33', 'TELETYPE MODEL 33', 'THE ORIGINAL TTY'],
    ['PDP-11', 'DEC PDP-11', 'MINICOMPUTER'],
    ['MSX', 'MSX', '1983 HOME COMPUTER STANDARD'],
    ['ZX_Spectrum', 'ZX SPECTRUM', 'SINCLAIR, 1982'],
    ['Commodore_64', 'COMMODORE 64', 'BEST-SELLING 8-BIT'],
    ['Bulletin_board_system', 'BULLETIN BOARD SYSTEM', 'DIAL-UP BBS CULTURE'],
  ].map(([slug, label, sub]) => ({ url: `https://en.wikipedia.org/wiki/${slug}`, label, sub }));
  const menu = { open: false, tab: 0, sel: 0, confirm: null, note: '' };
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const MENU_KEY = IS_MAC ? 'F10 / ⌥M' : 'F10 / ALT+M';

  function navigate(fn) {
    if (state.booting) { menu.note = 'BUSY: SYSTEM IS BOOTING.'; return renderMenu(); }
    closeMenu();
    fn();
  }

  function menuItems() {
    switch (TABS[menu.tab]) {
      case 'HISTORY':
        return state.visits.map((v) => ({
          label: v.title || v.url,
          sub: `${new URL(v.url).host.replace(/^www\./, '')}  ${stamp(v.t)}`,
          act: () => navigate(() => openUrl(v.url)),
          del: () => { state.visits = state.visits.filter((x) => x !== v); saveJSON('mf.visits', state.visits); },
        }));

      case 'SAVED': {
        const items = [];
        if (state.doc) {
          const already = state.saved.some((x) => x.url === state.url);
          items.push({
            label: `${already ? '↻ UPDATE' : '+ SAVE'} CURRENT PAGE`,
            sub: state.title,
            act: () => { menu.note = savePage().msg; },
          });
        }
        items.push(
          { label: '⇩ EXPORT ALL TO FILE', sub: 'BACKUP .JSON', act: () => { menu.note = exportSaved().msg; } },
          { label: '⇧ IMPORT FROM FILE', sub: 'RESTORE .JSON', act: () => { importPicker.click(); } },
        );
        state.saved.forEach((x) => items.push({
          label: x.title,
          sub: `${kb(JSON.stringify(x.doc).length)}  ${stamp(x.t)}`,
          act: () => navigate(() => openSaved(x)),
          del: () => deleteSaved(x.url),
        }));
        return items;
      }

      case 'EXPLORE':
        return EXPLORE.map((x) => ({
          label: x.label,
          sub: x.sub,
          act: () => navigate(() => openUrl(x.url)),
        }));

      case 'CONTENTS':
        if (!state.doc) return [];
        return [...out.querySelectorAll('.t-xl, .t-lg, .t-md.hi.para')].map((el) => ({
          label: (el.classList.contains('t-xl') ? '' : el.classList.contains('t-lg') ? '  ' : '    ') + el.textContent.replace(/\s*\[\d+\]/g, ''),
          act: () => { closeMenu(); stick = false; el.scrollIntoView({ block: 'start' }); },
        }));

      case 'SETTINGS': {
        const order = Object.keys(THEMES);
        const confirmItem = (key, label, fn) => ({
          label: menu.confirm === key ? `${label}: PRESS ENTER AGAIN TO CONFIRM` : label,
          act: () => {
            if (menu.confirm !== key) { menu.confirm = key; return; }
            menu.confirm = null;
            fn();
          },
        });
        return [
          { label: 'PHOSPHOR', sub: THEMES[state.theme].label, act: () => applyTheme(order[(order.indexOf(state.theme) + 1) % order.length]) },
          { label: 'LINE SPEED', sub: `${state.baud} BAUD`, act: () => {
            state.baud = BAUDS[(BAUDS.indexOf(state.baud) + 1) % BAUDS.length];
            store.set('mf.baud', String(state.baud));
            updateStatusBar();
          } },
          { label: 'UPPERCASE DISPLAY', sub: state.upper ? 'ON' : 'OFF', act: () => applyUpper(!state.upper) },
          { label: 'IMAGES', sub: state.images ? 'ON' : 'OFF', act: () => {
            state.images = !state.images;
            store.set('mf.images', state.images ? '1' : '0');
            if (state.url) menu.note = 'RELOAD THE PAGE TO APPLY.';
          } },
          { label: 'COLUMNS', sub: `${state.cols}`, act: () => setCols(COLS[(COLS.indexOf(state.cols) + 1) % COLS.length]) },
          { label: 'FULL SCREEN', sub: document.fullscreenElement ? 'ON' : 'OFF', act: () => {
            menu.note = toggleFullscreen();
            setTimeout(() => menu.open && renderMenu(), 300);
          } },
          { label: 'ASK FOR FULL SCREEN AT START', sub: fsAskAtStart() ? 'ON' : 'OFF', act: () => {
            store.set('mf.fsask', fsAskAtStart() ? '0' : '1');
          } },
          { label: 'SOUND', sub: state.sound.toUpperCase(), act: () => {
            const modes = ['off', 'keys', 'all'];
            setSound(modes[(modes.indexOf(state.sound) + 1) % modes.length]);
          } },
          confirmItem('history', 'CLEAR HISTORY', () => { state.visits = []; saveJSON('mf.visits', []); menu.note = 'HISTORY CLEARED.'; }),
          confirmItem('saved', 'DELETE ALL SAVED PAGES', () => { state.saved = []; saveJSON('mf.saved', []); menu.note = 'SAVED PAGES DELETED.'; }),
          { label: 'REBOOT SYSTEM', act: () => navigate(() => commands.reboot()) },
        ];
      }

      case 'HELP':
        return [
          { label: 'KEYS', heading: true },
          ...[
            [MENU_KEY, 'OPEN / CLOSE THIS MENU'],
            ['← → / TAB', 'SWITCH MENU TAB'],
            ['↑ ↓  ENTER', 'SELECT AND OPEN'],
            ['DEL', 'REMOVE HISTORY ENTRY OR SAVED PAGE'],
            ['S', 'SAVE THE CURRENT PAGE TO DISK'],
            ['ESC', 'CLOSE MENU · STOP A PAGE WHERE IT IS · SKIP BOOT'],
            ['PGUP / PGDN', 'SCROLL THE PAGE'],
            ['CTRL+B', 'BACK TO THE PREVIOUS PAGE'],
            ['/TEXT', 'FIND TEXT ON THE PAGE'],
            ['F3 / CTRL+G', 'NEXT MATCH (SHIFT: PREVIOUS)'],
            ['CLICK A LINK', 'FOLLOW IT (CMD/CTRL-CLICK: REAL BROWSER)'],
          ].map(([k, d]) => ({ label: `  ${k.padEnd(14)} ${d}` })),
          { label: '' },
          { label: 'COMMANDS', heading: true },
          ...HELP.map(([c, d]) => ({ label: `  ${c.padEnd(27)} ${d}` })),
        ];
    }
    return [];
  }

  const EMPTY = {
    HISTORY: 'NO PAGES VISITED YET.',
    SAVED: 'NO SAVED PAGES. OPEN A PAGE, THEN PRESS S.',
    CONTENTS: 'NO DOCUMENT LOADED.',
  };
  const KEYS = {
    EXPLORE: '↑↓ SELECT · ENTER OPEN (WIKIPEDIA) · ESC CLOSE',
    HISTORY: '↑↓ SELECT · ENTER OPEN · DEL REMOVE · ESC CLOSE',
    SAVED: 'ENTER OPEN OFFLINE · S SAVE PAGE · DEL DELETE · ESC CLOSE',
    CONTENTS: '↑↓ SELECT · ENTER JUMP TO SECTION · ESC CLOSE',
    SETTINGS: '↑↓ SELECT · ENTER CHANGE · ESC CLOSE',
    HELP: '↑↓ SCROLL · ←→ SWITCH TAB · ESC CLOSE',
  };

  function renderMenu() {
    const tab = TABS[menu.tab];
    const items = menuItems();
    const selectable = items.some((it) => it.act);
    if (selectable) menu.sel = Math.max(0, Math.min(items.length - 1, menu.sel));

    const list = items.length
      ? items.map((it, i) => `<div class="menu-item${it.act ? '' : ' static'}${it.heading ? ' heading' : ''}${selectable && i === menu.sel ? ' on' : ''}" data-i="${i}">` +
          `<span class="menu-label">${escapeHtml(it.label || '\u00a0')}</span>${it.sub ? `<span class="menu-sub">${escapeHtml(it.sub)}</span>` : ''}</div>`).join('')
      : `<div class="menu-empty">${EMPTY[tab] || ''}</div>`;

    menuEl.innerHTML =
      `<div class="menu-title">▒▒ MAINFRAME/READER · SYSTEM MENU ▒▒</div>` +
      `<div class="menu-tabs">${TABS.map((t, i) => `<span class="menu-tab${i === menu.tab ? ' on' : ''}" data-tab="${i}">${t}</span>`).join('')}</div>` +
      `<div class="menu-list">${list}</div>` +
      `<div class="menu-note">${escapeHtml(menu.note)}</div>` +
      `<div class="menu-keys">${KEYS[tab]}</div>`;
    menuEl.querySelector('.menu-item.on')?.scrollIntoView({ block: 'nearest' });
  }

  function openMenu(tab) {
    if (state.matrix) stopMatrix();
    menu.open = true;
    if (tab !== undefined) { menu.tab = tab; menu.sel = 0; }
    menu.note = '';
    menu.confirm = null;
    menuEl.hidden = false;
    document.body.classList.add('menu-open');
    renderMenu();
  }

  function closeMenu() {
    menu.open = false;
    menuEl.hidden = true;
    document.body.classList.remove('menu-open');
    input.focus();
  }

  function switchTab(d) {
    menu.tab = (menu.tab + d + TABS.length) % TABS.length;
    menu.sel = 0;
    menu.confirm = null;
    menu.note = '';
    renderMenu();
  }

  function activate(i) {
    const it = menuItems()[i];
    if (!it?.act) return;
    menu.sel = i;
    menu.note = '';
    it.act();
    if (menu.open) renderMenu();
  }

  function handleMenuKey(e) {
    const items = menuItems();
    const selectable = items.some((it) => it.act);
    const list = menuEl.querySelector('.menu-list');
    switch (e.key) {
      case 'Escape': return closeMenu();
      case 'ArrowLeft': return switchTab(-1);
      case 'ArrowRight': return switchTab(1);
      case 'Tab': return switchTab(e.shiftKey ? -1 : 1);
      case 'ArrowUp':
      case 'ArrowDown': {
        const d = e.key === 'ArrowUp' ? -1 : 1;
        if (!selectable) { list.scrollBy({ top: d * 40 }); return; }
        menu.sel = (menu.sel + d + items.length) % items.length;
        menu.confirm = null;
        menu.note = '';
        return renderMenu();
      }
      case 'Home': menu.sel = 0; return renderMenu();
      case 'End': menu.sel = items.length - 1; return renderMenu();
      case 'Enter': return activate(menu.sel);
      case 'Delete':
      case 'Backspace':
        if (items[menu.sel]?.del) { items[menu.sel].del(); renderMenu(); }
        return;
      default:
        if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey) {
          menu.note = savePage().msg;
          renderMenu();
        }
    }
  }

  /* ---------------- Pop-up for command output during rendering ---------------- */

  const popupEl = $('popup');

  function showPopup(title, lines) {
    popupEl.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'menu-title';
    head.textContent = `▒▒ ${title.toUpperCase()} ▒▒`;
    const body = document.createElement('div');
    body.className = 'menu-list popup-body';
    body.append(...lines);
    const keys = document.createElement('div');
    keys.className = 'menu-keys';
    keys.textContent = '↑↓ SCROLL · ANY OTHER KEY CLOSES · THE PAGE KEEPS LOADING BEHIND';
    popupEl.append(head, body, keys);
    popupEl.hidden = false;
  }

  function closePopup() {
    popupEl.hidden = true;
    popupEl.innerHTML = '';
    input.focus();
  }

  // Capture phase: the menu shortcut works everywhere, and an open menu swallows all keys.
  document.addEventListener('keydown', (e) => {
    if (window.MainframeGames?.isOpen() && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      window.MainframeGames.close();
      return;
    }
    if (state.fsAsk && !e.metaKey && !e.ctrlKey && !e.altKey && !['Shift', 'CapsLock'].includes(e.key)) {
      const k = e.key.toLowerCase();
      if (k === 'y' || k === 'n' || k === 'escape') {
        e.preventDefault();
        e.stopPropagation();
        answerFullscreen(k === 'y');
        return;
      }
      // Anything else: the user just starts typing; drop the question.
      state.fsAsk.textContent = 'SWITCH TO FULL SCREEN? SKIPPED';
      state.fsAsk = null;
    }
    if (!popupEl.hidden) {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        popupEl.querySelector('.popup-body').scrollBy({ top: (e.key === 'ArrowUp' ? -1 : 1) * 40 });
        return;
      }
      closePopup();
      if (e.key === 'F10' || (e.altKey && e.code === 'KeyM')) openMenu();
      return;
    }
    if (e.key === 'F10' || (e.altKey && e.code === 'KeyM')) {
      e.preventDefault();
      e.stopPropagation();
      if (menu.open) closeMenu(); else openMenu();
      return;
    }
    if (!menu.open) return;
    e.preventDefault();
    e.stopPropagation();
    handleMenuKey(e);
  }, true);

  menuEl.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { menu.tab = Number(tab.dataset.tab); menu.sel = 0; menu.note = ''; menu.confirm = null; return renderMenu(); }
    const item = e.target.closest('.menu-item[data-i]');
    if (item) activate(Number(item.dataset.i));
  });

  $('sb-menu').textContent = `[${MENU_KEY}] MENU`;
  $('sb-menu').addEventListener('click', () => (menu.open ? closeMenu() : openMenu()));

  /* ---------------- Matrix ---------------- */

  function startMatrix() {
    if (state.matrix) return;
    canvas.hidden = false;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const css = getComputedStyle(document.body);
    const col = (v) => css.getPropertyValue(v).trim();
    const size = 20;
    let w, h, drops;

    const resize = () => {
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drops = Array.from({ length: Math.ceil(w / size) }, () => Math.random() * -h / size);
      ctx.fillStyle = col('--void');
      ctx.fillRect(0, 0, w, h);
    };
    resize();

    const glyphs = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789ABCDEF<>=+*#';
    const voidRgb = col('--void');
    let last = 0;
    const frame = (now) => {
      if (!state.matrix) return;
      state.matrix.raf = requestAnimationFrame(frame);
      if (now - last < 50) return;
      last = now;
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = voidRgb;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
      ctx.font = `${size}px VT323, monospace`;
      for (let i = 0; i < drops.length; i++) {
        const y = drops[i] * size;
        const g = glyphs[(Math.random() * glyphs.length) | 0];
        ctx.fillStyle = col('--text');
        ctx.shadowColor = col('--text');
        ctx.shadowBlur = 8;
        ctx.fillText(g, i * size, y - size);
        ctx.fillStyle = col('--bloom');
        ctx.fillText(glyphs[(Math.random() * glyphs.length) | 0], i * size, y);
        if (y > h && Math.random() > 0.975) drops[i] = 0;
        drops[i] += 1;
      }
      ctx.shadowBlur = 0;
    };
    state.matrix = { raf: requestAnimationFrame(frame), resize };
    window.addEventListener('resize', resize);
  }

  function stopMatrix() {
    if (!state.matrix) return;
    cancelAnimationFrame(state.matrix.raf);
    window.removeEventListener('resize', state.matrix.resize);
    state.matrix = null;
    canvas.hidden = true;
    line('WAKE UP, OPERATOR.', 'hi');
  }

  /* ---------------- Input line ---------------- */

  function renderInput() {
    const v = input.value;
    const pos = input.selectionStart ?? v.length;
    typedEl.textContent = v.slice(0, pos);
    cursorEl.textContent = v[pos] ?? ' ';
    afterEl.textContent = v.slice(pos + 1);
  }

  ['input', 'keyup', 'click', 'select'].forEach((ev) => input.addEventListener(ev, renderInput));
  document.addEventListener('selectionchange', () => { if (document.activeElement === input) renderInput(); });

  input.addEventListener('keydown', async (e) => {
    if (state.matrix) { e.preventDefault(); stopMatrix(); return; }

    if (e.key === 'Escape') {
      if (state.booting) skip = true;            // fast-forward the boot sequence
      else if (state.abort) { skip = true; state.abort.abort(); } // cancel the download
      else if (state.busy) haltRender();         // stop the page where it is
      return;
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      out.scrollBy({ top: (e.key === 'PageUp' ? -1 : 1) * out.clientHeight * 0.85 });
      return;
    }
    if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); clearScreen(); return; }
    if (e.key === 'b' && e.ctrlKey) {
      e.preventDefault();
      if (!state.booting) { line('USER@MAINFRAME:~$ back', 'echo'); commands.back(); }
      return;
    }
    if (e.key === 'F3' || (e.key === 'g' && e.ctrlKey)) {
      e.preventDefault();
      findStep(e.shiftKey ? -1 : 1);
      return;
    }
    if (state.sound !== 'off' && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter')) tick();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (!state.history.length) return;
      state.hIdx = Math.max(0, Math.min(state.history.length, state.hIdx + (e.key === 'ArrowUp' ? -1 : 1)));
      input.value = state.history[state.hIdx] ?? '';
      input.setSelectionRange(input.value.length, input.value.length);
      renderInput();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (state.booting) return;
      const v = input.value;
      input.value = '';
      renderInput();
      if (state.busy) { await runDuringRender(v); return; }
      stick = true;
      await run(v);
      autoscroll();
    }
  });

  // Keep focus on the command line unless the user is selecting text to copy.
  document.addEventListener('mouseup', (e) => {
    if (state.matrix) { stopMatrix(); return; }
    if (menu.open && !e.target.closest('#menu, #sb-menu')) closeMenu();
    if (!popupEl.hidden && !e.target.closest('.popup-body')) closePopup();
    if (!window.getSelection().toString()) input.focus();
  });
  window.addEventListener('focus', () => input.focus());

  /* ---------------- Start ---------------- */

  applyTheme(state.theme);
  applyUpper(state.upper);
  renderInput();
  input.focus();
  fitColumns();
  (document.fonts?.ready ?? Promise.resolve()).then(async () => {
    fitColumns();
    await boot();
    if (sharedUrl && !state.url) {
      await typeLine(`INCOMING LINK: ${sharedUrl}`, 'bloom', 600);
      await sleep(400);
      openUrl(sharedUrl);
    }
  });
})();
