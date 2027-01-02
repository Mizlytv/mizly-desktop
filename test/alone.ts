// The app with Mizly inside it, against a small stand-in for Jellyfin: npm run test-alone. MIZLY_APP=release/… tests the packed app.
import assert from "node:assert/strict"
import {spawn} from "node:child_process"
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs"
import {createServer} from "node:http"
import type {AddressInfo} from "node:net"
import {tmpdir} from "node:os"
import {join, resolve} from "node:path"
import {_electron, type ElectronApplication, type Page} from "playwright"

const WINDOWS = process.platform === "win32", OWN = WINDOWS || !!process.env.DESKTOP   // whether mpv has to play, or the page: on Linux that takes a desktop that blends windows (test/desktop.sh)
const film = {Id: "f1", Type: "Movie", Name: "Harbor Lights", ProductionYear: 2021, RunTimeTicks: 6e8, UserData: {}, MediaSources: [{Id: "f1", Container: "mkv", SupportsDirectPlay: true, MediaStreams: [{Type: "Video", Codec: OWN ? "hevc" : "h264", Width: 640, Height: 360, Index: 0}]}]}
const asked: string[] = []
let off = false
const jellyfin = createServer((q, r) => {
  const {pathname: at, searchParams: s} = new URL(q.url!, "http://x"), say = (d: unknown) => { r.setHeader("Content-Type", "application/json"); r.end(JSON.stringify(d)) }
  asked.push(at); q.resume()
  if (off) return void q.socket.destroy()
  if (at.endsWith("/stream") || at.endsWith("/Download")) { const f = readFileSync(OWN ? "test/film.mkv" : "test/sdr.mkv"), [, from] = q.headers.range?.match(/bytes=(\d+)-/) ?? []; r.writeHead(from ? 206 : 200, {"Accept-Ranges": "bytes", "Content-Length": f.length - Number(from ?? 0), ...(from && {"Content-Range": `bytes ${from}-${f.length - 1}/${f.length}`})}); return r.end(f.subarray(Number(from ?? 0))) }
  if (at === "/System/Info/Public") return say({ServerName: "Den", Version: "10.11", Id: "a".repeat(32)})
  if (at.endsWith("AuthenticateByName")) return say({AccessToken: "secret-token", User: {Id: "u1", Name: "jake"}})
  if (at === "/UserViews") return say({Items: [{Name: "Movies", Id: "m", CollectionType: "movies"}]})
  if (at.includes("/Images/")) { r.statusCode = 404; return r.end() }
  if (at.endsWith("PlaybackInfo")) return say({PlaySessionId: "x", MediaSources: film.MediaSources})
  if (at === "/Items" || at === "/UserItems/Resume" || s.has("Ids")) return say({Items: [film]})
  say({Items: []})
}).listen(0, "127.0.0.1")
await new Promise(ok => jellyfin.once("listening", ok))

