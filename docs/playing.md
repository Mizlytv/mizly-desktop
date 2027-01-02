# How films play on a computer

- On Windows and Linux, Alt shows the menu.
- **Windows plays films with [mpv](https://mpv.io)**, like Plex's and Plezy's own apps: 4K HEVC as it is, HDR when Windows has HDR switched on, and all soundtracks and
  subtitles of the file. Dolby Vision films show in their right colors, sent as HDR10 because Windows gives players like this no way to send Dolby Vision itself.
  *Settings, Video playback* has the same choices as Plezy, starting from the same values: HDR, matching the screen's refresh rate and dynamic range, sharper pictures (NVScaler,
  ArtCNN, Anime4K), passthrough of Dolby, Atmos and DTS, channels, loudness and subtitles. *Less film grain* is Mizly's own. How the
  picture is drawn (the curve that fits HDR to a normal screen, and the filters) is set to look like Plex. On a Mac the
  built-in browser engine plays them, as on the website.
- **Linux plays films with mpv too**, drawn the same way. HDR films are fitted to a normal screen for now, and the screen keeps its own refresh rate. On a Wayland desktop the app
  runs through XWayland for this. Where mpv can't lie behind the page (no compositor, or no XWayland), the browser engine plays films as before. `--ozone-platform=wayland` chooses that by hand.
- **Your own `mpv.conf`:** *Settings, Video playback, Advanced* opens it in a text editor. What's in there wins over Mizly's settings, from the next film. A mistake costs only its own line.
- **Updates:** Mizly's pages update quietly, and are used from the next start. The Windows app looks for a newer version of itself, fetches it in the background, and installs it when you close it or press
  *Restart to update* in Settings. On Mac and Linux, download it again.
