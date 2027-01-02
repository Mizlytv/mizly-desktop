// Uses the real app against a small stand-in for Mizly: npm test. With PICTURES=1 it also keeps what it saw. MIZLY_APP=release/… tests the packed app, and MIZLY_STORE=1 says it's the one for the Store.
import assert from "node:assert/strict"
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {createSocket} from "node:dgram"
import {createServer as listenTo} from "node:net"
import {PLEX, SILO} from "../src/near.ts"
import {signed} from "../scripts/sign.ts"
import {list} from "../scripts/get-server.ts"
import {generateKeyPairSync, sign} from "node:crypto"
import {createServer, type Server} from "node:http"
import type {AddressInfo} from "node:net"
import {hostname, tmpdir} from "node:os"
import {join, resolve} from "node:path"
import {_electron, type ElectronApplication, type Page} from "playwright"
import {pipes} from "../src/discord.ts"
import {hdrOf} from "../src/hdr.ts"
import {rateFor, speedOf} from "../src/rate.ts"
import {mpvOf, namedIn, SETTINGS, shadersOf, valuesOf} from "../src/settings.ts"

const FILMS = ["film", "dolby-vision", "dolby-vision-8", "colors", "teal", "window", "grain", "scenes", "sdr"]
const listen = (mizly: boolean, port = 0) => new Promise<Server>(ok => {
  const s = createServer((q, r) => {
    if (q.url === "/api/auth/options") { r.setHeader("Content-Type", "application/json"); return r.end(mizly ? `{"setup":false}` : "{}") }
    const by = q.headers["user-agent"] ?? ""
    if (q.url === "/missing" || q.url?.endsWith(".mkv") && !(by.includes("Chrome") && by.includes("MizlyDesktop"))) { r.statusCode = 403; return r.end() }
    const name = FILMS.find(f => q.url === `/${f}.mkv`)
    if (name) {
      const film = readFileSync(`test/${name}.mkv`), [, from] = q.headers.range?.match(/bytes=(\d+)-/) ?? []
      r.writeHead(from ? 206 : 200, {"Content-Type": "video/x-matroska", "Accept-Ranges": "bytes", "Content-Length": film.length - Number(from ?? 0), ...(from && {"Content-Range": `bytes ${from}-${film.length - 1}/${film.length}`})})
      return r.end(film.subarray(Number(from ?? 0)))
    }
    r.setHeader("Content-Type", "text/html")
    r.end(`<title>Mizly</title><h1>Hello from Mizly</h1><a id="out" href="https://example.com/x">out</a><a id="new" target="_blank" href="https://example.com/new">new</a><a id="own" href="/own">own</a><a id="servers" href="mizly:servers">Change Mizly</a><a id="bad" href="file:///etc/passwd">file</a>`)
  }).listen(port, "127.0.0.1", () => ok(s))
})
const at = (s: Server) => "http://127.0.0.1:" + (s.address() as AddressInfo).port
const pictures = process.env.PICTURES ? "test/pictures" : ""
if (pictures) mkdirSync(pictures, {recursive: true})

const PACKED = process.env.MIZLY_APP && resolve(process.env.MIZLY_APP)
let app: ElectronApplication, page: Page
async function start(data: string) {
  // No name on the internet leads anywhere here, so the test never touches the real Mizly.
  app = await _electron.launch({executablePath: PACKED, args: [...(PACKED ? [] : ["."]), "--user-data-dir=" + data, "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", ...(process.env.CI && process.platform === "linux" || process.getuid?.() === 0 ? ["--no-sandbox"] : [])]})
  page = await app.firstWindow(); page.setDefaultTimeout(20000)
  await app.evaluate(({shell}) => { (globalThis as any).outside = []; shell.openExternal = async (url: string) => { (globalThis as any).outside.push(url) } })
}
const outside = () => app.evaluate(() => (globalThis as any).outside.splice(0) as string[])
const press = (id: string) => page.evaluate(id => document.querySelector<HTMLElement>(id)!.click(), id)   // Playwright's own click waits for a page that the app doesn't let in
const heading = (text: string) => page.waitForFunction(t => document.querySelector("h1")?.textContent === t, text)
const shot = async (name: string) => { if (pictures) await page.screenshot({path: `${pictures}/${process.platform}-${name}.png`}).catch(() => {}) }   // some build machines can't
const step = async (what: string, run: () => Promise<unknown>) => { await run(); console.log("ok", what) }