const PACKED = process.env.MIZLY_APP && resolve(process.env.MIZLY_APP), data = mkdtempSync(join(tmpdir(), "mizly-alone-"))
if (!PACKED) process.env.MIZLY_SERVER ??= resolve("vendor/server", WINDOWS ? "mizly.exe" : "mizly")
process.env.MIZLY_PAGES = `http://127.0.0.1:${(jellyfin.address() as AddressInfo).port}/pages.zip`; process.env.MIZLY_MPV_MORE ??= "--ao=null"
const electron = (await import("electron")).default as unknown as string
let app: ElectronApplication, page: Page
const args = [...(PACKED ? [] : ["."]), "--user-data-dir=" + data, "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", ...(process.env.CI && process.platform === "linux" || process.getuid?.() === 0 ? ["--no-sandbox"] : [])]
const start = async () => {
  app = await _electron.launch({executablePath: PACKED, args})
  page = await app.firstWindow(); page.setDefaultTimeout(30000)
}
const shot = async (name: string) => { if (process.env.PICTURES) { mkdirSync("test/pictures", {recursive: true}); await page.screenshot({path: `test/pictures/${process.platform}-alone-${name}.png`}).catch(() => {}) } }
const step = async (what: string, run: () => Promise<unknown>) => { await run(); console.log("ok", what) }
const until = async (what: string, run: () => unknown) => { for (let n = 0; n < 150; n++) { if (await run()) return; await new Promise(ok => setTimeout(ok, 200)) } throw Error("never " + what) }
const poster = () => page.waitForSelector("section .row .card"), answers = (at: string) => fetch(at).then(() => true, () => false)
try {
  await start()
  await step("opens without any server or internet", async () => { await page.waitForSelector(".first"); assert.equal(await page.textContent(".first h1"), "Mizly"); await shot("welcome") })
  await step("connects a media server", async () => {
    await page.click("text=Jellyfin"); await page.waitForSelector("main form")
    for (const [n, v] of [`127.0.0.1:${(jellyfin.address() as AddressInfo).port}`, "jake", "pw"].entries()) await page.fill(`main form input >> nth=${n}`, v)
    await page.click("main form button.main")
    const usual = page.getByText("Use the default settings"); await page.locator("section .row .card").or(usual).first().waitFor()   // a newer Mizly asks this first
    if (await usual.isVisible()) await usual.click()
    await poster(); await shot("home")
  })
  await step(`plays a film with ${OWN ? "mpv" : "the page's own player"}`, async () => {
    assert.equal(await page.evaluate("!!window.mizlyPlayer?.settings"), OWN)
    await page.click("section .row .card"); await page.click(".hero .main")
    await until("played", () => page.evaluate("video.currentTime > .5 && !video.paused")); await shot("film")
    console.log("  ", await page.evaluate("$('how').textContent")); await page.evaluate("closePlayer()")
  })
  if (await page!.evaluate("typeof shrink === 'function'")) await step("browses on with the film in a corner", async () => {
    await page.click(".hero .main"); await until("played", () => page.evaluate("video.currentTime > .5 && !video.paused"))
    await page.evaluate("shrink(); location.hash = '#/'"); await poster(); await until("went on", () => page.evaluate("mini && !video.paused && !document.body.classList.contains('watching')"))
    if (OWN) {   // what is really on the screen, because mpv is behind the page
      const spots = () => app.evaluate(async ({desktopCapturer, screen, BaseWindow}, at) => {
        const {size} = screen.getPrimaryDisplay(), b = BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.getContentBounds()
        const [{thumbnail: t}] = await desktopCapturer.getSources({types: ["screen"], thumbnailSize: size}), {width} = t.getSize(), p = t.toBitmap()
        return at.map(([x, y]) => { const n = ((b.y + y) * width + b.x + x) * 4; return [p[n + 2], p[n + 1], p[n]] })
      }, [inside, beside])
      const [inside, beside] = await page.evaluate("(b => [[b.x + b.width / 2, b.y + b.height / 2], [b.x - 60, b.y + b.height / 2]].map(p => p.map(Math.round)))(box.getBoundingClientRect())") as [number, number][]
      let c: number[][] = []; await until("showed the film only in the corner", async () => { c = await spots(); return c[0][1] > 60 && c[0][1] > c[0][0] * 1.5 && Math.max(...c[1]) < 60 }).catch(e => { throw Error(`${e.message}: ${JSON.stringify(c)}`) }); console.log("  ", JSON.stringify(c))
    }
    await shot("corner"); await page.evaluate("grow()"); assert.equal(await page.evaluate("document.body.classList.contains('watching') && !mini"), true); await page.evaluate("closePlayer()")
  })
  if (await page!.evaluate("typeof mayListen !== 'undefined' && mayListen")) await step("a phone is its remote", async () => {   // what a phone does that scanned the code, at this computer's address at home
    await page.click(".hero .main"); await until("played", () => page.evaluate("video.currentTime > .5 && !video.paused"))
    const phone = await page.evaluate("tellEars(true).then(() => ears.steer)") as string, stop = new AbortController()
    assert.match(phone, /^http:\/\/\d+(\.\d+){3}:\d+\/remote\/\w+$/); assert.match(await (await fetch(phone)).text(), /listen\.js/)
    await fetch(phone + "/phone1/where", {signal: stop.signal}); await until("saw the phone", () => page.evaluate("tellEars().then(() => ears.remotes === 1)"))
    const said = await fetch(phone + "/phone1/do", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({do: "pause", at: 1})}); assert.ok(said.ok, await said.text())
    await until("paused", () => page.evaluate("video.paused")); stop.abort()
    await page.evaluate("endEars(); closePlayer()")
  })
  const at = new URL(page.url()).origin
  await step("lets nobody else in", async () => assert.equal((await fetch(at + "/api/home")).status, 401))
  await step("keeps the sign-in locked", async () => { for (const f of readdirSync(join(data, "mizly"))) assert.ok(!readFileSync(join(data, "mizly", f)).includes("secret-token"), f) })
  await step("ends with the app", async () => { await app.close(); await until("ended", async () => !await answers(at)) })
  await step("remembers everything the next time", async () => { await start(); await poster() })
  if (await page!.evaluate("typeof mayKeep !== 'undefined' && mayKeep")) await step("keeps a film, and plays it without the media server", async () => {   // an older Mizly can't
    await page.evaluate("api('/api/downloads', {server: home.rows[0].items[0].server, id: 'f1', kbps: 0})")
    await until("got it", () => page.evaluate("api('/api/downloads').then(d => d.items[0]?.state === 'done')"))
    off = true; await page.reload(); await page.waitForSelector("section[aria-label='On this device'] .card"); await page.click("section[aria-label='On this device'] .card"); await page.click(".hero .main")
    await until("played", () => page.evaluate("video.currentTime > .5 && !video.paused && $('how').textContent.includes('on this device')")); await shot("kept"); await page.evaluate("closePlayer()"); off = false
    await page.evaluate("location.hash = '#/'"); await page.reload(); await poster()
  })
  // As when somebody opens a link while Mizly is running, and then one that starts it.
  await step("opens a link to a room", async () => {
    const link = (at: string) => spawn(PACKED || electron, [...args, at], {stdio: "ignore"}), code = () => page.evaluate(`document.querySelector("form.gate input")?.value ?? ""`)
    link("mizly:join/39A-7M3"); await until("showed the room", async () => await code() === "39A7M3")
    link("mizly:join/<script>"); await new Promise(ok => setTimeout(ok, 1500)); assert.equal(await code(), "39A7M3")
    await app.close(); args.push("mizly:join/K7M-Q2X"); await start(); await until("showed the room", async () => await code() === "K7MQ2X")
    await app.close(); args.pop(); await start(); await poster()
  })
  await step("comes back if Mizly itself is cut off", async () => {
    const pid = await app.evaluate(() => (globalThis as any).process._getActiveHandles().find((h: any) => h.spawnfile)?.pid as number); process.kill(pid)
    await until("came back", async () => (await fetch(new URL(page.url()).origin + "/healthz").then(r => r.ok, () => false)) && await app.evaluate((_, old) => (globalThis as any).process._getActiveHandles().find((h: any) => h.spawnfile)?.pid !== old, pid))
    await poster()
  })
  await step("asks for newer pages by itself", () => until("asked", () => asked.includes("/pages.zip")))
  // As if the servers were locked with a key from the keyring, and that is closed now. Mizly asks first, so nothing may change.
  if (process.platform === "linux") await step("keeps the servers while the keyring is closed", async () => {
    await app.close()
    const kept = join(data, "mizly.json"), servers = join(data, "mizly/device.bin"), before = readFileSync(servers)
    writeFileSync(kept, JSON.stringify({...JSON.parse(readFileSync(kept, "utf8")), lock: "bm8="})); rmSync(join(data, "mizly/key"))
    const again = spawn(PACKED || electron, args, {stdio: "ignore"})
    await new Promise(ok => setTimeout(ok, 6000)); again.kill("SIGKILL")
    assert.ok(readFileSync(servers).equals(before)); assert.ok(!existsSync(servers + ".old"))
  })
} catch (e) { await shot("failed"); console.log("why", await page!.evaluate("[!!window.mizlyPlayer, own, video.error?.message, logs.slice(-6)]").catch(String)); console.log(await page!.evaluate(() => document.body.innerText).catch(() => "")); throw e } finally { await app!?.close().catch(() => {}); jellyfin.close(); jellyfin.closeAllConnections() }
