# Changelog

## [0.2.2](https://github.com/t11z/chess/compare/v0.2.1...v0.2.2) (2026-12-21)


### Build and deployment

* build the image stage natively, so arm64 images no longer compile under emulation ([4249020](https://github.com/t11z/chess/commit/4249020d78655d813f47ea4cc2b2fb97e0612760))

## [0.2.1](https://github.com/t11z/chess/compare/v0.2.0...v0.2.1) (2026-12-21)


### Bug Fixes

* **mcp:** watching agents see only the spectator link ([700ea0e](https://github.com/t11z/chess/commit/700ea0eedf5682ea4414f6d9dc8269143dbcb5a9))
* **online:** spectators no longer receive the invite id, so a spectator link cannot take the free seat of a waiting game ([700ea0e](https://github.com/t11z/chess/commit/700ea0eedf5682ea4414f6d9dc8269143dbcb5a9))
* **server:** a malformed WebSocket upgrade request no longer crashes the server ([700ea0e](https://github.com/t11z/chess/commit/700ea0eedf5682ea4414f6d9dc8269143dbcb5a9))

## [0.2.0](https://github.com/t11z/chess/compare/v0.1.0...v0.2.0) (2026-12-21)


### Features

* blue pulsar favicon, touch icon and app icons ([6e14628](https://github.com/t11z/chess/commit/6e146285d2e4a7fb0861f87dbffc6266815b26dd))
* **board:** amber pieces play White and move first, blue pieces play Black; the UI names the sides White and Black ([6e14628](https://github.com/t11z/chess/commit/6e146285d2e4a7fb0861f87dbffc6266815b26dd))
* **engine:** call the built-in opponent "Computer" in the game and docs ([6e14628](https://github.com/t11z/chess/commit/6e146285d2e4a7fb0861f87dbffc6266815b26dd))

## 0.1.0 (2026-12-21)


### Features

* **board:** 3D board with Staunton pieces in blue and amber, floating in deep space ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **engine:** Stockfish 19 in the browser with eight levels, from Dust to Singularity ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **engine:** the running game is saved in the browser and can be resumed ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **engine:** undo, hint arrow, evaluation bar and a post-game analysis that marks mistakes and shows the better move ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* English and German, layouts for desktop, iPad and iPhone in portrait, and sound effects ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **mcp:** MCP server, so an AI agent can play against a person or another agent ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* move list with replay, PGN copy and download ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **online:** invite a friend by link, no account needed; your seat stays with your browser ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **online:** preset chat messages that each player reads in their own language, and quick reactions over the board ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **online:** server-side chess clock, draw offers, resignation, rematch with colours swapped, and a win claim when the opponent stays away ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* **online:** spectator link with a live watcher count ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
* share picture of the final position, square or wide ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))


### Build and deployment

* Docker image for linux/amd64 and linux/arm64 on ghcr.io, with a Compose file that puts Caddy in front for TLS ([9c58de3](https://github.com/t11z/chess/commit/9c58de3a150db60cd7f37acbe5ee091ae2a4f831))
