// Mizly in a window of its own. Apart from asking for its address, everything on screen is Mizly's own page.
import {app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, screen, session, shell, type MenuItemConstructorOptions, type Rectangle} from "electron"
import {spawn} from "node:child_process"
import {randomBytes} from "node:crypto"
import {existsSync, readFileSync, renameSync, writeFileSync} from "node:fs"
import {hostname} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import {addressOf, findMizly} from "./address.ts"
import {canLayer} from "./linux.ts"
import {Discord, showing} from "./discord.ts"
import {Mpv} from "./mpv.ts"
import {hdrOf, type Hdr} from "./hdr.ts"
import {rateFor, speedOf} from "./rate.ts"
import {carry, heard, home, near, who} from "./near.ts"
import {startMizly, stopMizly} from "./server.ts"
import {fits, SETTINGS, valuesOf, type Values} from "./settings.ts"
import {updates, type Updates} from "./update.ts"

const USUAL = "https://app.mizly.org"   // what the app opens, until someone changes it to a Mizly of their own
const ASK = pathToFileURL(join(app.getAppPath(), "page/address.html")).href
const MAC = process.platform === "darwin"

// ---------- what is remembered
type Kept = {server?: string, lock?: string, bounds?: Rectangle, full?: boolean, hdr?: "ours", player?: Values}
const file = join(app.getPath("userData"), "mizly.json")
let kept: Kept = {}
try { kept = JSON.parse(readFileSync(file, "utf8")) ?? {} } catch {}
const keep = (more: Kept) => { kept = {...kept, ...more}; try { writeFileSync(file + ".new", JSON.stringify(kept)); renameSync(file + ".new", file) } catch {} }   // in one go, because half a file would lose the key to someone's servers

// On Windows and Linux, mpv plays the video. It draws into the window with the frame (host), and the page lies on top of that in a see-through one (win).
// On a Mac, and where Linux can't do that, there's one window, and the page plays the video itself.
const LINUX = process.platform === "linux", PLAYER = process.env.MIZLY_MPV ?? join(process.resourcesPath, "mpv", LINUX ? "mpv" : "mpv.exe")
const WAYLAND = LINUX && app.commandLine.getSwitchValue("ozone-platform") === "wayland", TOLD = process.argv.some(a => a.startsWith("--ozone-platform"))
const LAYERS = existsSync(PLAYER) && (!LINUX || !(WAYLAND && TOLD) && await canLayer(PLAYER))
if (WAYLAND && LAYERS) {   // there, one program can't draw into another's window. Electron only listens to this when it starts.
  app.relaunch({args: [...process.argv.slice(1), "--ozone-platform=x11"], execPath: process.env.APPIMAGE ?? process.execPath}); app.exit()
}
const SHADERS = ["../shaders", "shaders"].map(at => join(app.getAppPath(), at)).find(f => existsSync(join(f, "grain.glsl"))) ?? ""   // next to the packed app, or in this folder
// With Mizly itself next to it, the app needs no server anywhere: it runs that, and shows its page.
const MIZLY = process.env.MIZLY_SERVER ?? join(process.resourcesPath, "server", process.platform === "win32" ? "mizly.exe" : "mizly"), ALONE = existsSync(MIZLY)
const CONF = join(app.getPath("userData"), "mpv.conf")   // for people who know mpv
/** Opens it in a text editor, and makes it first if it isn't there. */
function openConf() {
  if (!existsSync(CONF)) writeFileSync(CONF, readFileSync(join(app.getAppPath(), "page/mpv.conf")))
  if (process.platform === "win32") spawn("notepad.exe", [CONF], {detached: true, stdio: "ignore"}).on("error", () => shell.showItemInFolder(CONF)).unref()   // Windows has no program for .conf files
  else void shell.openPath(CONF).then(why => { if (why) shell.showItemInFolder(CONF) })
}
let win: BrowserWindow | null = null, host: BaseWindow | null = null, mpv: Mpv | null = null, news: Updates | null = null
let server = addressOf(kept.server) ?? USUAL, door = "", pace = () => {}