// The app brings mpv on Windows and Linux. MIZLY_MPV can point to another one.
const MPV = resolve(PACKED ? join(PACKED, "../resources/mpv") : "vendor/mpv", process.platform === "win32" ? "mpv.exe" : "mpv"), OWN = process.env.MIZLY_MPV ??= existsSync(MPV) ? MPV : ""
if (!OWN || PACKED) delete process.env.MIZLY_MPV   // the packed app has to find its own
const LOG = join(mkdtempSync(join(tmpdir(), "mizly-log-")), "mpv.log")
if (OWN) process.env.MIZLY_MPV_MORE = (process.env.MIZLY_MPV_MORE ?? "--ao=null") + " --log-file=" + LOG   // build machines have no sound card
/** What is really on the screen, at a place in the window from 0 to 1: how much red, green and blue. */
const seen = (x: number, y: number) => app.evaluate(async ({desktopCapturer, screen, BaseWindow}, [x, y]) => {
  const {size, scaleFactor: k} = screen.getPrimaryDisplay(), b = BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.getContentBounds()
  const [{thumbnail: t}] = await desktopCapturer.getSources({types: ["screen"], thumbnailSize: {width: size.width * k, height: size.height * k}})
  const {width, height} = t.getSize(), at = (Math.round((b.y + b.height * y) / size.height * height) * width + Math.round((b.x + b.width * x) / size.width * width)) * 4, p = t.toBitmap()
  return [p[at + 2], p[at + 1], p[at]]
}, [x, y])

await step("takes only a Mizly that its owner signed", async () => {
  const k = generateKeyPairSync("ed25519"), pub = k.publicKey.export({format: "der", type: "spki"}).toString("base64"), said = "commit x\nat 1\nabc  mizly\n"
  const file = `${said}signature ${sign(null, Buffer.from(said), k.privateKey).toString("base64")}\n`
  assert.ok(list(file, pub).includes("abc  mizly"))
  for (const [text, key] of [[file.replace("abc", "abd"), pub], [file, undefined], [said, pub], ["", pub]] as [string, string?][]) assert.throws(() => list(text, key), /isn't signed/)
})
await step("keeps only settings that exist", async () => {
  const start = valuesOf(undefined)
  assert.equal("tone" in valuesOf({tone: "scene"}), false)   // a setting from before 0.6.3
  assert.deepEqual(valuesOf({hdr: "yes", shader: "../../x", size: 1e9, color: "red;", place: 1.5, unknown: true}), start)
  assert.deepEqual(valuesOf({hdr: false, shader: "grain", size: 50, color: "#FFcc00"}), {...start, hdr: false, shader: "grain", size: 50, color: "#FFcc00"})
  assert.equal(mpvOf({...start, passthrough: true})["audio-spdif"], "ac3,eac3,dts-hd,truehd"); assert.equal(mpvOf({...start, passthrough: true, channels: "stereo"})["audio-spdif"], "")
  assert.equal(mpvOf({...start, back: 100, backColor: "#102030"})["sub-back-color"], "#ff102030")
  for (const [id] of SETTINGS.find(s => s.name === "shader")!.choices!) for (const f of shadersOf(id)) assert.ok(existsSync(`shaders/${f}.glsl`), f)
})
await step("knows what someone's own mpv.conf sets", async () => {
  assert.deepEqual([...namedIn("\uFEFF# a=1\nno-deband\n  --scale = x # y\r\nglsl-shader=a\nvf=\nsub-outline-size=2\n[hdr]\nhwdec=no")], ["deband", "scale", "glsl-shaders", "vf", "sub-border-size"])
  assert.equal(namedIn(readFileSync("page/mpv.conf", "utf8")).size, 0)   // the file it starts with changes nothing
})
await step("picks the screen's speed for a film", async () => {
  const usual = [24, 23, 30, 29, 50, 59, 60, 100, 119, 120]
  for (const [fps, now, all, want] of [[23.976, 60, usual, 23], [24, 60, usual, 24], [25, 60, usual, 50], [25, 60, [24, 25, 60], 25], [29.97, 60, usual, 0], [23.976, 120, usual, 0], [23.976, 144, [60, 144], 0], [23.976, 60, [60], 0], [25, 60, [60, 100], 100], [59.94, 24, usual, 59], [0, 60, usual, 0], [1000, 60, usual, 0]] as const)
    assert.equal(rateFor(fps, now, [...all]), want, `${fps} on ${now}`)
})
if (speedOf) await step("sets the screen's speed and puts it back", async () => {
  const was = speedOf!("0")!; console.log("  ", was.now, "of", was.all.join(" "))
  assert.ok(was.all.includes(was.now))
  for (const hz of was.all) { assert.ok(await was.set(hz), `set ${hz}`); assert.equal(speedOf!("0")!.now, hz) }
  assert.ok(await was.set(0)); assert.equal(speedOf!("0")!.now, was.now)
})

if (hdrOf) await step("knows whether the screen can do HDR", async () => {
  const s = hdrOf!("0"); console.log("  ", s); assert.ok(s, "no answer about HDR")
  if (s.can) for (const on of [!s.on, s.on]) { assert.ok(await s.set(on)); assert.equal(hdrOf!("0")!.on, on) }
})

/** How uneven a small patch of the screen is. */
const rough = (x: number, y: number) => app.evaluate(async ({desktopCapturer, screen, BaseWindow}, [x, y]) => {
  const {size, scaleFactor: k} = screen.getPrimaryDisplay(), b = BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.getContentBounds()
  const [{thumbnail: t}] = await desktopCapturer.getSources({types: ["screen"], thumbnailSize: {width: size.width * k, height: size.height * k}})
  const {width} = t.getSize(), p = t.toBitmap(), left = Math.round((b.x + b.width * x) * k), top = Math.round((b.y + b.height * y) * k), v: number[] = []
  for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) v.push(p[((top + j) * width + left + i) * 4 + 1])
  const mean = v.reduce((a, b) => a + b) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length)
}, [x, y])

