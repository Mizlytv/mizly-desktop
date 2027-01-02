# Working on Mizly for Windows, Mac and Linux

With Node 24:

```sh
npm ci
npm run server # fetches Mizly itself, which goes inside
npm start      # opens the app
npm test       # uses the real app against a small stand-in for Mizly
npm run pack   # makes the installer for this computer, in release/
```

- `src/main.ts`: the window, the menu, and which pages may open in it
- `src/mpv.ts`, `src/preload.cts`: runs mpv and connects it to Mizly's page. `npm run mpv` fetches it on Windows, from the mpv project, and checks its fingerprint. `npm run mpv-linux` builds the same version from the project's source, because there is no official one for Linux
- `src/linux.ts`: whether mpv can play inside the app on this Linux computer
- `src/hdr.ts`: Windows' own HDR switch
- `src/rate.ts`: the screen's speed in full screen
- `shaders/grain.glsl`: takes out heavy grain. `test/colors.py` and `test/dolby-vision.py` make the test films
- `shaders/`, the rest: [NVScaler](https://gist.github.com/agyild/7e8951915b2bf24526a9343d951db214), [ArtCNN](https://github.com/Artoriuz/ArtCNN) and [Anime4K](https://github.com/bloc97/Anime4K), unchanged, MIT licenses
- `src/settings.ts`: what can be set, and what that is for mpv
- `src/near.ts`: finds Emby, Jellyfin and Silo on the same network
- `src/update.ts`: updates of the Windows app, from this repository's releases
- `src/signed.ts` and `scripts/sign.ts`: the signature on those updates. No key is on GitHub: a new version waits as a draft until the owner runs `sudo mizly-release` on their server ([how](https://github.com/Mizlytv/Mizly/blob/main/docs/development.md#signing))
- `src/address.ts`: which addresses are accepted, and whether Mizly answers there. The same file as in the Android app
- `src/server.ts`, `scripts/get-server.ts`: run [Mizly](https://github.com/Mizlytv/Mizly) inside the app. `npm run server` fetches that, and `npm run test-alone` tests it
- `page/`: the screen that asks for an address

Mizly's page gets no access to the computer: it runs in Chromium's sandbox, without Node, and links to other sites open in your browser.

mpv comes unchanged from [its own project](https://github.com/mpv-player/mpv/releases/tag/v0.42.0), on Linux built from its source with one bug fix (`scripts/mpv.patch`), and runs as a separate program under the GPL. Its license and the address of its source code lie next to it in the app's `resources/mpv` folder.
