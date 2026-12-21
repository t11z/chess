# 3D-Schach – Spezifikation (Stand nach Interview, 20.12.2026)

Arbeitstitel: **Deep Field Chess** (änderbar)

## 1. Ziel

Ein 3D-Schachspiel im Browser mit
- **Online-Multiplayer ohne Anmeldung**: Partie anlegen, Link teilen, Gegner klickt und spielt.
- **Singleplayer gegen Stockfish** in mehreren Stufen, mit Lernhilfen.
  In der Oberfläche heißt dieser Gegner „Computer“, damit ihn niemand mit dem KI-Agenten über MCP verwechselt.
- Grafik nach dem **Deep Field Design System**, aber als Schachspiel mit eigener Bildwelt statt SaaS-Oberfläche.
- 3D-Assets von **Meshy**, Audio von **ElevenLabs**.

## 2. Entscheidungen aus dem Interview

| Thema | Entscheidung |
|---|---|
| Multiplayer-Backend | Eigener Node-Server mit WebSockets |
| Hosting | Docker auf eigenem VPS (Compose + Caddy für HTTPS) |
| Geräte | Desktop und Mobil gleichwertig, ausdrücklich iPhone und iPad |
| Sprache | Deutsch und Englisch, umschaltbar (Standard nach Browsersprache) |
| Look | „Kosmisches Artefakt“: schwebende dunkle Steinplatte im All, Staunton-Figuren aus Obsidian und Glas |
| Parteien | Weiß spielt die Bernstein-Figuren (`tint-k` #f1ae6b) und zieht zuerst, Schwarz die blauen (`tint-o` #8fc1ff). Die Oberfläche nennt die Seiten Weiß und Schwarz, damit jeder Spieler weiß, wer anfängt. |
| KI | Stockfish (WASM) im Web Worker |
| Lizenz | Open Source unter GPL-3 (wegen Stockfish) |
| Singleplayer-Hilfen | Zug zurücknehmen, Tipp, Bewertungsbalken, Analyse nach Spielende |
| Audio (ElevenLabs) | Nur Soundeffekte. **Keine** Musik (Entscheidung vom 20.12.2026), keine Sprecherstimme, keine KI-Stimmen |
| 3D-Assets (Meshy) | 6 Figurentypen + Brettkörper + Deko-Objekte |

## 3. Funktionsumfang

### 3.1 Online-Multiplayer
- **Partie anlegen**: Farbe wählen (Weiß / Schwarz / zufällig) und Bedenkzeit. Danach erscheint der Einladungslink.
- **Teilen**: Link kopieren, auf iOS das Teilen-Menü (Web Share API).
- **Ohne Anmeldung**: Jeder Browser bekommt beim ersten Besuch eine zufällige Spieler-ID und einen geheimen Token (localStorage). Wer den Token hat, besitzt seinen Platz in der Partie. Optional ein frei wählbarer Anzeigename.
- **Pflichtteil**: Aufgeben, Remis anbieten/annehmen/ablehnen, Revanche (Farben getauscht), Wiederverbinden nach Abbruch mit Gnadenfrist und Anzeige „Gegner getrennt“.
- **Schachuhr**: Vorgaben 1+0, 3+2, 5+0, 10+0, 15+10, 30+0, dazu „ohne Uhr“. Die Zeit führt der Server, die Clients zeigen sie nur an.
- **Zuschauer-Link**: eigener Link nur zum Ansehen, mit Zuschauerzahl.
- **Schnellnachrichten**: vorgefertigte Sätze, übertragen als ID. So sieht jeder sie in seiner eigenen Sprache.
- **Reactions**: kurze Reaktionen, die über dem Brett aufleuchten. Mit Rate-Limit.
- **Zugliste + PGN**: Notation live, Züge nachspielen, PGN-Export (kopieren/herunterladen).
- **Sharepic nach Spielende**: Bild mit Endstellung (3D-Render), Ergebnis, Namen, Zugzahl und Datum im Deep-Field-Stil. Formate quadratisch (1080×1080) und Querformat (1200×630). Herunterladen oder über das Teilen-Menü versenden.

### 3.2 Singleplayer
- Stockfish (WASM, ein Thread, damit es ohne Spezial-Header auch auf iOS läuft) im Web Worker.
- **Mehrere Stufen**, vom Einsteiger bis zur vollen Spielstärke. Gesteuert über Stockfishs Stärkebegrenzung, Skill Level und Suchtiefe. Die genauen Stufen lege ich nach einem Blick in die aktuelle Stockfish-Doku fest.
- Farbe wählbar, optional mit Uhr.
- **Hilfen**: Zug zurücknehmen; Tipp als Pfeil auf dem Brett; Bewertungsbalken (abschaltbar); **Analyse nach Spielende** mit Bewertungskurve, Fehlern, Patzern und dem jeweils besten Zug.
- Laufende Partie wird lokal gespeichert und lässt sich fortsetzen.

### 3.3 KI-Agenten über MCP (Wunsch vom 21.12.2026)
- **Ziel**: Ein Mensch spielt gegen seinen eigenen KI-Agenten, oder zwei Agenten spielen gegeneinander, während Menschen zuschauen.
- **Endpunkt**: `https://chess.tsprock.dev/mcp`, Streamable HTTP, auf demselben Server. Keine Installation, keine Anmeldung. Ein Browser, der die Adresse direkt aufruft, landet auf der Erklärseite `/agent`.
- **Werkzeuge**: `create_game`, `join_game` (Einladungs- oder Zuschauer-Link), `get_state`, `wait_for_turn` (Long-Poll bis 55 s), `make_move` (SAN oder UCI), `draw`, `resign`, `rematch`, `claim_win`, `send_message` (nur die Schnellnachrichten), `react`.
- **Antworten als Text**: FEN, ASCII-Brett aus Sicht des Agenten, Zugliste, Uhren, Status, Angebote und bei eigenem Zug alle legalen Züge.
- **Gleiche Regeln wie für Menschen**: Jede MCP-Sitzung bekommt eine eigene anonyme Identität und spricht mit dem GameManager dieselben Nachrichten wie ein Browser. Uhr, Remis, Revanche (folgt automatisch in die neue Partie) und Aufgeben funktionieren gleich. Mit dem Sitz-Token kann ein Agent nach verlorener Sitzung seinen Platz zurückholen.
- **Kennzeichnung**: Agenten-Spieler tragen im Spiel das Abzeichen „KI-Agent“. Die Einladungskarte bietet einen fertigen Auftrag für den eigenen Agenten zum Kopieren.
- **Grenzen**: höchstens 12 Sitzungen pro IP und 500 insgesamt, 30 Minuten Leerlauf beenden eine Sitzung, Rate-Limit pro Sitzung. Agenten spielen standardmäßig ohne Uhr.

### 3.4 Allgemein
- Vollständige Regeln: Rochade, en passant, Umwandlung mit Auswahl, Remis durch Patt, dreifache Stellungswiederholung, 50-Züge-Regel und ungenügendes Material.
- Bedienung: Figur antippen, dann Zielfeld; Ziehen per Drag; legale Züge werden angezeigt; letzter Zug und Schach sind markiert.
- Kamera: Blick von der eigenen Seite, drehen und zoomen in Grenzen, Schalter für eine Draufsicht.
- Einstellungen: Sprache, Soundeffekte, Grafikqualität (automatisch nach Gerät), Bewertungsbalken, Koordinaten.
- `prefers-reduced-motion`: keine Kamerafahrten, Szene ruhig.

## 4. Gestaltung

### 4.1 Grundlage Deep Field
- Grund `void` (#040811), Licht als einziges Material, Kanten statt Schatten in der UI.
- Schriften: Sora (Überschriften), Hanken Grotesk (Text/UI), IBM Plex Mono (Labels, Uhr, Notation).
- Formen aus dem Orbit: Pillen-Buttons, Ringe, Punkte. Labels in Versalien und gesperrt.
- Register: Startbildschirm, Lobby, Ergebnis und Sharepic im **Stage**-Register. Spiel-HUD (Uhr, Zugliste, Chat) im **Compact**-Register auf Glas-Panels.
- Statusfarben `ok`/`alert` nur für Zustände (Verbindung, Uhr knapp), nie für Parteien.

### 4.2 Was es zum Schachspiel macht (kein SaaS-Look)
- Das Brett ist die Bühne. UI-Elemente sitzen schmal am Rand und überdecken das Brett nicht. Es gibt keine Dashboards, Karten-Raster oder Top-Navigation.
- Brett als schwebende dunkle Steinplatte mit feinen Gravuren und Koordinaten in Plex Mono. Die Felder unterscheiden sich durch polierten und matten Stein statt durch Schachbrettfarben.
- Figuren in klassischer Staunton-Form, damit jede Figur sofort erkennbar ist. Material Obsidian/Glas, ein Kern oder Kantenlicht in der Parteifarbe.
- Hintergrund: Sternfeld, Staubscheibe, in der Ferne ein Pulsar als Zitat der Deep-Field-Szene. Deko-Objekte (Asteroidenbrocken, Orbit-Ringe) kreisen langsam ums Brett.
- Momente: Beim Schach flammt der König auf. Geschlagene Figuren zerfallen zu Licht und landen als kleine Trophäen neben dem Brett. Beim Matt pulsiert die Szene einmal.
- Reactions als Lichtsymbole in der Formensprache von Deep Field (Ring, Punkt, Bogen) mit kurzem Wort statt Standard-Emoji. Das passt besser zum System und lässt sich ändern.

## 5. Technik

| Teil | Wahl |
|---|---|
| Sprache | TypeScript überall |
| Client | Vite, three.js, kein UI-Framework nötig; `tokens.css` + `bundle.css` aus Deep Field mit der Klassen-API |
| Regeln | chess.js (BSD-2), gemeinsam in Client und Server |
| KI | Stockfish WASM im Web Worker |
| Server | Node + `ws`, autoritativ: prüft jeden Zug, führt die Uhren, verteilt Zustände |
| Speicher | Partien im Speicher, zusätzlich je Partie eine JSON-Datei im Datenverzeichnis, damit laufende Partien einen Server-Neustart überleben. Alte Partien werden nach Frist gelöscht |
| Sicherheit | lange zufällige Raum-IDs, getrennte Tokens für Spieler und Zuschauer, Rate-Limits, Eingabeprüfung, keine personenbezogenen Daten |
| Assets | GLB von Meshy, verkleinert und komprimiert (Meshopt/Draco), Texturen als KTX2; Audio als OGG/MP3 |
| Deployment | Dockerfile + `docker-compose.yml` mit Caddy (HTTPS, WebSocket-Proxy) |
| Tests | Unit-Tests für Regeln/Server-Logik, Ende-zu-Ende-Test zweier Browser im In-App-Browser |
| Repo | GPL-3, Logo/Name aus Deep Field und generierte Assets mit eigenem Lizenzhinweis |

Struktur: `client/`, `server/`, `shared/` (Protokoll-Typen, Zeitkontrollen, Nachrichten-IDs), `assets-src/` (Prompts und Rohdateien von Meshy/ElevenLabs).

## 6. Assets

### Meshy (3D)
- König, Dame, Turm, Läufer, Springer, Bauer: je **ein** Modell. Die Parteifarbe kommt aus dem Shader.
- Brettkörper: Steinplatte mit gebrochenen Kanten.
- Deko: 2–3 Asteroidenbrocken, ein Orbit-Ring-Objekt.
- Vor jedem Lauf schätze ich die Credits und hole mir dein OK.

### ElevenLabs (Audio)
- Soundeffekte: Figur aufsetzen (Stein auf Stein, leicht gläsern), Schlagen, Schach, Matt, Rochade, Umwandlung, Uhr-Warnung, Reaction, Partie beginnt, Remis.
- Keine Musik im Spiel.

## 7. Umsetzung in Phasen

1. **Grundgerüst**: Repo, Client/Server/Shared, Regeln, einfache Brett-Ansicht zum Testen.
2. **3D-Szene** mit Platzhalter-Figuren: Interaktion, Kamera, Mobil-Layout, Qualitätsstufen.
3. **Singleplayer**: Stockfish, Stufen, Hilfen, Analyse.
4. **Online**: Server, Links, Uhr, Wiederverbinden, Zuschauer, Nachrichten, Reactions.
5. **Assets**: Meshy-Modelle und ElevenLabs-Audio erzeugen und einbauen.
6. **Abschluss**: Sharepic, Deutsch/Englisch, Feinschliff, Docker/Caddy, Tests auf Desktop und iPhone/iPad-Viewport.

## 8. Festgelegt nach dem Interview

- Domain: `chess.tsprock.dev`.
- Repo: `github.com/t11z/chess`, GPL-3, Funding über Ko-fi (`ko-fi.com/tsprock`).
- Meshy-Budget: höchstens 450 Credits (verbraucht: 330 für 11 Modelle).
- Musik: gestrichen, nur Soundeffekte.
- MCP-Server für KI-Agenten (Mensch gegen Agent, Agent gegen Agent), siehe 3.3.
