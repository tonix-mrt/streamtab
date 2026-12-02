# StreamTab

Chrome-Erweiterung (Manifest V3), mit der eingebettete Videos als roher Videostream in einem eigenständigen Tab oder als komplette Seiten-Playlist abgespielt und heruntergeladen werden können.

## Funktionen

- **Roher Videostream im eigenen Tab**: Spielt `<video>`-Elemente (inkl. verschachtelter `<iframe>`-Einbettungen und Shadow-DOMs) ohne Einbettungs-UI ab.
- **Direkt- & Live-Stream-Modus**:
  - `http://` / `https://`-Streams werden direkt im Player-Tab wiedergegeben.
  - `blob:` / MSE-Streams (z. B. YouTube, Vimeo, HLS/DASH) werden per `captureStream()` und lokalem WebRTC-Loopback übertragen – ähnlich wie Bild-in-Bild.
- **Playlist-Tab**: Öffnet alle auf einer Seite gefundenen Videos in einem gemeinsamen Player-Tab mit Videoliste, Längenanzeige und Auto-Weiter.
- **Downloads**: Direkter Einzel-Download (`⬇`), Mehrfachauswahl per Checkbox (`Auswahl laden`) und `Alle laden`.
- **Inkognito-Unterstützung**: Läuft im `split`-Modus, sodass Videos aus privaten Fenstern im selben privaten Fenster geöffnet werden.

## Installation (Entwicklermodus)

1. `chrome://extensions` in Chrome öffnen.
2. Oben rechts **Entwicklermodus** aktivieren.
3. Auf **Entpackte Erweiterung laden** klicken und den Projektordner auswählen.
4. *(Optional für private Fenster)*: Unter **Details** den Schalter **In Inkognito zulassen** aktivieren.