// ---------- going somewhere
const open = (to = server) => { server = to; if (!ALONE || door) win?.loadURL(door || to + "/").catch(() => {}) }   // did-fail-load below says what went wrong
/** The code of a Watch together room, if one of these is a link to it: mizly:join/39A-7M3, from mizly.org/join. Any web page can make one, so it's nothing but a code. */
const roomIn = (all: string[]) => all.map(a => /^mizly:(?:\/\/)?join\/([a-z0-9]{3})-?([a-z0-9]{3})\/?$/i.exec(a)).find(m => m)?.slice(1).join("").toUpperCase() ?? ""
let room = roomIn(process.argv)
/** Shows the room once Mizly's page is there. It asks for a name first, so nobody joins by just opening a link. */
function enter() {
  if (!room || !win || win.webContents.isLoadingMainFrame() || addressOf(win.webContents.getURL()) !== server) return
  win.webContents.executeJavaScript(`location.hash = "#/party/${room}"`).catch(() => {}); room = ""
}
/** The key that locks what Mizly keeps on this computer. The system keeps that key, so only this person's account can use it. Null if they'd rather close Mizly than lose their servers. */
function lock() {
  if (kept.lock) {
    try { return safeStorage.decryptString(Buffer.from(kept.lock, "base64")) } catch {}
    // On Linux the keyring can be closed for now. With another key, Mizly would throw the servers away.
    if (!dialog.showMessageBoxSync({type: "warning", message: "Mizly can't open your sign-ins", buttons: ["Close Mizly", "Start over"], defaultId: 0, cancelId: 0,
      detail: `This computer keeps the key to them, and didn't give it.${LINUX ? " Unlock your keyring, then open Mizly again." : ""} If you start over, you connect your servers again.`})) return null
    keep({lock: undefined})
  } else if (existsSync(join(app.getPath("userData"), "mizly/key"))) return ""   // from when this computer had nothing to keep it in
  if (!safeStorage.isEncryptionAvailable()) return ""   // Mizly then keeps one itself
  const key = randomBytes(32).toString("base64")
  keep({lock: safeStorage.encryptString(key).toString("base64")})
  return key
}
/** The app's own page: asks for an address, or says that the chosen one can't be reached. */
const ask = (about: {note?: string, typed?: string, lost?: string} = {}) => win?.loadURL(`${ASK}?${new URLSearchParams({usual: USUAL.slice(8), server, ...about})}`).catch(() => {})
async function connect(typed: string) {
  const to = addressOf(typed || USUAL)
  if (!to) return ask({typed, note: "Enter an address like watch.example.com or 192.168.1.20:8000."})
  try {
    const found = await findMizly(to)
    if (!found) return ask({typed, note: `${to} answers, but it isn't a Mizly.`})
    keep({server: found}); open(found)
  } catch { ask({typed, note: `No answer from ${to}. Check the address and that Mizly is running.`}) }
}
const goBack = () => win?.webContents.executeJavaScript(`document.fullscreenElement ? (document.exitFullscreen(), true) : typeof appBack === "function" && appBack()`)
  .catch(() => false).then(done => { if (!done && win?.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack() })

const outside = (url: string) => { if (/^https?:\/\//.test(url)) shell.openExternal(url).catch(() => {}) }

function show() {
  // A window that was on a screen that is gone now starts in the middle of the one that's left.
  const b = kept.bounds, seen = b && screen.getAllDisplays().some(({workArea: a}) => b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 80)
  const frame = {width: 1280, height: 800, ...(seen ? b : {}), minWidth: 420, minHeight: 480, title: "Mizly", autoHideMenuBar: true, show: false,
    ...(LINUX && {icon: join(app.getAppPath(), "page/icon.png")})}
  const webPreferences = {spellcheck: false}   // the spell checker would fetch word lists from Google
  if (LAYERS) {
    host = new BaseWindow({...frame, backgroundColor: "#000000"})
    win = new BrowserWindow({parent: host as BrowserWindow, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, skipTaskbar: true, show: false,
      webPreferences: {...webPreferences, preload: join(app.getAppPath(), "dist/preload.cjs"), disableHtmlFullscreenWindowResize: true}})
    layers(host, win)
  } else host = win = new BrowserWindow({...frame, backgroundColor: "#101012", webPreferences})
  if (kept.full) host.maximize()
  win.once("ready-to-show", () => { host?.show(); win?.show(); win?.focus() })
  host.on("close", () => { if (host) keep({bounds: host.getNormalBounds(), full: host.isMaximized()}) })
  host.on("closed", () => { mpv?.quit(); mpv = null; if (LAYERS) win?.destroy(); win = host = null })
  for (const one of new Set<BaseWindow>([host, win])) one.on("app-command" as "focus", ((_: unknown, what: string) => { if (what === "browser-backward") goBack() }) as () => void)   // the extra button on a mouse

  const page = win.webContents
  page.on("will-navigate", e => {
    const at = page.getURL(), own = at.startsWith(ASK)
    if (own && e.url.startsWith("mizly:")) {
      e.preventDefault()
      const [, what, typed = ""] = e.url.match(/^mizly:(\w+)\??(.*)$/) ?? []
      return void (what === "open" ? connect(decodeURIComponent(typed)) : what === "again" ? open() : what === "ask" && ask())
    }
    if (e.url === "mizly:servers" && addressOf(at) === server) { e.preventDefault(); return ask() }
    if (addressOf(e.url) === server) return   // everything else belongs in the browser, also Plex's own site
    e.preventDefault(); outside(e.url)
  })
  page.setWindowOpenHandler(({url}) => { outside(url); return {action: "deny"} })
  page.on("did-fail-load", (_, code, why, url, main) => {
    if (main && ALONE && code !== -3 && addressOf(url) === server) return void setTimeout(open, 1000)   // it is just starting again
    if (main && code !== -3 && !url.startsWith("file:")) ask({lost: /CERT/.test(why) ? "This computer doesn't trust its security certificate." : "Check that it's running and that this computer is connected."})
  })
  page.on("render-process-gone", () => open())
  page.on("did-stop-loading", enter)
  open()
}

/** Keeps the page exactly on top of the window with the frame, and starts the player behind it. */
function layers(host: BaseWindow, win: BrowserWindow) {
  const fit = () => { if (!host.isDestroyed() && !win.isDestroyed() && !host.isMinimized()) win.setBounds(host.getContentBounds()); mpv?.lift() }
  for (const e of ["resize", "move", "maximize", "unmaximize", "restore", "show", "enter-full-screen", "leave-full-screen"] as const) host.on(e as "resize", () => { fit(); setTimeout(fit, 60) })
  host.on("focus", () => { if (!win.isDestroyed()) win.focus() })
  host.on("leave-full-screen", () => { win.webContents.executeJavaScript("document.fullscreenElement && document.exitFullscreen()").catch(() => {}) })
  win.on("close", e => { if (!host.isDestroyed()) { e.preventDefault(); host.close() } })   // Alt+F4 goes to the page's window
  win.on("page-title-updated", (_, title) => host.setTitle(title))
  win.webContents.on("enter-html-full-screen", () => host.setFullScreen(true)); win.webContents.on("leave-html-full-screen", () => host.setFullScreen(false))
  const handle = host.getNativeWindowHandle(), id = String(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE())
  const tell = (what: {name: string, data?: unknown}) => { if (!win.isDestroyed()) win.webContents.send("own", what) }
  // In full screen the screen follows the film's speed, and HDR goes on for an HDR film where the screen can. One change at a time, and between two episodes it waits for the next.
  let fps = 0, turn: Promise<unknown> = Promise.resolve(), changed: NonNullable<ReturnType<NonNullable<typeof speedOf>>> | null = null, later: NodeJS.Timeout | undefined
  const full = () => !host.isDestroyed() && host.isFullScreen()
  let bright = false, lit: Hdr | null = null
  if (kept.hdr === "ours") { hdrOf?.(id)?.set(false); keep({hdr: undefined}) }   // the app was cut off before it could put HDR back
  const light = async (on: boolean) => {
    if (!on && lit) { await lit.set(false); lit = null; keep({hdr: undefined}) }
    if (!on || lit) return
    const screen = hdrOf?.(id)
    if (!screen?.can || screen.on) return
    keep({hdr: "ours"})
    if (await screen.set(true)) lit = screen; else keep({hdr: undefined})
  }
  host.on("close", () => { if (lit) { lit.setNow(false); lit = null; keep({hdr: undefined}) } })
  const follow = async () => {
    const film = full() && fps > 0
    const v = valuesOf(kept.player), before = !!changed || !!lit
    if (film) await light(bright && !!v.dynamic)
    if (!film || !v.refresh) { await changed?.set(0); changed = null }
    else { const screen = speedOf?.(id), hz = screen ? rateFor(fps, screen.now, screen.all) : 0; if (hz && await screen!.set(hz)) changed = screen! }
    if (!film) await light(false)
    if (film && !before && (changed || lit) && v.delay) mpv?.hold(Number(v.delay))
    if (!host.isDestroyed()) tell({name: "screen-hz", data: speedOf?.(id)?.now ?? null})
  }
  pace = () => { clearTimeout(later); later = setTimeout(() => { turn = turn.then(follow).catch(() => {}) }, full() && !fps ? 5000 : 0) }
  for (const e of ["enter-full-screen", "leave-full-screen"] as const) host.on(e as "resize", () => pace())
  mpv = new Mpv(PLAYER, id, what => { tell(what); if (what.name === "container-fps") { fps = Number(what.data) || 0; pace() } if (what.name === "video-params" && what.data) { bright = /pq|hlg/.test((what.data as {gamma?: string}).gamma ?? ""); pace() } }, valuesOf(kept.player), SHADERS, join(app.getPath("userData"), "mpv"), app.userAgentFallback, CONF, process.env.MIZLY_MPV_MORE?.split(" "))
  win.webContents.on("did-start-navigation", e => { if (e.isMainFrame && !e.isSameDocument) mpv?.stop() })
  fit()
}

/** Only Mizly's own page may use the player, and only for what it needs. */
const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame && addressOf(e.senderFrame!.url) === server
const web = (url: unknown) => typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url) ? url : ""
ipcMain.on("own-settings", e => { const v = valuesOf(kept.player); if (trusted(e) && mpv) void heard(); e.returnValue = trusted(e) && mpv ? {list: SETTINGS.filter(s => !LINUX || !s.windows).map(s => ({...s, value: v[s.name]})), update: news?.now()} : null })
ipcMain.on("device", e => { e.returnValue = trusted(e) ? hostname() : "" })
ipcMain.handle("near", async e => trusted(e) ? Promise.all((await near()).map(async n => ({...n, ...await who(n.address)}))) : [])
ipcMain.handle("home", (e, o) => trusted(e) ? home(o) : "")
ipcMain.handle("who", (e, address) => trusted(e) ? who(address) : null)
ipcMain.handle("carry", (e, o) => trusted(e) && o ? carry(o) : {status: 0})
let night = false   // as the page last said
const discord = new Discord()
ipcMain.on("own", (e, what: string, o: any) => {
  if (trusted(e) && what === "discord") return discord.show(showing(o))   // also without mpv
  if (!trusted(e) || !mpv) return
  if (what === "stop") mpv.stop()
  if (what === "conf") openConf()
  if (what === "update") o === "install" ? news?.install() : news?.look()
  if (what === "load" && web(o?.url)) mpv.load(web(o.url), Number(o.start) || 0, o.pick ? {audio: Number(o.pick.audio) || 0, sub: Number(o.pick.sub) || 0} : null, web(o.subs))
  if (what === "change") {
    const s = SETTINGS.find(s => s.name === o?.name)
    if (s && fits(s, o.value)) { keep({player: {...kept.player, [s.name]: o.value}}); mpv.change({...valuesOf(kept.player), night}); pace() }
  }
  if (what === "set") {
    const n = Number(o?.value)
    if (o?.name === "time" && n >= 0) mpv.seek(n)
    if (o?.name === "pause" || o?.name === "mute") mpv.set(o.name, !!o.value)
    if ((o?.name === "sub-delay" || o?.name === "audio-delay") && Math.abs(n) <= 60) mpv.set(o.name, n)
    if (o?.name === "night" && night !== !!o.value) { night = !!o.value; mpv.change({...valuesOf(kept.player), night}) }
    if (o?.name === "corner") {   // where in the window the film goes while someone browses: what stays free on each side
      const at = Array.isArray(o.value) && o.value.length === 4 && o.value.every((x: unknown) => typeof x === "number" && x >= 0 && x < 1) ? o.value as number[] : [0, 0, 0, 0]
      ;["left", "top", "right", "bottom"].forEach((side, k) => mpv!.set("video-margin-ratio-" + side, at[k]))
    }
    if (o?.name === "zoom" && n >= 1 && n <= 4) mpv.set("video-zoom", Math.log2(n))   // mpv counts in doublings
    if (o?.name === "glimpse") mpv.glimpse()
    if (o?.name === "speed" && n >= .25 && n <= 4) mpv.set("speed", n)
    if (o?.name === "volume" && n >= 0 && n <= 1) mpv.set("volume", Math.cbrt(n) * Number(valuesOf(kept.player).loudest))   // mpv's scale is made for the ear, the page's isn't
  }
})

function menu() {
  const view: MenuItemConstructorOptions[] = [
    {label: "Back", accelerator: MAC ? "Cmd+[" : "Alt+Left", click: goBack},
    {label: "Reload", accelerator: "CmdOrCtrl+R", click: () => open()},
    ...(ALONE ? [] : [{label: "Change address…", click: () => ask()}]), {type: "separator"},
    {role: "resetZoom"}, {role: "zoomIn"}, {role: "zoomOut"}, {type: "separator"}, {role: "togglefullscreen"}, {role: "toggleDevTools"}]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(MAC ? [{role: "appMenu"} as const] : [{label: "File", submenu: [{role: "quit"} as const]}]), {role: "editMenu"}, {label: "View", submenu: view}, {role: "windowMenu"}]))
}

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")   // another screen of yours may start a film here
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", (_, more) => { if (host?.isMinimized()) host.restore(); host?.focus(); room = roomIn(more) || room; enter() })
  app.on("open-url", (e, link) => { e.preventDefault(); room = roomIn([link]) || room; enter() })   // how a Mac says it
  if (app.isPackaged) app.setAsDefaultProtocolClient("mizly")
  // Sites see an ordinary Chrome. The last part lets Mizly's own page know where it is.
  app.userAgentFallback = app.userAgentFallback.replace(/ (?:mizly[\w-]*|Electron)\/\S+/gi, "") + ` MizlyDesktop/${app.getVersion()}`
  app.whenReady().then(() => {
    nativeTheme.themeSource = "dark"
    // A page may copy an invite link, fill the screen and keep it awake. Nothing here needs a camera, a microphone or a place.
    const fine = ["clipboard-sanitized-write", "fullscreen", "screen-wake-lock"]
    session.defaultSession.setPermissionRequestHandler((_, what, answer) => answer(fine.includes(what)))
    session.defaultSession.setPermissionCheckHandler((_, what) => fine.includes(what))
    news = updates(u => { if (win && !win.isDestroyed()) win.webContents.send("own", {name: "update", data: u}) })
    menu(); show()
    const key = ALONE ? lock() : null
    if (ALONE && key === null) return app.quit()
    if (key !== null) startMizly(MIZLY, join(app.getPath("userData"), "mizly"), key, at => { door = at; open(addressOf(at)!) },
      why => { dialog.showErrorBox("Mizly couldn't start", why); app.quit() })
  }).catch(e => { dialog.showErrorBox("Mizly couldn't start", String(e)); app.quit() })
  const end = () => { discord.close(); mpv?.quit(); stopMizly() }
  app.on("will-quit", end)
  app.on("before-quit", () => setTimeout(() => { end(); app.exit() }, 5000))   // on Linux a window sometimes never says that it's closed, and Mizly stayed open without one
  app.on("window-all-closed", () => { if (!MAC) app.quit() })
  app.on("activate", () => { if (!win) show() })
}