const data = mkdtempSync(join(tmpdir(), "mizly-")), one = await listen(true), two = await listen(true), other = await listen(false)
try {
  await start(data)
  await step("opens app.mizly.org, and says so when it can't", async () => { await heading("Can't reach https://app.mizly.org"); await shot("lost") })
  await step("asks for another address", async () => {
    await press("#change"); await heading("Where is your Mizly?"); await shot("address")
    for (const [typed, answer] of [["not an address", /Enter an address/], [at(other), /isn't a Mizly/], ["127.0.0.1:1", /No answer/]] as const) {
      await page.fill("input", typed); await press("form button")
      await page.waitForFunction(r => new RegExp(r).test(document.querySelector("#note")?.textContent ?? ""), answer.source)
      assert.equal(await page.inputValue("input"), typed)
    }
    await page.fill("input", at(one)); await page.press("input", "Enter"); await heading("Hello from Mizly")
  })
  await step("the page knows it's in the app, and other sites see a Chrome", async () => {
    const agent = await page.evaluate(() => navigator.userAgent)
    assert.match(agent, / Chrome\/\d+\S* Safari\/\S+ MizlyDesktop\/\d+\.\d+\.\d+$/); assert.doesNotMatch(agent, /Electron/)
  })
  await step("links to other sites open in the browser", async () => {
    for (const id of ["#out", "#new", "#bad"]) { await press(id); await page.waitForTimeout(300) } await page.waitForTimeout(500)
    assert.deepEqual(await outside(), ["https://example.com/x", "https://example.com/new"]); assert.equal(page.url(), at(one) + "/"); assert.equal(app.windows().length, 1)
    await press("#own"); await page.waitForURL(at(one) + "/own")
  })
  await step("a page gets nothing from the computer", async () => {
    assert.equal(await page.evaluate(() => typeof (globalThis as any).require + typeof (globalThis as any).process), "undefinedundefined")
    assert.equal(await page.evaluate(() => Notification.requestPermission()), "denied")
    assert.equal(await page.evaluate(() => navigator.permissions.query({name: "geolocation"}).then(p => p.state)), "denied")
  })
  await step("plays what films are made of", async () => {
    const can = await page.evaluate(() => Object.fromEntries(["avc1.640028", "hvc1.1.6.L120.90", "av01.0.08M.08", "mp4a.40.2"].map(c => [c, MediaSource.isTypeSupported(`video/mp4; codecs="${c}"`)])))
    console.log("  ", JSON.stringify(can)); assert.ok(can["avc1.640028"] && can["mp4a.40.2"])
  })
  if (OWN) await step("mpv plays the film behind the page", async () => {
    await page.goto(at(one) + "/")
    await page.evaluate(url => {
      document.documentElement.innerHTML = `<body style="margin:0"><div id="box" style="position:fixed;left:0;top:0;width:25%;height:25%;background:#fff"></div></body>`
      const w = window as any
      w.heard = {}; w.events = []
      w.mizlyPlayer.on((h: any) => { if (h.name === "failed") w.why = h.data; if ("data" in h && h.name !== "failed") w.heard[h.name] = h.data; else w.events.push(h.name) })
      w.mizlyPlayer.set("volume", .5); w.mizlyPlayer.set("pause", false); w.mizlyPlayer.load({url: url + "/film.mkv", start: 2, pick: {audio: 2, sub: 0}})
    }, at(one))
    const heard = () => page.evaluate(() => (window as any).heard)
    await page.waitForFunction(() => (window as any).heard["time-pos"] > 3, null, {timeout: 40000})
    const h = await heard(); console.log("  ", JSON.stringify(h))
    for (const name of ["video-codec", "audio-params", "avsync", "decoder-frame-drop-count"]) if (h[name] == null) throw Error(`mpv doesn't tell the overlay its ${name}`)
    assert.equal(h["video-params"].gamma, "pq"); assert.equal(h["audio-codec-name"], "truehd")
    const film = async (where: string) => {
      let box: number[] = [], green: number[] = []
      for (let n = 0; n < 20; n++) { [box, green] = [await seen(.1, .1), await seen(.6, .6)]; if (Math.min(...box) > 230 && green[1] > 60 && green[1] > green[0] * 1.5 && green[1] > green[2] * 1.5) return console.log("  ", where, "page", box, "film", green); await page.waitForTimeout(500) }
      throw Error(`${where}: the page should be white and the film green, but they are ${box} and ${green}`)
    }
    await film("in the window")
    await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setBounds({x: 30, y: 40, width: 800, height: 600})); await film("after resizing")
    const edge = async (want: boolean) => { let c: number[] = []; for (let n = 0; n < 20; n++) { c = await seen(.6, .03); if (c[1] > 60 === want) return console.log("   edge", c); await page.waitForTimeout(200) } throw Error(`the edge of the window is ${c}, and the film should ${want ? "" : "not "}reach it`) }
    await edge(false); await page.evaluate(() => (window as any).mizlyPlayer.set("zoom", 1.6)); await edge(true); await page.evaluate(() => (window as any).mizlyPlayer.set("zoom", 1)); await edge(false)
    // In a corner, as while browsing: the film is there and nowhere else
    const spot = async (x: number, y: number, want: boolean) => { let c: number[] = []; for (let n = 0; n < 20; n++) { c = await seen(x, y); if (c[1] > 60 === want) return console.log("   corner", x, y, c); await page.waitForTimeout(200) } throw Error(`at ${x}, ${y} there is ${c}, and the film should ${want ? "" : "not "}be there`) }
    await page.evaluate(() => (window as any).mizlyPlayer.corner([.6, .6, .05, .05])); await spot(.4, .5, false); await spot(.77, .77, true); await page.evaluate(() => (window as any).mizlyPlayer.corner(null)); await spot(.4, .5, true)
    await page.evaluate(() => (window as any).mizlyPlayer.set("glimpse", 1)); await page.waitForFunction(() => (window as any).heard.glimpse)
    const look = Buffer.from((await heard()).glimpse, "base64"); console.log("   a look at it", look.length, look[90 * 40 + 20]); assert.equal(look.length, 40 * 180); assert.ok(look[90 * 40 + 20] > 60)
    await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setFullScreen(true)); await film("full screen")
    await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setFullScreen(false))
    await page.evaluate(() => (window as any).mizlyPlayer.set("time", 15)); await page.waitForFunction(() => (window as any).heard["time-pos"] >= 15 && (window as any).events.length === 3)
    await page.evaluate(() => { const p = (window as any).mizlyPlayer; p.set("pause", true); p.load({url: "file:///etc/passwd", start: 0}); p.load({url: location.origin + "/missing", start: 0}) })
    await page.waitForFunction(() => (window as any).events.at(-1) === "failed")
    assert.deepEqual(await page.evaluate(() => (window as any).events), ["loaded", "ready", "ready", "failed"])
    const why = await page.evaluate(() => (window as any).why); console.log("  ", why); assert.match(why, /403/, why + "\n" + readFileSync(LOG, "utf8").split("\n").filter(l => /missing|HTTP|403|Failed/i.test(l)).slice(-12).join("\n")); assert.doesNotMatch(why, /\/\/|127\.0/)
  })
  // Without its Dolby part, this film would be brown. The filter only works on a film smaller than the screen, so it's tried in full screen.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("shows Dolby Vision in its own colors, also with a sharper picture", async () => {
    const green = async (how: string) => {
      let c: number[] = []; const since = Date.now()
      for (let n = 0; n < 80; n++) { c = await seen(.6, .6); if (c[1] > 90 && c[1] > c[0] * 2 && c[1] > c[2] * 2) return console.log("  ", how, c, Date.now() - since, "ms"); await page.waitForTimeout(100) }
      throw Error(`${how}: the film should be green, but it is ${c}`)
    }
    const load = () => page.evaluate(() => { const p = (window as any).mizlyPlayer; p.set("pause", false); p.load({url: location.origin + "/dolby-vision.mkv", start: 0}) })
    const change = (name: string, value: unknown) => page.evaluate(([n, v]) => (window as any).mizlyPlayer.change(n, v), [name, value] as const)
    await load(); await green("as it is")
    await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setFullScreen(true)); await page.evaluate(() => (window as any).mizlyPlayer.stop())
    for (let n = 0; n < 100 && Math.max(...await seen(.6, .6)) > 20; n++) await page.waitForTimeout(100)
    await change("shader", "anime4k_Fast_B"); await load(); await green("sharper")   // within 8 s, from black
    await page.waitForFunction(() => "screen-hz" in (window as any).heard)
    await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setFullScreen(false))
    for (let n = 0; n < 50 && !/Anime4K/.test(readFileSync(LOG, "utf8")); n++) await page.waitForTimeout(100)   // mpv can show the film before it writes this down
    const log = readFileSync(LOG, "utf8"); assert.match(log, /Anime4K/, "the filter isn't there"); assert.doesNotMatch(log, /Failed (creating pass|compiling)|error: /, log.match(/.*(Failed (creating pass|compiling)|error: ).*/)?.[0])
  })
  // Gray with heavy film grain, made by test/grain.py. Without the filter its grain measures 10 or more.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("takes out most of heavy grain when asked", async () => {
    await page.evaluate(() => { const p = (window as any).mizlyPlayer; p.stop(); p.change("shader", "grain") })
    for (let n = 0; n < 100 && Math.max(...await seen(.6, .6)) > 20; n++) await page.waitForTimeout(100)
    const since = Date.now(); let grain = 99
    await page.evaluate(() => { const p = (window as any).mizlyPlayer; p.set("pause", false); p.load({url: location.origin + "/grain.mkv", start: 0}) })
    for (let n = 0; n < 40 && !(grain > .3 && grain < 8); n++) { await page.waitForTimeout(200); grain = await rough(.6, .6) }
    console.log("  ", grain, Date.now() - since, "ms"); assert.ok(grain > .3 && grain < 8, `grain ${grain}, seen ${await seen(.6, .6)}\n` + readFileSync(LOG, "utf8").split("\n").filter(l => /Set property|\]\[[we]\]|VO:|Failed/i.test(l)).slice(-25).map(l => l.slice(0, 170)).join("\n"))
  })
  // The middles of eight color patches, shown by themselves.
  const colors = async () => {
    const {width, height} = await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.getContentBounds()), w = Math.min(width, height * 16 / 9) / width, all: number[][] = []
    for (let n = 0; n < 8; n++) all.push(await seen(.5 + ((126 + n * 147) / 1280 - .5) * w, .5))
    return all
  }
  const patches = async (film: string) => {
    const lit = async (want: boolean) => { for (let n = 0; n < 100; n++) { if (Math.max(...await seen(.445, .5)) > 40 === want) return; await page.waitForTimeout(200) } throw Error(want ? `${film} never showed` : "the film before stays on the screen") }
    const since = Date.now()
    await page.evaluate(() => { document.body.style.display = "none"; const p = (window as any).mizlyPlayer; p.stop(); p.change("shader", "none") }); await lit(false)
    await page.evaluate(film => { const p = (window as any).mizlyPlayer; p.set("pause", false); p.load({url: location.origin + film, start: 0}) }, film); await lit(true)
    console.log("  ", film, "after", Date.now() - since, "ms"); await page.waitForTimeout(1000)
    const all = await colors(), kind = await page.evaluate(() => (window as any).heard["video-params"]); console.log("  ", film, kind.colormatrix, kind.gamma, JSON.stringify(all))
    return {all, kind}
  }
  // A dark face, a red robe and gray, made in HDR by test/colors.py. mpv chooses how bright, so this only checks that the colors stay what they are.
  // Dolby Vision profile 8 is the same film with a Dolby part that asks for the same colors, so it has to look the same.
  let hdr: number[][] = []
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("shows HDR in believable colors on a normal screen", async () => {
    const {all, kind} = await patches("/colors.mkv"), [, face, robe, gray] = hdr = all
    assert.equal(kind.gamma, "pq")
    assert.ok(Math.max(...gray) - Math.min(...gray) <= 4 && gray[0] > 50 && gray[0] < 180, `gray ${gray}`)
    assert.ok(face[0] > face[1] * 1.3 && face[1] > face[2] * 1.2 && robe[0] > robe[1] * 1.8, `face ${face}, robe ${robe}`)
  })
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("shows Dolby Vision profile 8 like the HDR it's made on", async () => {
    const {all, kind} = await patches("/dolby-vision-8.mkv"), off = Math.max(...all.flat().map((v, n) => Math.abs(v - hdr.flat()[n])))
    assert.equal(kind.colormatrix, "dolbyvision"); assert.ok(off <= 8, `up to ${off} different`)
  })
  // Also test/colors.py: teals and greens an ordinary screen can't show keep no red, as in Plex.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("keeps strong teals and greens as strong as Plex does", async () => {
    const {all} = await patches("/teal.mkv"), red = Math.max(...[0, 1, 3, 5, 6, 7].map(n => all[n][0]))
    assert.ok(red <= 2, `up to ${red} red`); assert.ok(Math.max(...all[4]) - Math.min(...all[4]) <= 4, `gray ${all[4]}`)
  })
  // Also test/colors.py: a window in a dark room. The numbers are what mpv's older way of drawing makes of it, which is what Plex showed of such a window in Doctor Strange.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("keeps a window in a dark room as bright as Plex does", async () => {
    const {all} = await patches("/window.mkv"), want = [[47, 59, 67], [60, 90, 103], [92, 139, 159], [131, 160, 169], [157, 181, 191], [172, 198, 206], [189, 205, 212], [200, 211, 215]], off = Math.max(...all.flat().map((v, n) => Math.abs(v - want.flat()[n])))
    console.log("   up to", off, "from Plex"); assert.ok(off <= 12, `up to ${off} different`)
  })
  // test/scenes.py: the same six colors in a dark room, and next to a lamp. mpv's own curve moves them by 99.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("changes HDR colors little from scene to scene", async () => {
    const dark = (await patches("/scenes.mkv")).all.slice(0, 6); await page.evaluate(() => (window as any).mizlyPlayer.set("time", 8)); await page.waitForTimeout(2500)
    const lamp = (await colors()).slice(0, 6), most = Math.max(...dark.slice(0, 5).flat().map((v, n) => Math.abs(v - lamp.flat()[n]))); console.log("   with a lamp", JSON.stringify(lamp), "up to", most, "different")
    assert.ok(most <= 20, `up to ${most} different`)   // the sharp filter for smaller screens makes a strong blue a little brighter in the dark
    assert.ok(dark[0][0] > 130 && dark[0][0] < 160, `a face of 60 nits is ${dark[0]}`)   // as in Plex
  })
  // The numbers are the ones in test/sdr.py: nothing may be done to a plain film's colors.
  if (OWN && !process.env.MIZLY_MPV_MORE!.includes("--vo=x11")) await step("shows a plain SDR film exactly as it is", async () => {
    const {all, kind} = await patches("/sdr.mkv"), want = [[230, 200, 180], [200, 140, 110], [150, 30, 25], [128, 128, 128], [40, 40, 40], [30, 160, 60], [30, 60, 180], [235, 235, 235]], off = Math.max(...all.flat().map((v, n) => Math.abs(v - want.flat()[n])))
    assert.equal(kind.gamma, "bt.1886"); assert.ok(off <= 4, `up to ${off} different`)
  })
  if (OWN) await step("someone's own mpv.conf wins, and a mistake in it stops nothing", async () => {
    const conf = join(data, "mpv.conf"), play = async () => {
      await page.evaluate(() => (window as any).mizlyPlayer.stop()); await page.waitForTimeout(500)   // or the film from before still says where it is
      await page.evaluate(() => { const w = window as any; w.heard = {}; w.mizlyPlayer.set("pause", false); w.mizlyPlayer.load({url: location.origin + "/sdr.mkv", start: 0}) })
      await page.waitForFunction(() => (window as any).heard["time-pos"] > .5); return readFileSync(LOG, "utf8")
    }
    writeFileSync(conf, "nonsense=1\nscale=bilinear\nhwdec=no\nvf=\nidle=no\n")
    const log = await play(), white = (await colors())[7]
    assert.match(log, /'scale' = 'bilinear'/); assert.doesNotMatch(log, /Set property: (hwdec|vf)=/); assert.match(log, /Set property: deinterlace=/); assert.ok(Math.min(...white) > 200, `the film's last patch is ${white}`)
    rmSync(conf); assert.doesNotMatch(await play(), /bilinear/)
    if (process.platform !== "win32") {   // there it opens Notepad
      await app.evaluate(({shell}) => { shell.openPath = async (f: string) => { (globalThis as any).outside.push(f); return "" } })
      await page.evaluate(() => (window as any).mizlyPlayer.conf()); await page.waitForTimeout(300)
      assert.deepEqual(await outside(), [conf]); assert.equal(readFileSync(conf, "utf8"), readFileSync("page/mpv.conf", "utf8"))
    }
  })
  if (OWN) await step("the page hears what this computer is called", async () => assert.equal(await page.evaluate(() => (window as any).mizlyDevice), hostname()))
  if (OWN) await step("mpv takes every setting", async () => {
    await page.evaluate(() => { const p = (window as any).mizlyPlayer; for (const s of p.settings.list) p.change(s.name, s.choices ? s.choices.at(-1)[0] : typeof s.value === "boolean" ? !s.value : typeof s.value === "number" ? s.range[1] : "#102030"); p.change("shader", "none") })
    await page.waitForTimeout(1500); await page.evaluate(() => (window as any).mizlyPlayer.set("night", true)); await page.waitForTimeout(1500)
    assert.match(readFileSync(LOG, "utf8"), /acompressor/); await page.evaluate(() => (window as any).mizlyPlayer.set("night", false))
    await page.evaluate(() => { (window as any).mizlyPlayer.set("sub-delay", .3); (window as any).mizlyPlayer.set("audio-delay", -.05) }); await page.waitForTimeout(500)
    assert.match(readFileSync(LOG, "utf8"), /sub-delay[^\n]*0\.3/); assert.match(readFileSync(LOG, "utf8"), /audio-delay[^\n]*-0\.05/); await page.evaluate(() => { (window as any).mizlyPlayer.set("sub-delay", 0); (window as any).mizlyPlayer.set("audio-delay", 0) })
    const bad = readFileSync(LOG, "utf8").split("\n").filter(l => /acompressor.*(fail|error)|(creat|init|convert).*filter.*fail|property.*(not found|unavailable|error)|parsing option|Invalid value|out of range/i.test(l)); assert.deepEqual(bad, [])
    await page.evaluate(() => { const p = (window as any).mizlyPlayer; for (const s of p.settings.list) p.change(s.name, s.value) })
  })
  // A made-up Discord, at the place where the real one listens
  if (OWN) await step("shows on Discord what's playing", async () => {
    const got: any[] = [], path = pipes()[9], discord = listenTo(s => s.on("data", d => {
      for (let i = 0; i < d.length; i += 8 + d.readUInt32LE(i + 4)) { const o = JSON.parse(d.subarray(i + 8, i + 8 + d.readUInt32LE(i + 4)).toString()); got.push(o); if (o.v) { const hi = Buffer.from('{"evt":"READY"}'), head = Buffer.alloc(8); head.writeUInt32LE(1, 0); head.writeUInt32LE(hi.length, 4); s.write(Buffer.concat([head, hi])) } }
    }))
    await new Promise<void>(ok => discord.listen(path, ok))
    try {
      const say = (o: unknown) => page.evaluate(o => (window as any).mizlyPlayer.discord(o), o), until = async (n: number) => { for (const end = Date.now() + 8000; got.length < n && Date.now() < end;) await new Promise(ok => setTimeout(ok, 50)); assert.equal(got.length, n) }
      await say({id: "not a number", title: "Nothing"}); await say({id: "123456789012345678", title: "Harbor Lights", sub: "2024", start: 1000, end: 9000}); await until(2)
      assert.deepEqual(got[0], {v: 1, client_id: "123456789012345678"}); assert.deepEqual(got[1].args.activity, {type: 3, details: "Harbor Lights", state: "2024", timestamps: {start: 1000, end: 9000}})
      await say(null); await until(3); assert.equal(got[2].args.activity, null)
    } finally { discord.close() }
  })
  // Pretend servers on this computer, which hear a question to everyone too.
  if (OWN) await step("finds servers on the network", async () => {
    const shut = [["who is EmbyServer?", {Address: "http://192.0.2.1:8096", Id: "e", Name: "Jay's server"}], ["who is JellyfinServer?", {Address: "http://192.0.2.2:8096", Id: "j", Name: "Den"}]].map(([ask, says]) => {
      const s = createSocket({type: "udp4", reuseAddr: true}); s.on("message", (d, from) => { if (d.toString() === ask) s.send(JSON.stringify(says), from.port, from.address) }); s.bind(7359); return s
    })
    const plex = createSocket({type: "udp4", reuseAddr: true}); shut.push(plex)
    plex.on("message", (d, from) => { if (d.toString() === PLEX) plex.send("HTTP/1.0 200 OK\r\nContent-Type: plex/media-server\r\nPort: 32411\r\nResource-Identifier: p\r\n\r\n", from.port, from.address) }); plex.bind(32414)
    const silo = createSocket({type: "udp4", reuseAddr: true}); shut.push(silo)
    silo.on("message", (d, from) => { if (from.port === 5353 && d.equals(SILO)) silo.send(Buffer.concat([Buffer.from([0, 0, 132, 0, 0, 0, 0, 1, 0, 0, 0, 0]), d.subarray(12)]), 5353, "224.0.0.251") })
    await new Promise<void>(ok => silo.bind(5353, () => { silo.addMembership("224.0.0.251"); ok() }))
    const got: {type: string, address: string}[] = await page.evaluate(() => (window as any).mizlyPlayer.near()); for (const s of shut) s.close()
    console.log("  ", JSON.stringify(got)); const has = (type: string, address: RegExp) => assert.ok(got.some(g => g.type === type && address.test(g.address)), type)
    has("emby", /192\.0\.2\.1|:8096/); has("jellyfin", /192\.0\.2\.2|:8096/); has("silo", /:8096$/); has("plex", /:32411$/)
  })
  if (OWN) await step("plays from home only if it's the same server", async () => {
    const s = createServer((q, r) => q.url === "/picture?a=1" ? r.writeHead(200, {"Content-Type": "image/jpeg"}).end(`${q.method} ${q.headers["x-emby-token"]} ${q.headers.cookie}`) : r.end(q.url === "/identity" ? `{"MediaContainer":{"machineIdentifier":"abc-1234"}}` : `{"Id":"def-5678","ServerName":"Attic","Other":"viewport"}`)); await new Promise<void>(ok => s.listen(0, "127.0.0.1", ok))
    const where = (type: string, id: string, ...tried: string[]): Promise<string> => page.evaluate(o => (window as any).mizlyPlayer.home(o), {type, id, tried})
    assert.equal(await where("plex", "abc-1234", "http://127.0.0.1:9", at(s) + "/"), at(s)); assert.equal(await where("emby", "def-5678", at(s)), at(s))
    assert.equal(await where("emby", "abc-1234", at(s)), ""); assert.equal(await where("emby", "viewport", at(s)), "", "a word on some page isn't a server"); assert.equal(await where("plex", "abc-1234", at(s).replace("127.0.0.1", "localhost")), "")
    assert.deepEqual(await page.evaluate(a => (window as any).mizlyPlayer.who(a), at(s).slice(7)), {id: "def-5678", name: "Attic"})
    const carry = (o: object) => page.evaluate(async o => { const g = await (window as any).mizlyPlayer.carry(o); return {...g, data: g.data && new TextDecoder().decode(g.data)} }, {tried: [at(s)], method: "GET", path: "/picture?a=1", headers: {"X-Emby-Token": "t", Cookie: "no"}, ...o})
    assert.deepEqual(await carry({id: "def-5678"}), {status: 200, type: "image/jpeg", location: "", range: "", data: "GET t undefined"}); assert.equal((await carry({id: "abc-1234"})).status, 0); s.close()
  })
  await step("Change Mizly", async () => { await page.goto(at(one) + "/"); await press("#servers"); await heading("Where is your Mizly?"); assert.equal(await page.evaluate(() => typeof (window as any).mizlyPlayer), "undefined"); await page.fill("input", at(two)); await press("form button"); await page.waitForURL(at(two) + "/") })
  await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.setBounds({x: 40, y: 50, width: 900, height: 620}))
  await page.waitForTimeout(500); await app.close()
  await step("remembers the address and the window", async () => {
    assert.equal(JSON.parse(readFileSync(join(data, "mizly.json"), "utf8")).server, at(two))
    await start(data); await page.waitForURL(at(two) + "/")
    const {width, height} = await app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().find(w => !w.getParentWindow())!.getNormalBounds())
    assert.ok(Math.abs(width - 900) < 20 && Math.abs(height - 620) < 40, `${width}x${height}`)
  })
  await step("comes back once Mizly does", async () => {
    const port = (two.address() as AddressInfo).port
    two.closeAllConnections(); await new Promise(ok => two.close(ok))
    await page.reload().catch(() => {}); await heading(`Can't reach http://127.0.0.1:${port}`)
    const again = await listen(true, port); await press("#again"); await heading("Hello from Mizly"); again.closeAllConnections(); again.close()
  })
  await app.close()
  writeFileSync(join(data, "mizly.json"), "not json")
  await step("starts with a broken settings file", async () => { await start(data); await heading("Can't reach https://app.mizly.org"); await app.close() })
  // The packed app finds a newer version, checks its fingerprint, installs it and starts it. The newer one here is the same installer under a higher number.
  if (process.env.MIZLY_STORE) await step("leaves updates to the Store", async () => {
    writeFileSync(join(data, "mizly.json"), JSON.stringify({server: at(one)})); await start(data); await page.waitForURL(at(one) + "/")
    assert.equal(await app.evaluate(() => process.windowsStore), true); assert.equal(await page.evaluate(() => (window as any).mizlyPlayer.settings.update), undefined); await app.close()
  })
  else if (PACKED && process.platform === "win32") await step("updates itself", async () => {
    const exe = readFileSync("release/Mizly-win-x64.exe"), plain = readFileSync("release/latest.yml", "utf8").replace(/^version: .*/m, "version: 99.0.0"), key = generateKeyPairSync("rsa", {modulusLength: 4096}); let bad = true, yml = plain, asked = 0
    process.env.MIZLY_UPDATES_KEY = key.publicKey.export({format: "der", type: "spki"}).toString("base64")
    const feed = await new Promise<Server>(ok => { const s = createServer((q, r) => q.url?.startsWith("/latest.yml") ? r.end(yml) : q.url?.startsWith("/Mizly-win-x64.exe") && !q.url.includes("blockmap") ? (asked++, r.end(bad ? Buffer.concat([exe.subarray(0, -1), Buffer.from([1])]) : exe)) : (r.statusCode = 404, r.end())).listen(0, "127.0.0.1", () => ok(s)) })
    const installed = join(process.env.LOCALAPPDATA!, "Programs/mizly-desktop/Mizly.exe"); assert.ok(!existsSync(installed), installed)
    process.env.MIZLY_UPDATES = at(feed); writeFileSync(join(data, "mizly.json"), JSON.stringify({server: at(one)}))
    await start(data); await page.waitForURL(at(one) + "/")
    const state = () => page.evaluate(() => { const w = window as any; if (!w.news) { w.news = w.mizlyPlayer.settings.update; w.mizlyPlayer.on((h: any) => { if (h.name === "update") w.news = h.data }) } return w.news })
    const until = async (want: string) => { let u; for (let n = 0; n < 240; n++) { u = await state(); if (u.state === want) return u; await page.waitForTimeout(250) } throw Error(`wanted ${want}, got ${JSON.stringify(u)}`) }
    const look = () => page.evaluate(() => { const w = window as any; w.news = {state: "asked"}; w.mizlyPlayer.update("look") })
    await until("failed"); assert.equal(asked, 0, "fetched a version that nobody signed"); console.log("   one without a signature isn't even fetched")
    yml = signed(plain, key.privateKey, process.env.MIZLY_UPDATES_KEY); await look()
    console.log("   a damaged file:", JSON.stringify(await until("failed"))); assert.ok(asked)
    bad = false; await look(); console.log("   the right one:", JSON.stringify(await until("ready")))
    delete process.env.MIZLY_UPDATES
    await page.evaluate(() => (window as any).mizlyPlayer.update("install")).catch(() => {})
    for (let n = 0; n < 240 && !existsSync(installed); n++) await new Promise(ok => setTimeout(ok, 500))
    assert.ok(existsSync(installed), "not installed"); feed.closeAllConnections(); feed.close()
  })
} catch (e) {
  if (pictures) await page!.screenshot({path: `${pictures}/${process.platform}-problem.png`}).catch(() => {})
  console.error("::error::" + String(e instanceof Error ? e.stack : e).replaceAll("\n", "%0A").slice(0, 3000), "%0Aat " + page!?.url())
  process.exitCode = 1
} finally { await app!?.close().catch(() => {}); process.exit() }
