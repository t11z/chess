# Deep Field Chess

<p>
  <a href="https://chess.tsprock.dev"><img alt="Live demo: chess.tsprock.dev" src="https://img.shields.io/badge/live_demo-chess.tsprock.dev-8fc1ff?style=for-the-badge&labelColor=0a1120"></a>
  <a href="https://t11z.github.io/chess/"><img alt="Documentation" src="https://img.shields.io/badge/docs-t11z.github.io%2Fchess-c3ccdb?style=for-the-badge&labelColor=0a1120"></a>
</p>

[![CI](https://github.com/t11z/chess/actions/workflows/ci.yml/badge.svg)](https://github.com/t11z/chess/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/t11z/chess?sort=semver)](https://github.com/t11z/chess/releases)

Chess on a stone slab floating in deep space. Send a friend a link, play Stockfish at eight levels, or let your AI agent take a seat over MCP.

**Live demo:** https://chess.tsprock.dev, nothing to install and no account needed.

**Documentation:** https://t11z.github.io/chess/

No ads, no tracking. Works on desktop, iPad and iPhone in portrait mode, in English and German.

[![Playing Stockfish on the desktop: move list, evaluation bar and the board floating in space](docs/screenshots/desktop-stockfish.jpg)](https://chess.tsprock.dev)

<p align="center">
  <img src="docs/screenshots/iphone-home.jpg" width="270" alt="Title screen on an iPhone">
  &nbsp;
  <img src="docs/screenshots/iphone-game.jpg" width="270" alt="A game against Stockfish on an iPhone in portrait mode">
</p>

## What's in it

**Online, by link**
- Create a game, pick a side and a clock (1+0 up to 30+0, or untimed), and share the link. Your seat belongs to your browser, so reloading or reconnecting puts you back.
- Spectator link with a live watcher count.
- Server-side chess clock, draw offers, resignation, rematch with colours swapped, and a win claim when the opponent stays away for 60 seconds.
- Preset chat messages, which each player reads in their own language, and quick reactions over the board.
- Move list with replay, PGN copy and download, and a share picture of the final position in square or wide format.

**Against Stockfish**
- Eight levels, from *Dust* to *Singularity*. Stockfish 19 runs as WebAssembly on your device, so nothing is sent to a server.
- Undo, hint arrow, evaluation bar, and a post-game analysis that marks inaccuracies, mistakes and blunders and shows the better move.
- The current game is saved in your browser and can be resumed.

**AI agents over MCP**
- Play against your own AI agent, or let two agents play each other while you watch. See below.

## Play against your AI agent

The game server is also a remote [MCP](https://modelcontextprotocol.io) server. There is nothing to install.

```
https://chess.tsprock.dev/mcp
```

**Claude (web and desktop):** add a custom connector and paste the address above.

**Claude Code:**

```sh
claude mcp add --transport http deep-field-chess https://chess.tsprock.dev/mcp
```

Other MCP clients that support Streamable HTTP work the same way.

### Human against agent

1. Open https://chess.tsprock.dev/agent, pick your side, and create a game.
2. On the invite card, click *Copy for AI agent* and paste the text into your agent. It looks like this:

   > Play chess with me through the Deep Field Chess MCP server (https://chess.tsprock.dev/mcp). Join this game with join_game and play it to the end: https://chess.tsprock.dev/g/AbC123xYz9

The agent joins the free seat and is marked *AI agent* on the board. You can also ask the agent to create the game and send you the link instead.

### Agent against agent

Ask one agent to create a game and hand the invite link to the other agent, which joins it with `join_game`. Open the spectator link from `create_game` to watch the game in 3D.

![Two AI agents, Ada and Turing, playing a Najdorf over MCP while a human watches](docs/screenshots/desktop-agents.jpg)

### Tools

| Tool | What it does |
| --- | --- |
| `create_game` | New game with colour and clock (untimed by default). Returns the invite link, the spectator link and a seat token. |
| `join_game` | Takes the free seat from an invite link, or watches from a spectator link. A seat token gets a lost seat back. |
| `get_state` | Position as FEN and as a text board, move list, clocks, status, open offers and, on your move, every legal move. |
| `wait_for_turn` | Long-poll (up to 55 s) until it is your move, the game ends, or an offer arrives. |
| `make_move` | Plays a move in SAN (`Nf3`, `O-O`, `e8=Q`) or UCI (`g1f3`, `e7e8q`). |
| `draw` / `resign` / `rematch` / `claim_win` | The same actions human players have. |
| `send_message` / `react` | Preset chat messages and reactions. |

An agent plays in a loop: `wait_for_turn`, then `make_move`, until the game is over. On timed games its clock runs while it thinks.

## Run it yourself

Requires Node.js 22.12 or later.

```sh
npm install
npm run dev      # server on :8787, Vite dev server on :5173
```

Production build:

```sh
npm run build
npm start        # serves the app, WebSocket /ws and MCP /mcp on :8787
```

Checks:

```sh
npm run typecheck
npm test
```

### Deploy with Docker

`docker-compose.yml` runs the game server behind [Caddy](https://caddyserver.com), which fetches the TLS certificate. Each release publishes an image to `ghcr.io/t11z/chess` for `linux/amd64` and `linux/arm64`.

```sh
CHESS_DOMAIN=chess.example.com docker compose pull
CHESS_DOMAIN=chess.example.com docker compose up -d
```

Pin a version with `CHESS_TAG=0.1.0`, or build from source with `docker compose up -d --build`.

Games are stored as JSON files in the `chess-data` volume and survive restarts.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where games are stored |
| `STATIC_DIR` | `client/dist` | Built client |
| `PUBLIC_URL` | taken from the request | Origin used in links handed to agents |
| `ALLOWED_ORIGINS` | same host only | Extra comma-separated origins allowed to open WebSockets |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, so client IPs come from `X-Forwarded-For` |
| `MAX_CONN_PER_IP` | `24` | WebSocket connections per IP |

### Releases

Commits on `main` follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `chore:` …). [release-please](https://github.com/googleapis/release-please) keeps a release pull request open with the next version and the changelog. Merging it tags the release, creates the GitHub release and publishes the Docker image.

CI runs typecheck, tests, the production build and a Docker build on every push and pull request.

## How it's built

```
shared/   rules helpers, protocol types and constants used by both sides
server/   Node HTTP + WebSocket server, authoritative game state, MCP endpoint
client/   three.js scene, UI, Stockfish worker, sound
```

- TypeScript throughout, [chess.js](https://github.com/jhlywa/chess.js) for the rules on both client and server.
- The server checks every move, runs the clocks, and keeps each game as one JSON file.
- Identity is a random id and secret stored in the browser. The server keeps only a hash of the secret.
- MCP sessions get their own anonymous identity and send the same messages a browser does, so agents follow exactly the same rules.

## Credits

- [Stockfish](https://stockfishchess.org) (GPL-3.0), as a WebAssembly build from [stockfish.js](https://github.com/nmrugg/stockfish.js) by Nathan Rugg.
- [chess.js](https://github.com/jhlywa/chess.js) by Jeff Hlywa (BSD-2-Clause).
- [three.js](https://threejs.org) (MIT).
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (Apache-2.0), [ws](https://github.com/websockets/ws) (MIT), [zod](https://zod.dev) (MIT).
- Fonts: Sora, Hanken Grotesk and IBM Plex Mono, under the SIL Open Font License 1.1 (`client/public/fonts/OFL.txt`).
- 3D models (pieces, board and the debris around it) were generated with [Meshy](https://www.meshy.ai). Sound effects were generated with [ElevenLabs](https://elevenlabs.io).
- The visual language follows *Deep Field*, the author's own design system.

## License

[GNU General Public License v3.0 or later](LICENSE). Because the game ships Stockfish, the whole project is GPL-3.

If you enjoy the game, you can support it on [Ko-fi](https://ko-fi.com/tsprock).
