/* MAINFRAME/READER games.
 *
 * Games open inside the terminal screen in a frame. Each one is loaded live from
 * its own website: none of a game's code or assets is stored in this project.
 */
(() => {
  'use strict';

  const GAMES = {
    prince: {
      title: 'PRINCE OF PERSIA',
      credit: 'PRINCEJS.COM · JAVASCRIPT PORT BY OLIVER KLEMENZ',
      url: 'https://princejs.com/',
      keys: 'ARROWS MOVE/JUMP · SHIFT GRAB / CAREFUL STEP',
    },
  };

  let current = null; // { id, el, frame }

  function bar(game, onClose, onTint) {
    const el = document.createElement('div');
    el.className = 'game-bar';
    el.innerHTML =
      `<span class="game-title"></span>` +
      `<span class="game-keys"></span>` +
      `<span class="game-buttons">` +
      `<button type="button" data-act="tint">TINT: PHOSPHOR</button>` +
      `<button type="button" data-act="close">[ESC] CLOSE</button>` +
      `</span>`;
    el.querySelector('.game-title').textContent = `${game.title} · ${game.credit}`;
    el.querySelector('.game-keys').textContent = game.keys;
    el.addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (act === 'close') onClose();
      if (act === 'tint') onTint(e.target);
    });
    return el;
  }

  function open(id) {
    const game = GAMES[id];
    if (!game) return false;
    close();

    const el = document.createElement('div');
    el.className = 'game tint';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', game.title);

    const frame = document.createElement('iframe');
    frame.src = game.url;
    frame.title = game.title;
    frame.allow = 'autoplay; fullscreen; gamepad';
    // The game may run scripts in its own origin, but may not navigate this page.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock');
    frame.referrerPolicy = 'no-referrer';

    const onTint = (btn) => {
      const on = el.classList.toggle('tint');
      btn.textContent = `TINT: ${on ? 'PHOSPHOR' : 'ORIGINAL'}`;
      frame.focus();
    };
    el.append(bar(game, close, onTint), frame);

    const screen = document.getElementById('screen');
    screen.append(el);
    frame.addEventListener('load', () => frame.focus());
    frame.focus();
    current = { id, el, frame };
    document.body.classList.add('game-open');
    return true;
  }

  function close() {
    if (!current) return false;
    current.el.remove(); // removing the frame also stops the game's sound
    current = null;
    document.body.classList.remove('game-open');
    document.getElementById('input')?.focus();
    return true;
  }

  window.MainframeGames = {
    list: () => Object.entries(GAMES).map(([id, g]) => ({ id, ...g })),
    has: (id) => Object.hasOwn(GAMES, id),
    open,
    close,
    isOpen: () => !!current,
  };
})();
