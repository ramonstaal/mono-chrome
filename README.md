# MAINFRAME/READER

**Try it live: https://ramonstaal.github.io/mono-chrome/**

A text-mode web reader styled like a 1980s green-phosphor terminal, inspired by the DEC VT100 and IBM 3270. Type an address at the prompt and the page streams in at modem speed, as plain text in three sizes, with images reduced to four shades of phosphor.

![Reading the Wikipedia article on mainframe computers](screenshots/mainframe-reader.jpg)

## Features

- **CRT look:** scanlines, vignette, slight screen curvature, phosphor glow, a faint flicker and a blinking block cursor.
- **VT100 column modes:** text is sized so a line holds 132 characters (or 40, 64 or 80), whatever the window size.
- **Three phosphors:** P31 green, P3 amber and P4 paper white, each a strict 4-shade palette.
- **Reader view:** headings, paragraphs, lists, quotes and code from any page, typed out at a set baud rate (300 to 57600).
- **4-shade images:** pictures are posterized to the palette with an SVG filter and drawn in line by line.
- **Clickable links:** numbered inline as `[n]`. Click one, or type `go n`.
- **System menu (F10 or Alt/⌥+M):** suggested pages to explore, history, saved pages for offline reading, page contents, settings and help.
- **Find in page:** `/text`, then F3 for the next match.
- **Extras:** boot sequence, export/import of saved pages, optional key-click sounds, and a `matrix` screensaver.

![The system menu](screenshots/system-menu.jpg)

## Commands

| Command | What it does |
|---|---|
| `example.com` | Open a page (or `open <address>`) |
| `go <n>` / `<n>` | Follow link `[n]` |
| `back`, `reload` | Previous page, load again (Ctrl+B also goes back) |
| `links` | List the page's links |
| `/text`, `find <text>` | Highlight text on the page |
| `save` | Keep the page for offline reading |
| `share` | Copy a link that opens the current page in the reader |
| `menu`, `explore`, `history`, `saved`, `contents` | Open the system menu (`explore` lists 10 retro-computing pages) |
| `theme [green\|amber\|white]` | Switch phosphor |
| `baud <rate>` | Set the typing speed |
| `cols [40\|64\|80\|132]` | Screen width in characters (132 by default; 80 for big text) |
| `fullscreen` / `fs` | Toggle full screen (also offered after boot) |
| `upper`, `images [on\|off]`, `sound [off\|keys\|all]` | Display options |
| `export`, `import` | Back up or restore saved pages and history |
| `status`, `help`, `clear`, `matrix`, `reboot` | System commands |
| `prince`, `games` | Play Prince of Persia in the terminal (loaded from [princejs.com](https://princejs.com/)) |

Esc stops a page where it is. Commands, links and the menu still work while a page is loading.

## Sharing pages

Add `?url=` to the app's address to open a page straight after boot, for example
[ramonstaal.github.io/mono-chrome/?url=en.wikipedia.org/wiki/VT100](https://ramonstaal.github.io/mono-chrome/?url=en.wikipedia.org/wiki/VT100).
The address bar follows whatever you're reading, so you can copy it any time, or type `share` to copy the link.

## Games

`prince` opens [PrinceJS](https://princejs.com/), Oliver Klemenz's JavaScript port of Prince of Persia, in a frame inside the CRT screen with a phosphor tint (toggle it in the game's title bar). The game loads live from princejs.com: none of its code or assets are part of this project. The launcher is in `games/`.

## How pages are fetched

Browsers can't read other sites' HTML directly, so pages go through [Jina Reader](https://jina.ai/reader/) (`r.jina.ai`). It's free and needs no key, but it is rate-limited and sees the addresses you open. Pages that need JavaScript to show their content, or that sit behind a cookie wall or login, come through mostly empty.

## Running it

It's three static files: `index.html`, `style.css` and `app.js`. No build step is needed.

- **Locally:** serve the folder with any static file server, for example `python3 -m http.server 8031`, then open http://localhost:8031.
- **GitHub Pages:** in the repository settings, go to Pages and deploy from the `main` branch.

Settings, history and saved pages are kept in the browser's local storage.
