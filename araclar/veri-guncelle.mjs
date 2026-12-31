// İstanbul toplu ulaşım verisini resmi ve açık kaynaklardan çekip uygulamanın
// okuduğu assets/veri/*.tsv dosyalarına çevirir. Ek paket gerekmez, Node 18+ yeter.
//
//   node araclar/veri-guncelle.mjs            her şeyi güncelle
//   node araclar/veri-guncelle.mjs --onbellek indirilenleri yeniden kullan
//   node araclar/veri-guncelle.mjs --yolsuz   eksik hat çizgilerini OSRM'den isteme
//   node araclar/veri-guncelle.mjs --yersiz   yer adlarını (ayda bir yeter) yenileme
//
// Kaynaklar:
//   İETT web servisleri (api.ibb.gov.tr/iett)      otobüs, metrobüs: durak, hat, sefer saati
//   Metro İstanbul API (api.ibb.gov.tr)            metro, tramvay, füniküler: sefer saati, ücret
//   tcddtasimacilik.gov.tr                         Marmaray, M11, T6: sefer saatleri (resmi-seferler.mjs)
//   sehirhatlari.istanbul                          vapur: güncel tarife
//   data.ibb.gov.tr GTFS (2024'te bitmiş)          iskeleler, Turyol, Dentur, İDO, minibüs, dolmuş
//   tuhim.ibb.gov.tr                               bütün ücretler, resmî PDF tarifelerden (ucretler.mjs)
//   data.ibb.gov.tr hat çizgileri (2026)           otobüs ve metro hatlarının resmî yolu (resmi-cizgiler.mjs)
//   OpenStreetMap (ODbL)                           raylı sistem ve otobüs hat çizgileri, istasyon girişleri (girisler.mjs)
//   routing.openstreetmap.de (OSRM)                OSM'de çizgisi olmayan otobüs hatları
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { QUERY as ENTRANCES, writeEntrances } from './girisler.mjs'
import { applyOfficial, CHECKED, liveAsk, sampleDays } from './resmi-seferler.mjs'
import { busLines, railLines, trace } from './resmi-cizgiler.mjs'
import { updateFares } from './ucretler.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, '..', 'assets', 'veri')
const CACHE = path.join(HERE, '.onbellek')
const USE_CACHE = process.argv.includes('--onbellek')
const NO_ROADS = process.argv.includes('--yolsuz')
const UA = 'istrota-veri-araci/1.0'
fs.mkdirSync(OUT, { recursive: true })
fs.mkdirSync(CACHE, { recursive: true })

const log = (...a) => console.log(...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------------------------------------------------------------- indirme

async function get(name, url, init = {}, tries = 3) {
  const file = path.join(CACHE, name)
  if (USE_CACHE && fs.existsSync(file)) return fs.readFileSync(file)
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { 'User-Agent': UA, ...init.headers },
        signal: AbortSignal.timeout(120_000)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = Buffer.from(await res.arrayBuffer())
      fs.writeFileSync(file, body)
      return body
    } catch (e) {
      if (i >= tries) throw new Error(`${name}: ${e.message}`)
      await sleep(1500 * i)
    }
  }
}

const soap = (name, service, op, inner) => get(name, `https://api.ibb.gov.tr/iett/${service}`, {
  method: 'POST',
  headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"http://tempuri.org/${op}"` },
  body: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${op} xmlns="http://tempuri.org/">${inner}</${op}></soap:Body></soap:Envelope>`
}).then(b => b.toString('utf8'))

const overpass = (name, query) => get(name, 'https://overpass-api.de/api/interpreter', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'data=' + encodeURIComponent(query)
}).then(b => JSON.parse(b.toString('utf8')).elements)

/** En çok [n] işi aynı anda yürütür. */
async function pool(items, n, work) {
  let next = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; await work(items[i], i) }
  }))
}

// ---------------------------------------------------------------- metin

const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', uuml: 'ü', Uuml: 'Ü', ouml: 'ö', Ouml: 'Ö',
  ccedil: 'ç', Ccedil: 'Ç', acirc: 'â', icirc: 'î', rsquo: '’', lsquo: '‘', ndash: '-', mdash: '-'
}
const unescape = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(\w+);/g, (m, n) => entities[n] ?? m)
const clean = s => unescape(String(s ?? '')).replace(/[\t\r\n\u200b]+/g, ' ').replace(/ +/g, ' ').trim()
const upper = s => s.toLocaleUpperCase('tr-TR')
/** İsim karşılaştırmak için: büyük harf, aksansız, noktalamasız. */
const plain = s => upper(clean(s)).replace(/İ|Î/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G')
  .replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C').replace(/Â/g, 'A').replace(/[^A-Z0-9]+/g, ' ').trim()
/** "KADIKÖY METRO" -> "Kadıköy Metro" */
const title = s => clean(s).toLocaleLowerCase('tr-TR')
  .replace(/(^|[\s\-/.(])(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase('tr-TR'))
const minutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m }

/**
 * Bazı servisler Türkçe harfleri kaybediyor ("Yenisahra", "Ortaçesme"). Doğru yazım, İETT durak
 * adlarındaki yaygın yazımdan bulunur: aynı kelimenin en az 10 kat sık geçen biçimi varsa o kullanılır.
 */
function fixSpelling() {
  const forms = new Map()
  for (const s of stops.values()) if (s.mode === 'otobus' || s.mode === 'metrobus') {
    for (const w of s.name.match(/\p{L}{4,}/gu) ?? []) {
      const key = plain(w)
      if (!forms.has(key)) forms.set(key, new Map())
      forms.get(key).set(w, (forms.get(key).get(w) ?? 0) + 1)
    }
  }
  const fix = text => text.replace(/\p{L}{4,}/gu, w => {
    if (w === 'Yenisahra') return 'Yenişahra' // İETT'de bu adla durak yok
    if (w === upper(w) || /[âîû]/.test(w)) return w // kısaltmalar ve şapkalı harfler doğru
    const list = forms.get(plain(w)); if (!list) return w
    const [best, count] = [...list].sort((a, b) => b[1] - a[1])[0]
    return count >= 10 * (list.get(w) || 0.1) ? best : w
  })
  for (const s of stops.values()) {
    s.toward = fix(s.toward); s.area = fix(s.area)
    if (s.mode !== 'otobus' && s.mode !== 'metrobus' && s.mode !== 'minibus' && s.mode !== 'dolmus') {
      const name = fix(s.name)
      if (name !== s.name) console.log('  Yazım düzeltildi: ' + s.name + ' > ' + name)
      s.name = name
    }
  }
}

// ---------------------------------------------------------------- geometri ([enlem, boylam])

const RAD = Math.PI / 180
function meters(a, b) {
  const x = (b[1] - a[1]) * RAD * Math.cos((a[0] + b[0]) / 2 * RAD)
  const y = (b[0] - a[0]) * RAD
  return Math.hypot(x, y) * 6371000
}
const lengthOf = p => { let d = 0; for (let i = 1; i < p.length; i++) d += meters(p[i - 1], p[i]); return d }

/** Noktanın doğru parçasına izdüşümü: [uzaklık, 0..1 konum, nokta] */
function project(p, a, b) {
  const k = Math.cos(p[0] * RAD)
  const dx = (b[1] - a[1]) * k, dy = b[0] - a[0]
  const l = dx * dx + dy * dy
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / l))
  const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  return [meters(p, q), t, q]
}

/** Douglas-Peucker sadeleştirme, metre toleranslı. */
function simplify(p, tolerance) {
  if (p.length < 3) return p
  const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1
  const stack = [[0, p.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop(); let far = 0, at = -1
    for (let i = a + 1; i < b; i++) { const d = project(p[i], p[a], p[b])[0]; if (d > far) { far = d; at = i } }
    if (far > tolerance) { keep[at] = 1; stack.push([a, at], [at, b]) }
  }
  return p.filter((_, i) => keep[i])
}

/** Google polyline, 5 basamak. Tüm karakterler ASCII, sekme içermez. */
function encode(points) {
  let out = '', la = 0, lo = 0
  const put = v => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5 } out += String.fromCharCode(v + 63) }
  for (const [a, b] of points) { const x = Math.round(a * 1e5), y = Math.round(b * 1e5); put(x - la); put(y - lo); la = x; lo = y }
  return out
}
function decode(text) {
  const out = []; let i = 0, la = 0, lo = 0
  const take = () => { let s = 0, r = 0, b; do { b = text.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5 } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1 }
  while (i < text.length) { la += take(); lo += take(); out.push([la / 1e5, lo / 1e5]) }
  return out
}

/**
 * Durakları çizgiye sırayla oturtur. Hat aynı caddeden iki kez geçse de durak sırası
 * bozulmaz (dinamik programlama). Sonuç: her durağın köşe olduğu sade çizgi ve köşe sıraları.
 */
function snap(line, stops, maxMean = 40, maxOne = 180) {
  if (line.length < 2) return null
  const cum = [0]
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + meters(line[i - 1], line[i]))
  const options = []
  const reach = maxOne / 111000 // enlem derecesi olarak
  for (const s of stops) {
    const all = [], k = Math.cos(s[0] * RAD), wide = reach / k
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i]
      if ((a[0] > s[0] + reach && b[0] > s[0] + reach) || (a[0] < s[0] - reach && b[0] < s[0] - reach) ||
        (a[1] > s[1] + wide && b[1] > s[1] + wide) || (a[1] < s[1] - wide && b[1] < s[1] - wide)) continue
      const [d, t, q] = project(s, a, b)
      if (d <= maxOne) all.push({ d, at: cum[i - 1] + (cum[i] - cum[i - 1]) * t, q, seg: i })
    }
    if (!all.length) return null
    const beside = (c, o) => o && Math.abs(o.seg - c.seg) === 1 ? o.d : Infinity
    options.push(all.filter((c, i) => c.d <= beside(c, all[i - 1]) && c.d <= beside(c, all[i + 1]))
      .sort((a, b) => a.d - b.d).slice(0, 8))
  }
  let cost = options[0].map(c => c.d); const back = [options[0].map(() => -1)]
  for (let i = 1; i < stops.length; i++) {
    const row = [], from = []
    for (const c of options[i]) {
      let best = Infinity, at = -1
      // Yol aynı yerden iki kez geçiyorsa durağı boş yere tur attırmayan geçiş seçilir
      const direct = meters(stops[i - 1], stops[i]) * 3 + 500
      options[i - 1].forEach((p, j) => { const total = cost[j] + Math.max(0, c.at - p.at - direct) * 0.01; if (p.at <= c.at + 1 && total < best) { best = total; at = j } })
      row.push(best + c.d); from.push(at)
    }
    cost = row; back.push(from)
  }
  let j = cost.indexOf(Math.min(...cost))
  if (!Number.isFinite(cost[j])) return null
  const mean = cost[j] / stops.length
  const pick = []
  for (let i = stops.length - 1; i >= 0; i--) { pick[i] = options[i][j]; j = back[i][j] }
  if (mean > maxMean || pick.some(c => c.d > maxOne)) return null
  const points = [pick[0].q], index = [0]
  for (let i = 1; i < pick.length; i++) {
    const part = [pick[i - 1].q]
    for (let k = pick[i - 1].seg; k < pick[i].seg; k++) part.push(line[k])
    part.push(pick[i].q)
    points.push(...simplify(part, 4).slice(1)); index.push(points.length - 1)
  }
  return { points, index, mean }
}

/** OSM ilişkisindeki yolları uç uca ekler. */
function stitch(ways) {
  const parts = []; let line = null
  const near = (a, b) => meters(a, b) < 25
  for (let w = 0; w < ways.length; w++) {
    let g = ways[w]; if (g.length < 2) continue
    if (!line) {
      const next = ways[w + 1]
      if (next?.length && !near(g.at(-1), next[0]) && !near(g.at(-1), next.at(-1)) &&
        (near(g[0], next[0]) || near(g[0], next.at(-1)))) g = [...g].reverse()
      line = [...g]; continue
    }
    const end = line.at(-1)
    if (near(g[0], g.at(-1)) && g.length > 3) { // döner kavşak: girişten çıkışa kadar olan yay
      const closest = p => g.reduce((b, q, i) => meters(p, q) < meters(p, g[b]) ? i : b, 0)
      const next = ways[w + 1]; const a = closest(end)
      const b = next?.length ? [next[0], next.at(-1)].map(closest).sort((x, y) =>
        Math.min(meters(g[x], next[0]), meters(g[x], next.at(-1))) - Math.min(meters(g[y], next[0]), meters(g[y], next.at(-1))))[0] : a
      const ring = g.slice(0, -1)
      for (let i = a % ring.length; ; i = (i + 1) % ring.length) { line.push(ring[i]); if (i === b % ring.length) break }
      continue
    }
    const forward = meters(end, g[0]), reverse = meters(end, g.at(-1))
    if (Math.min(forward, reverse) > 400) { parts.push(line); line = [...g]; continue }
    line.push(...(reverse < forward ? [...g].reverse() : g))
  }
  if (line) parts.push(line)
  return parts
}

/** Sırası karışık yolları en yakın uçlardan zincirler (bazı raylı ilişkiler için). */
function chain(ways) {
  const rest = ways.filter(w => w.length > 1).map(w => [...w]); let line = rest.shift(); if (!line) return []
  while (rest.length) {
    let best = [Infinity]
    rest.forEach((w, i) => [[line.at(-1), w[0], 0], [line.at(-1), w.at(-1), 1], [line[0], w.at(-1), 2], [line[0], w[0], 3]]
      .forEach(([a, b, how]) => { const d = meters(a, b); if (d < best[0]) best = [d, i, how] }))
    const [d, i, how] = best; if (d > 600) break
    const w = rest.splice(i, 1)[0]; if (how === 1 || how === 3) w.reverse()
    line = how < 2 ? [...line, ...w] : [...w, ...line]
  }
  return line
}

// ---------------------------------------------------------------- ortak tablo

const stops = new Map()    // id -> {name, lat, lon, mode, area, toward}
const lines = new Map()    // id -> {mode, name, long, color, operator, tariff, note}
const patterns = []        // {id, line, dir, head, stops[], offsets[], points[], index[]}
const times = []           // [pattern, gün, "L"|"F", metin]
const problems = []
const stationList = []     // Metro İstanbul'un istasyon kayıtları

const DAYS = ['I', 'C', 'P'] // iş günü, cumartesi, pazar

/** Durak başına süre: yolun uzunluğuna orantılı, son durakta [total] dakika. */
function spread(p, total) {
  const cum = [0]
  for (let i = 1; i < p.stops.length; i++) {
    const a = stops.get(p.stops[i - 1]), b = stops.get(p.stops[i])
    const d = p.points ? lengthOf(p.points.slice(p.index[i - 1], p.index[i] + 1)) : meters([a.lat, a.lon], [b.lat, b.lon]) * 1.3
    cum.push(cum[i - 1] + d + 120) // duruş payı
  }
  const all = cum.at(-1) || 1
  p.offsets = cum.map(c => Math.round(c / all * total * 10) / 10)
}
const addTimes = (pattern, day, list) => {
  const sorted = [...new Set(list)].sort((a, b) => a - b)
  if (sorted.length) times.push([pattern, day, 'L', sorted.map((t, i) => i ? t - sorted[i - 1] : t).join(' ')])
}
const addEvery = (pattern, from, to, every, days = DAYS) =>
  days.forEach(day => times.push([pattern, day, 'F', `${minutes(from)} ${minutes(to)} ${every}`]))

// ---------------------------------------------------------------- İETT

const METROBUS = /^34(A|AS|B|BZ|C|G|T|U|Z)?$/

async function iett(osmBus) {
  const [seqXml, hatXml, hatInfo, durakXml] = await Promise.all([
    soap('iett-hatdurak.xml', 'ibb/ibb.asmx', 'DurakDetay_GYY', '<hat_kodu></hat_kodu>'),
    soap('iett-hatservisi.xml', 'ibb/ibb.asmx', 'HatServisi_GYY', '<hat_kodu></hat_kodu>'),
    soap('iett-hat.xml', 'UlasimAnaVeri/HatDurakGuzergah.asmx', 'GetHat_json', '<HatKodu></HatKodu>'),
    soap('iett-durak.xml', 'UlasimAnaVeri/HatDurakGuzergah.asmx', 'GetDurak_json', '<DurakKodu></DurakKodu>')
  ])
  const rows = xml => [...xml.matchAll(/<Table>(.*?)<\/Table>/gs)].map(m =>
    Object.fromEntries([...m[1].matchAll(/<(\w+)>(.*?)<\/\1>/gs)].map(a => [a[1], clean(a[2])])))
  const json = xml => JSON.parse(unescape(xml.match(/>(\[.*\])</s)[1]))
  const toward = new Map(json(durakXml).map(d => [String(d.SDURAKKODU), [clean(d.ILCEADI), title(d.SYON ?? '')]]))
  const tariff = new Map(json(hatInfo).map(h => [h.SHATKODU, clean(h.TARIFE)]))
  const active = new Map(rows(hatXml).filter(h => h.HAT_DURUMU === '1').map(h => [h.HAT_KODU, h]))

  const groups = new Map()
  for (const r of rows(seqXml)) {
    const line = active.get(r.HATKODU); if (!line || /^[TF]2$/.test(r.HATKODU)) continue // T2 ve Tünel (F2) raylı bölümde
    const lat = +r.YKOORDINATI, lon = +r.XKOORDINATI
    if (!(lat > 40.5 && lat < 41.8 && lon > 27.5 && lon < 30.2)) continue
    if (!stops.has(r.DURAKKODU)) {
      const [area, to] = toward.get(r.DURAKKODU) ?? [r.ILCEADI, '']
      stops.set(r.DURAKKODU, { name: title(r.DURAKADI), lat, lon, mode: 'otobus', area, toward: to })
    }
    if (METROBUS.test(r.HATKODU)) stops.get(r.DURAKKODU).mode = 'metrobus'
    const key = r.HATKODU + '|' + r.YON
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push([+r.SIRANO, r.DURAKKODU])
  }

  // Sefer saatleri: hat başına bir istek
  const codes = [...new Set([...groups.keys()].map(k => k.split('|')[0]))]
  const plan = new Map()
  await pool(codes, 6, async code => {
    const safe = code.replace(/[^\w-]/g, c => '_' + c.charCodeAt(0).toString(16))
    try {
      const xml = await soap(`sefer-${safe}.xml`, 'UlasimAnaVeri/PlanlananSeferSaati.asmx', 'GetPlanlananSeferSaati_json', `<HatKodu>${code}</HatKodu>`)
      plan.set(code, json(xml))
    } catch (e) { problems.push(`Sefer saati alınamadı: ${code} (${e.message})`) }
  })

  const byRef = new Map()
  for (const r of osmBus) {
    const ref = clean(r.tags.ref ?? ''); if (!ref) continue
    if (!byRef.has(ref)) byRef.set(ref, [])
    byRef.get(ref).push(r)
  }

  const official = await busLines({ cache: CACHE, agent: UA, offline: USE_CACHE }).catch(e => { problems.push('Resmî otobüs çizgileri alınamadı: ' + e.message); return new Map() })
  const waiting = []
  for (const [key, list] of groups) {
    const [code, dir] = key.split('|'); const info = active.get(code)
    const ids = list.sort((a, b) => a[0] - b[0]).map(x => x[1]).filter((s, i, a) => s !== a[i - 1])
    if (ids.length < 2) continue
    if (!lines.has(code)) lines.set(code, {
      mode: METROBUS.test(code) ? 'metrobus' : 'otobus', name: code, long: title(info.HAT_ADI),
      color: METROBUS.test(code) ? '#C8102E' : '#1769AA', operator: 'İETT', tariff: tariff.get(code) ?? '', note: ''
    })
    const p = { id: key, line: code, dir, head: stops.get(ids.at(-1)).name, stops: ids }
    const at = ids.map(s => { const q = stops.get(s); return [q.lat, q.lon] })
    // Önce İETT'nin kendi çizgisi. Durakları tutmuyorsa (hat o günden sonra değişmiş) OSM'dekine bakılır
    const own = METROBUS.test(code) ? null : official.get(key), named = own && snap(own, at, 30, 130) // metrobüste resmî çizgi kabaca çizilmiş
    let best = null
    if (!named) for (const r of byRef.get(code) ?? []) {
      r.parts ??= stitch(r.members.filter(m => m.type === 'way' && m.geometry && !/platform|stop/.test(m.role ?? ''))
        .map(m => m.geometry.filter(Boolean).map(g => [g.lat, g.lon])))
      for (const part of r.parts) { const s = snap(part, at); if (s && (!best || s.mean < best.mean)) best = s }
    }
    if (best && dizzy(best, at)) best = null
    if (named) Object.assign(p, named, { source: 'ibb' }); else if (best) Object.assign(p, best, { source: 'osm' }); else waiting.push([p, at])
    p.minutes = Math.max(5, (+info.SEFER_SURESI || 60) / 2) // servis gidiş dönüş süresini verir
    patterns.push(p)
    const runs = mainRuns((plan.get(code) ?? []).filter(t => t.SYON === dir), info.HAT_ADI)
    if (runs.some(t => !/_D0$/.test(t.SGUZERAH))) lines.get(code).note = 'yaklasik'
    for (const day of DAYS) addTimes(key, day, runs.filter(t => t.SGUNTIPI === day).map(t => { const m = minutes(t.DT); return m < 180 ? m + 1440 : m })) // 03:00 öncesi bir önceki günün seferi
  }
  log(`İETT: ${codes.length} hat, ${groups.size} güzergâh, OSM çizgisi olmayan ${waiting.length}`)
  await roads(waiting)
  patterns.forEach(p => { if (p.minutes) spread(p, p.minutes) })
}

/**
 * Ana güzergâhın kodu "_D0" ile biter. "_D1495" gibi kodlar aynı hattın başka biçimleridir, durak listeleri yayımlanmaz.
 * Ana güzergâhtan sık çalışan biçim hattın asıl seferi sayılır ve hat "yaklasik" işaretlenir (Timetables.kt ile aynı kural).
 * Garaj hatları (Depar) yolcu seferi değildir.
 */
function mainRuns(runs, name) {
  const count = new Map(); for (const t of runs) count.set(t.SGUZERAH, (count.get(t.SGUZERAH) ?? 0) + 1)
  const main = runs.filter(t => /_D0$/.test(t.SGUZERAH ?? '')).length, depot = /depar/i.test(name)
  return runs.filter(t => /_D0$/.test(t.SGUZERAH ?? '') || !depot && t.SGUZERAH && count.get(t.SGUZERAH) > main)
}

/** OSM'de çizgisi olmayan güzergâhlar için araç rotası. Durak dizisi değişmedikçe yeniden sorulmaz. */
async function roads(waiting) {
  const file = path.join(CACHE, 'yollar.json')
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {}
  let asked = 0, straight = 0
  for (const [p, at] of waiting) {
    const hash = crypto.createHash('md5').update(at.join(';')).digest('hex')
    if (!saved[hash] && !NO_ROADS) {
      const started = Date.now()
      try {
        const url = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/' +
          at.map(q => q[1].toFixed(6) + ',' + q[0].toFixed(6)).join(';') + '?overview=full&geometries=polyline&continue_straight=true'
        const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) })
        const j = await res.json()
        if (j.code === 'Ok') saved[hash] = [j.routes[0].geometry, j.routes[0].legs.map(l => Math.round(l.distance))]
      } catch { /* düz çizgiye düşer, sonraki çalıştırmada yeniden denenir */ }
      if (++asked % 50 === 0) { fs.writeFileSync(file, JSON.stringify(saved)); log(`  yol ${asked}`) }
      await sleep(Math.max(0, 1050 - (Date.now() - started))) // sunucu kuralı: saniyede en çok 1 istek
    }
    const r = saved[hash] && cut(decode(saved[hash][0]), saved[hash][1], at)
    if (r) Object.assign(p, r, { source: 'osrm' }); else { straight++; p.source = 'yok' }
  }
  fs.writeFileSync(file, JSON.stringify(saved))
  log(`Yol hesabı: ${waiting.length} güzergâh, ${asked} yeni istek, ${straight} çizgisiz`)
}

/** İki durak arasını fazla dolanan çizgi: durak yanlış yola oturmuştur. */
const dizzy = (s, at) => at.some((q, i) => {
  if (!i) return false
  const run = lengthOf(s.points.slice(s.index[i - 1], s.index[i] + 1)); return run > 2500 && run > meters(at[i - 1], q) * 5
})

/** OSRM çizgisini duraklardan böler. Aşırı dolanan parça (yanlış yön durağı) düz çizilir. */
function cut(line, legs, at) {
  const total = legs.reduce((a, b) => a + b, 0) || 1
  const cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + meters(line[i - 1], line[i]))
  const scale = cum.at(-1) / total
  const point = d => { let i = cum.findIndex(c => c >= d); if (i < 1) i = i < 0 ? line.length - 1 : 1
    const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [[line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t], i] }
  const points = [point(0)[0]], index = [0]; let d = 0
  legs.forEach((leg, n) => {
    const [a, i] = point(d * scale), [b, j] = point((d + leg) * scale); d += leg
    const direct = meters(at[n], at[n + 1])
    const part = leg > 1200 && leg > direct * 4 ? [at[n], at[n + 1]] : simplify([a, ...line.slice(i, j), b], 4)
    points.push(...part.slice(1)); index.push(points.length - 1)
  })
  return { points, index }
}

// ---------------------------------------------------------------- raylı sistem

// Yalnız İstanbul'da çalışan hatlar. Yapım halindeki ve şehirlerarası hatlar alınmaz.
const RAIL = {
  M1A: 'metro', M1B: 'metro', M2: 'metro', M3: 'metro', M4: 'metro', M5: 'metro', M6: 'metro', M7: 'metro',
  M8: 'metro', M9: 'metro', M11: 'metro', M12: 'metro', T1: 'tramvay', T2: 'tramvay', T3: 'tramvay', T4: 'tramvay',
  T5: 'tramvay', T6: 'tramvay', F1: 'funikuler', F2: 'funikuler', F3: 'funikuler', F4: 'funikuler',
  TF1: 'teleferik', TF2: 'teleferik', B1: 'marmaray', B2: 'marmaray'
}
const SPEED = { metro: 38, tramvay: 19, funikuler: 16, teleferik: 9, marmaray: 43 } // km/sa, duruşlar dahil
const SPEED_OF = { M11: 65, T4: 23, T6: 25 }
// Canlı tarifesi açık olmayan hatlar: ilk, son, dakika aralığı. Uygulamada "yaklaşık" yazılır.
const ESTIMATE = {
  T2: ['07:00', '22:30', 20], F3: ['06:00', '23:59', 8], TF1: ['08:00', '20:00', 10], TF2: ['08:00', '22:00', 8]
}
// Saatleri resmi-seferler.mjs'den gelenler
const OFFICIAL = ['B1', 'B2', 'M11', 'T6', 'F2']

/** Metro İstanbul'un listesine giren ama yukarıda olmayan hat: açılmıştır, OSM çizgisi ve resmî saatiyle eklenir. */
async function newLines() {
  const list = JSON.parse((await get('metro-hat.json', 'https://api.ibb.gov.tr/MetroIstanbul/api/MetroMobile/V2/GetLines')).toString('utf8')).Data ?? []
  for (const l of list) {
    const ref = l.Name.replace(/[^\p{L}\p{N}]/gu, ''), mode = { M: 'metro', T: 'tramvay', F: 'funikuler', TF: 'teleferik' }[/^(M|TF|T|F)\d+[A-Z]?$/.exec(ref)?.[1]]
    if (RAIL[ref] || !mode || l.IsActive === false) continue
    RAIL[ref] = mode; problems.push(`Yeni hat kendiliğinden eklendi, durakları ve saatleri kontrol edilmeli: ${ref} ${l.LongDescription}`)
  }
}

async function rail(osm) {
  await newLines()
  const nodes = new Map(osm.filter(e => e.type === 'node').map(n => [n.id, n]))
  const found = new Map() // hat -> [{names, at, line}]
  for (const r of osm.filter(e => e.type === 'relation' && e.tags.route !== 'ferry')) {
    const ref = clean(r.tags.ref ?? ''); if (!RAIL[ref] || /Ulaşım Park/.test(r.tags.operator ?? '')) continue
    let halts = r.members.filter(m => m.type === 'node' && nodes.get(m.ref)?.tags?.name)
      .map(m => nodes.get(m.ref)).map(n => ({ name: clean(n.tags.name), at: [n.lat, n.lon] }))
      .filter((h, i, a) => h.name !== a[i - 1]?.name)
    const ways = r.members.filter(m => m.type === 'way' && m.geometry && !/platform/.test(m.role ?? ''))
      .map(m => m.geometry.filter(Boolean).map(g => [g.lat, g.lon]))
    // Bazı ilişkilerde uçlar ters sırada: ad "A: X → Y" biçimindeyse X başta olmalı
    const first = plain(r.tags.name.split(/[:]/).at(-1).split(/→/)[0])
    if (halts.length === 2 && /→/.test(r.tags.name) && plain(halts[0].name) !== first && plain(halts[1].name) === first) halts.reverse()
    if (halts.length < 2) continue
    if (halts.length > 2 && ref !== 'T3') { // T3 ring; diğerlerinde sıra çizgiden gelir
      const line = chain(ways), cum = [0]
      for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + meters(line[i - 1], line[i]))
      for (const h of halts) { let best = Infinity
        for (let i = 1; i < line.length; i++) { const [d, k] = project(h.at, line[i - 1], line[i]); if (d < best) { best = d; h.pos = cum[i - 1] + (cum[i] - cum[i - 1]) * k } } }
      const wanted = halts.map(h => plain(h.name)).includes(first) ? first : plain(halts[0].name)
      halts = [...halts].sort((a, b) => a.pos - b.pos)
      if (halts.findIndex(h => plain(h.name) === wanted) > halts.length / 2) halts.reverse()
    }
    if (!found.has(ref)) found.set(ref, [])
    found.get(ref).push({ halts, parts: [...stitch(ways), chain(ways)] })
  }
  // M7 OSM'de iki parça: Yıldız-Mecidiyeköy ve Mecidiyeköy-Mahmutbey
  const m7 = found.get('M7') ?? [], joined = []
  for (const a of m7) for (const b of m7)
    if (a !== b && a.halts.at(-1).name === b.halts[0].name && a.halts[0].name !== b.halts.at(-1).name)
      joined.push({ halts: [...a.halts, ...b.halts.slice(1)], pieces: [a, b] })
  if (joined.length) found.set('M7', joined)

  const metro = 'https://api.ibb.gov.tr/MetroIstanbul/api/MetroMobile/V2/'
  const api = async (name, p, init) => JSON.parse((await get(name, metro + p, init)).toString('utf8')).Data ?? []
  const official = new Map((await api('metro-hat.json', 'GetLines')).map(l => [clean(l.Name).replace(/\s/g, ''), l]))
  const stations = await api('metro-istasyon.json', 'GetStations')
  stationList.push(...stations)

  for (const ref of Object.keys(RAIL)) {
    const mode = RAIL[ref], info = official.get(ref), routes = found.get(ref)
    if (!routes) { problems.push(`OSM'de bulunamadı: ${ref}`); continue }
    const c = info?.Color
    const osmColor = osm.find(e => e.type === 'relation' && e.tags.ref === ref && e.tags.colour)?.tags.colour
    const color = c ? '#' + [c.Color_R, c.Color_G, c.Color_B].map(v => (+v).toString(16).padStart(2, '0')).join('') : osmColor ?? '#64748B'
    const line = 'r' + ref // İETT'de de M5, M7, T3 kodlu otobüsler var
    const names = { B1: 'Marmaray', B2: 'Halkalı - Bahçeşehir Banliyö', F2: 'Tünel', T2: 'Taksim - Tünel Nostaljik Tramvay', M11: 'Gayrettepe - Halkalı Metro Hattı', F3: 'Seyrantepe - Vadistanbul Füniküler', T6: 'Sirkeci - Kazlıçeşme Raylı Sistem' }
    lines.set(line, {
      mode, name: ref === 'B1' ? 'Marmaray' : ref, long: names[ref] ?? clean(info?.LongDescription ?? ref), color: color.toUpperCase(),
      operator: info ? 'Metro İstanbul' : /^(B|M11|T6)/.test(ref) ? 'TCDD Taşımacılık' : /^(F2|T2)$/.test(ref) ? 'İETT' : 'Diğer',
      tariff: '', note: info ? '' : 'yaklasik'
    })
    const directions = info ? await api(`metro-yon-${ref}.json`, `GetDirectionById/${info.Id}`) : []
    const seen = new Set(), own = stations.filter(s => s.LineId === info?.Id)
    // Uzun güzergâhlar önce: kısa seferler (Ataköy-Pendik, Seyrantepe) ek güzergâh olur
    routes.sort((a, b) => b.halts.length - a.halts.length)
    for (const route of routes) {
      const both = route.halts.length === 2 && routes.length === 1 // teleferik: tek ilişki, iki yön
      for (const reverse of both ? [false, true] : [false]) {
        let halts = reverse ? [...route.halts].reverse() : route.halts
        let shape = route.pieces ? joinShapes(route.pieces.map(q => bestSnap(q.parts, q.halts))) : bestSnap(route.parts, halts, reverse)
        if (!shape) for (const other of routes) { // durak sırası bozuk ilişki: karşı yönün tersi
          const back = [...other.halts].reverse(); if (other === route || (shape = bestSnap(route.parts, back))) { if (shape) halts = back; if (shape) break }
        }
        if (shape && own.length) ({ halts, shape } = addMissing(halts, shape, own))
        const key = halts.map(h => plain(h.name)).join('>'); if (seen.has(key)) continue; seen.add(key)
        const ids = halts.map(h => {
          const id = `${line}-${plain(h.name).replace(/ /g, '_')}`
          if (!stops.has(id)) stops.set(id, { name: h.name === 'Kadıköy - İDO- Metro' ? 'Kadıköy İDO' : h.name, lat: h.at[0], lon: h.at[1], mode, area: '', toward: '' })
          return id
        })
        const dir = [...seen].length % 2 ? 'G' : 'D'
        const p = { id: `${line}|${dir}${seen.size > 2 ? seen.size : ''}`, line, dir, head: stops.get(ids.at(-1)).name, stops: ids, source: 'osm' }
        if (shape) Object.assign(p, shape); else problems.push(`Raylı çizgi oturmadı: ${p.id} ${key.slice(0, 60)}`)
        patterns.push(p)
        const km = p.points ? lengthOf(p.points) / 1000 : 5
        spread(p, Math.max(2, km / (SPEED_OF[ref] ?? SPEED[mode]) * 60))
        if (!OFFICIAL.includes(ref)) await railTimes(p, ref, halts, directions, own, api, info)
      }
    }
  }
  // Aynı durakların iki yönünden biri belirgin uzunsa çizgi yanlış dolanmıştır: kısanın tersini kullan
  const railOnes = patterns.filter(p => lines.get(p.line)?.operator !== undefined && /^r[A-Z]/.test(p.line) && p.points)
  for (const a of railOnes) for (const b of railOnes) {
    if (a.line !== b.line || a.stops.join() !== [...b.stops].reverse().join() || lengthOf(a.points) < lengthOf(b.points) * 1.08) continue
    const n = b.points.length - 1
    Object.assign(a, { points: [...b.points].reverse(), index: b.index.map(i => n - i).reverse() }); spread(a, b.offsets.at(-1))
  }
  await asBuilt(railOnes)
  await applyOfficial({ patterns, times, lines }, liveAsk(), id => stops.get(id).name, log)
  log(`Raylı: ${[...lines.values()].filter(l => Object.values(RAIL).includes(l.mode)).length} hat`)
}

/** OSM'deki tünel çizgisi resmî çizgiden 60 m'den fazla ayrılan hatlarda resmî çizgi kullanılır. */
async function asBuilt(list) {
  let real; try { real = await railLines({ cache: CACHE, agent: UA, offline: USE_CACHE }) } catch (e) { problems.push('Resmî raylı çizgiler alınamadı: ' + e.message); return }
  for (const [ref, parts] of real) {
    const own = list.filter(p => p.line === 'r' + ref), fixed = []
    const near = q => { let d = Infinity; for (const l of parts) for (let i = 1; i < l.length; i++) if (Math.abs(l[i][0] - q[0]) < 0.02) d = Math.min(d, project(q, l[i - 1], l[i])[0]); return d }
    const off = p => { let d = 0; for (let i = 1; i < p.points.length; i++) { const a = p.points[i - 1], b = p.points[i], n = Math.ceil(meters(a, b) / 100)
      for (let k = 0; k < n; k++) d = Math.max(d, near([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n])) } return d }
    const gap = Math.max(0, ...own.map(off)); if (gap < 60 || gap > 1000) continue
    for (const p of own) {
      const halts = p.stops.map(id => [stops.get(id).lat, stops.get(id).lon]), path = trace(parts, halts), s = path && snap(path, halts, 60, 160)
      if (s && lengthOf(s.points) < lengthOf(p.points) * 1.2 + 200) fixed.push([p, s])
    }
    const left = own.filter(p => !fixed.some(x => x[0] === p) && off(p) >= 60)
    if (left.length) problems.push(`Resmî çizgi oturmadı: ${left.map(p => p.id).join(', ')} (${Math.round(gap)} m fark)`)
    if (!fixed.length) continue
    // OSM'de yeri kayık istasyon, resmî çizginin üstüne taşınır
    for (const [p, s] of fixed) p.stops.forEach((id, i) => { const q = stops.get(id), at = s.points[s.index[i]]
      if (meters([q.lat, q.lon], at) > 40) { log(`  ${q.name}: ${Math.round(meters([q.lat, q.lon], at))} m taşındı`); q.lat = at[0]; q.lon = at[1] } })
    for (const [p, s] of fixed) { const total = p.offsets.at(-1); Object.assign(p, { points: s.points, index: s.index, source: 'ibb' }); spread(p, total) }
    log(`  ${ref}: resmî çizgi kullanıldı (en çok ${Math.round(gap)} m fark vardı)`)
  }
}

function bestSnap(parts, halts, reverse) {
  let best = null
  const all = [...parts, parts.flat()]
  // Ring (T3): hat çizginin ortasından başlayıp başa dönebilir, çizgi iki tur açılır
  if (meters(halts[0].at, halts.at(-1).at) < 400) for (const p of [...all]) if (p.length > 10 && meters(p[0], p.at(-1)) < 60) all.push([...p, ...p.slice(1)])
  // Kısa çizgi iyidir ama istasyona varmadan bitiyorsa değildir (Tünel, Beyoğlu'na 200 m kala kesiliyordu)
  const offCourse = s => lengthOf(s.points) + 3 * s.mean * halts.length
  for (const part of all) for (const line of reverse || halts.length === 2 ? [part, [...part].reverse()] : [part, [...part].reverse()]) {
    const s = snap(line, halts.map(h => h.at), 120, 450)
    if (s && (!best || offCourse(s) < offCourse(best) * 0.98)) best = s
  }
  return best
}
/** Resmi istasyon listesinde olup OSM ilişkisinde unutulmuş istasyonları araya ekler. */
function addMissing(halts, shape, own) {
  const list = halts.map((h, i) => ({ ...h, i: shape.index[i] }))
  for (const s of own) {
    const at = [+s.DetailInfo?.Latitude, +s.DetailInfo?.Longitude]
    if (!at[0] || halts.some(h => meters(h.at, at) < 280 || plain(h.name) === plain(s.Description))) continue
    let best = [Infinity]
    for (let i = 1; i < shape.points.length; i++) { const d = project(at, shape.points[i - 1], shape.points[i])[0]; if (d < best[0]) best = [d, i] }
    if (best[0] > 120) continue
    const q = project(at, shape.points[best[1] - 1], shape.points[best[1]])[2]
    shape.points.splice(best[1], 0, q); list.forEach(h => { if (h.i >= best[1]) h.i++ })
    list.push({ name: clean(s.Description), at, i: best[1] }); log(`  OSM'de eksik istasyon eklendi: ${s.LineName} ${clean(s.Description)}`)
  }
  list.sort((a, b) => a.i - b.i)
  return { halts: list, shape: { ...shape, index: list.map(h => h.i) } }
}
function joinShapes(list) {
  if (list.some(s => !s)) return null
  const [a, b] = list
  return { points: [...a.points, ...b.points], index: [...a.index, ...b.index.slice(1).map(i => i + a.points.length)] }
}

const words = s => new Set(plain(s).split(' ').filter(w => w.length > 2))
const similar = (a, b) => { const x = words(a), y = words(b); return [...x].filter(w => y.has(w)).length / Math.max(1, Math.min(x.size, y.size)) }

async function railTimes(p, ref, halts, directions, stations, api, info) {
  const estimate = ESTIMATE[ref]
  const useEstimate = () => {
    if (estimate) return addEvery(p.id, ...estimate)
    const last = info?.LastTime ?? '23:59'
    addEvery(p.id, info?.FirstTime ?? '06:00', minutes(last) < 300 ? '23:59' : last, ref === 'T3' ? 20 : 8)
    lines.get(p.line).note = 'yaklasik'; problems.push(`Tarife boş geldi, yaklaşık aralık yazıldı: ${p.id}`)
  }
  if (!directions.length) return useEstimate()
  // "Yenikapı->Hacıosman" yön adını ilk ve son istasyonla eşle
  const score = d => { const [a, b] = d.DirectionName.split('->'); return similar(a, halts[0].name) + similar(b ?? '', halts.at(-1).name) }
  const direction = [...directions].sort((a, b) => score(b) - score(a))[0]
  const start = [...stations].sort((a, b) => similar(b.Description, halts[0].name) - similar(a.Description, halts[0].name) ||
    meters([+a.DetailInfo.Latitude, +a.DetailInfo.Longitude], halts[0].at) - meters([+b.DetailInfo.Latitude, +b.DetailInfo.Longitude], halts[0].at))[0]
  if (!start || score(direction) < 1) { problems.push(`Metro yönü eşleşmedi: ${p.id} ${halts[0].name} > ${halts.at(-1).name}`); return useEstimate() }
  let any = false
  for (const [day, date] of Object.entries(sampleDays())) {
    const list = []
    await pool([...Array(24).keys()], 4, async h => {
      try {
        const r = await api(`metro-${start.Id}-${direction.DirectionId}-${day}-${h}.json`, 'GetTimeTable', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ BoardingStationId: start.Id, DirectionId: direction.DirectionId, DateTime: `${date}T${String(h).padStart(2, '0')}:00:00` })
        })
        for (const t of r[0]?.TimeInfos?.Times ?? []) { const m = minutes(t); if (Math.floor(m / 60) === h) list.push(m) }
      } catch { /* o saatte sefer yok */ }
    })
    // Saatler takvim gününe yazılıdır: cumartesi listesindeki 00.30 cumayı cumartesiye bağlayan gecedir, cumartesinin sonu değil
    if (list.length) { any = true; addTimes(p.id, day, list) }
  }
  if (!any) useEstimate()
}

// ---------------------------------------------------------------- GTFS (minibüs, dolmuş, özel vapurlar)

function csv(buffer) {
  let text = new TextDecoder('utf-8').decode(buffer)
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1254').decode(buffer)
  const split = l => { const o = []; let c = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c); c = '' } else c += ch } o.push(c); return o }
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean); const head = split(rows[0])
  return rows.slice(1).map(l => { const v = split(l); return Object.fromEntries(head.map((k, i) => [k, v[i]])) })
}

const seaParts = new Map() // "KADIKOY>EMINONU" -> çizgi
const loose = []           // çizgisi yayımlanmamış minibüs ve dolmuşlar, sonda yola oturtulur

async function gtfs() {
  const base = 'https://data.ibb.gov.tr/dataset/121a9892-7945-419a-9b89-49f6083926df/resource/'
  const f = (n, id) => get(`gtfs-${n}.csv`, `${base}${id}/download/${n}.csv`).then(csv)
  const [routes, trips, gstops, stimes, freq, cal, shapes] = await Promise.all([
    f('routes', '36b554c7-cae0-4b7e-978f-fc6a43664e88'), f('trips', 'dcee1700-e59f-4a5f-8009-f602045a4507'),
    f('stops', 'd1f7c258-bbc1-406f-9ab2-7a7c1797c673'), f('stop_times', 'ac646b83-3b6f-4ca2-afb4-9071ab44d9af'),
    f('frequencies', 'a4c86ce6-64da-41e2-9584-5d83b5fb895c'), f('calendar', 'c84ca913-29ac-4f15-87cd-076aef3dccd6'),
    f('shapes', '83317085-aa56-41b0-9447-ea579567f2cb')
  ])
  const group = (list, k) => { const m = new Map(); for (const x of list) { if (!m.has(x[k])) m.set(x[k], []); m.get(x[k]).push(x) } return m }
  const stopOf = new Map(gstops.map(s => [s.stop_id, s])), timesOf = group(stimes, 'trip_id'), freqOf = group(freq, 'trip_id'), shapeOf = group(shapes, 'shape_id')
  const calOf = new Map(cal.map(c => [c.service_id, c])), routeOf = new Map(routes.map(r => [r.route_id, r]))
  const KIND = { 37: ['minibus', '#0F766E', 'Minibüs', 'm'], 19: ['dolmus', '#B45309', 'Taksi dolmuş', 'd'], 48: ['vapur', '#0369A1', 'Turyol', 'v'], 33: ['vapur', '#0E7490', 'Dentur Avrasya', 'v'], 20: ['vapur', '#155E75', 'İDO', 'v'] }
  const found = new Map()
  for (const t of trips) {
    const r = routeOf.get(t.route_id); if (!r) continue
    const seq = (timesOf.get(t.trip_id) ?? []).sort((a, b) => a.stop_sequence - b.stop_sequence).filter(s => stopOf.has(s.stop_id))
    if (seq.length < 2) continue
    const at = seq.map(s => { const q = stopOf.get(s.stop_id); return [+q.stop_lat, +q.stop_lon] })
    const line = (shapeOf.get(t.shape_id) ?? []).sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence).map(q => [+q.shape_pt_lat, +q.shape_pt_lon])
    const sea = ['6', '48', '33', '20'].includes(r.agency_id)
    if (sea && line.length > 1) {
      const names = seq.map(s => pier(stopOf.get(s.stop_id).stop_name))
      if (names.some((n, i) => i && !seaParts.has(names[i - 1] + '>' + n))) {
        const s = snap(line, at, 200, 600)
        if (s) names.forEach((n, i) => { if (i) { const part = s.points.slice(s.index[i - 1], s.index[i] + 1), k = names[i - 1] + '>' + n; if (!seaParts.has(k) || lengthOf(part) < lengthOf(seaParts.get(k))) seaParts.set(k, part) } })
      }
    }
    if (r.agency_id === '6') { seq.forEach((s, i) => { const n = pier(stopOf.get(s.stop_id).stop_name); if (!piers.has(n)) piers.set(n, { name: title(stopOf.get(s.stop_id).stop_name.replace(/\s*ŞH\.?.*$/, '')), at: at[i] }) }); continue }
    const kind = KIND[r.agency_id], c = calOf.get(t.service_id)
    if (!kind || !c || c.end_date < '20240101') continue
    const key = `${r.route_id}|${seq.map(s => s.stop_id).join(',')}`
    if (!found.has(key)) found.set(key, { r, kind, seq, at, line, trips: [] })
    found.get(key).trips.push({ t, c, start: minutes(seq[0].departure_time), length: minutes(seq.at(-1).arrival_time) - minutes(seq[0].departure_time) })
  }
  const count = new Map()
  for (const g of [...found.values()].sort((a, b) => b.seq.length - a.seq.length)) {
    const [mode, color, operator, prefix] = g.kind, id = `${prefix}${g.r.route_id}`
    const n = (count.get(id) ?? 0) + 1; if (n > 6) continue
    if (!lines.has(id)) lines.set(id, {
      mode, name: mode === 'vapur' ? operator.split(' ')[0] : operator === 'Minibüs' ? clean(g.r.route_short_name) || 'Minibüs' : 'Dolmuş',
      long: title(g.r.route_long_name || g.r.route_short_name), color, operator, tariff: '', note: 'eski'
    })
    const ids = g.seq.map(s => { const q = stopOf.get(s.stop_id), sid = 'g' + s.stop_id
      if (!stops.has(sid)) stops.set(sid, { name: clean(q.stop_name), lat: +q.stop_lat, lon: +q.stop_lon, mode, area: '', toward: '' }); return sid })
    const p = { id: `${id}|${n}`, line: id, dir: g.trips[0].t.direction_id === '1' ? 'D' : 'G', head: stops.get(ids.at(-1)).name, stops: ids, source: 'gtfs' }
    const s = g.line.length > 1 && snap(g.line, g.at, 200, 600); if (s) Object.assign(p, s)
    const rough = !s && mode !== 'vapur' && [p, g.at]
    const entry = {}; let has = false
    for (const { t, c, start } of g.trips) for (const [day, on] of [['I', c.wednesday], ['C', c.saturday], ['P', c.sunday]]) {
      if (on !== '1') continue
      const fr = freqOf.get(t.trip_id)
      if (fr) for (const q of fr) { times.push([p.id, day, 'F', `${minutes(q.start_time)} ${minutes(q.end_time)} ${Math.max(1, Math.round(q.headway_secs / 60))}`]); has = true }
      else { (entry[day] ??= []).push(start); has = true }
    }
    if (!has) continue
    count.set(id, n); patterns.push(p); if (rough) loose.push(rough)
    Object.entries(entry).forEach(([day, list]) => addTimes(p.id, day, list))
    const typical = g.trips.map(x => x.length).sort((a, b) => a - b)[g.trips.length >> 1]
    const km = lengthOf(p.points ?? g.at) / 1000
    spread(p, typical > 1 && typical < 240 ? typical : km / (mode === 'vapur' ? 20 : 17) * 60 + 1)
  }
  log(`GTFS: ${[...count.keys()].length} hat (minibüs, dolmuş, özel vapur)`)
}

// ---------------------------------------------------------------- Şehir Hatları

const piers = new Map()
/** İskele adını sadeleştirir: "Kadıköy-Beşiktaş ŞH." ve "KADIKÖY" aynı yer. */
function pier(name) {
  let n = plain(name.replace(/ŞH\.?/g, '').replace(/\(.*?\)/g, '').replace(/^Yeni /i, '').replace(/Turyol|Dentur|İDO/gi, ''))
  for (const k of ['KADIKOY', 'EMINONU', 'BESIKTAS', 'KABATAS', 'KARAKOY', 'USKUDAR']) if (n.startsWith(k)) return k
  if (/ANADOLU KAVAGI/.test(n)) return 'ANADOLU KAVAGI'
  if (/RUMELI ?KAVAGI/.test(n)) return 'RUMELI KAVAGI'
  if (/^A ?KAVAGI/.test(n)) return 'ANADOLU KAVAGI'
  if (/^R ?KAVAGI/.test(n)) return 'RUMELI KAVAGI'
  if (/ANADOLUKAVAGI/.test(n)) return 'ANADOLU KAVAGI'
  if (/HISARI/.test(n)) return 'ANADOLU HISARI'
  if (/^EYUP/.test(n)) return 'EYUP'
  if (/^B ?ADA$/.test(n)) return 'BUYUKADA'
  return n
}
// GTFS'te olmayan yeni iskeleler (OSM)
const EXTRA_PIERS = { MODA: [40.9793, 29.0254], MALTEPE: [40.9222, 29.1305], 'SEDEF ADASI': [40.8527, 29.1437], PENDIK: [40.8737, 29.2316], TUZLA: [40.8142, 29.3006] }

/** Bilinen vapur çizgilerinden deniz ağı: karayı kesmeden iki iskele arası yol. */
let seaGraph
function seaRoute(from, to) {
  if (!seaGraph) {
    const at = [], next = [], cell = new Map(), key = q => Math.round(q[0] / 0.002) + ',' + Math.round(q[1] / 0.0027)
    for (const part of seaParts.values()) {
      let last = -1
      for (let i = 0; i < part.length; i++) {
        const steps = i ? Math.max(1, Math.ceil(meters(part[i - 1], part[i]) / 200)) : 1
        for (let s = 1; s <= steps; s++) {
          const q = i ? [part[i - 1][0] + (part[i][0] - part[i - 1][0]) * s / steps, part[i - 1][1] + (part[i][1] - part[i - 1][1]) * s / steps] : part[0]
          const n = at.push(q) - 1; next.push([])
          if (last >= 0) { const d = meters(at[last], q); next[last].push([n, d]); next[n].push([last, d]) }
          last = n; const k = key(q); if (!cell.has(k)) cell.set(k, []); cell.get(k).push(n)
        }
      }
    }
    at.forEach((q, n) => { const [a, b] = key(q).split(',').map(Number)
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const m of cell.get((a + x) + ',' + (b + y)) ?? [])
        if (m > n) { const d = meters(q, at[m]); if (d < 260) { next[n].push([m, d * 1.4]); next[m].push([n, d * 1.4]) } } })
    seaGraph = { at, next }
  }
  const { at, next } = seaGraph
  const close = p => at.reduce((b, q, i) => { const d = meters(p, q); return d < b[1] ? [i, d] : b }, [-1, Infinity])
  const [a, da] = close(from), [b, db] = close(to); if (da > 2500 || db > 2500) return null
  const dist = new Float64Array(at.length).fill(Infinity), back = new Int32Array(at.length).fill(-1); dist[a] = 0
  const buckets = [[a]]
  for (let k = 0; k < buckets.length; k++) for (const n of buckets[k] ?? []) {
    if (Math.floor(dist[n] / 50) !== k) continue
    for (const [m, d] of next[n]) if (dist[n] + d < dist[m]) { dist[m] = dist[n] + d; back[m] = n; (buckets[Math.floor(dist[m] / 50)] ??= []).push(m) }
  }
  if (!Number.isFinite(dist[b])) return null
  const path = [to]; for (let n = b; n >= 0; n = back[n]) path.push(at[n]); path.push(from)
  return simplify(path.reverse(), 40)
}

async function ferries() {
  const root = 'https://sehirhatlari.istanbul'
  const index = (await get('sh-liste.html', root + '/tr/seferler')).toString('utf8')
  const links = [...new Set([...index.matchAll(/href="(\/tr\/seferler\/ic-hatlar\/[^"/]+\/[^"/]+)"/g)].map(m => m[1]))]
  // Yeni hatların (Pendik, Tuzla, Sedef, Maltepe) denizdeki yolu GTFS'te yok, OSM'deki feribot çizgilerinden gelir
  try {
    for (const w of await overpass('osm-vapur.json', '[out:json][timeout:60];way["route"="ferry"](40.75,28.5,41.25,29.45);out geom;'))
      if (w.geometry?.length > 1) seaParts.set('osm' + w.id, w.geometry.map(g => [g.lat, g.lon]))
  } catch (e) { problems.push('OSM feribot çizgileri alınamadı: ' + e.message) }
  for (const [n, at] of Object.entries(EXTRA_PIERS)) if (!piers.has(n)) piers.set(n, { name: title(n), at })
  const pages = new Map()
  await pool(links, 3, async l => pages.set(l, (await get(`sh-${l.split('/').at(-1)}.html`, root + l)).toString('utf8')))
  let made = 0
  for (const link of links) {
    const html = pages.get(link).replace(/<!--.*?-->/gs, ''), id = 'sh' + link.match(/(\d+)$/)[1]
    const name = clean((html.match(/<h1[^>]*>(.*?)<\/h1>/s)?.[1] ?? link).replace(/<[^>]+>/g, ''))
    const groups = new Map(), ends = name.split(/\s*[-–]\s*/).map(pier).filter(k => piers.has(k))
    for (const table of html.match(/<table.*?<\/table>/gs) ?? []) {
      const rows = [...table.matchAll(/<tr.*?<\/tr>/gs)].map(r => [...r[0].matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(c => clean(c[1].replace(/<[^>]+>/g, ' '))))
      const firstTime = rows.findIndex(r => r.some(c => /^\d{1,2}[:.]\d{2}/.test(c)))
      const heading = upper(rows.slice(0, firstTime < 0 ? undefined : firstTime).filter(r => r.length === 1).map(r => r[0]).join(' '))
      const base = daysIn(heading.replace(/\*+[^*]*/g, ' ').replace(/(C\.? ?TESİ|CUMARTESİ|PAZAR)[^.]*YAPILMAZ/, ' '))
      const marks = noteRules(heading)
      let columns = null, single = null
      for (const row of rows) {
        const known = row.map(c => piers.has(pier(c)) ? pier(c) : null)
        if (known.filter(Boolean).length >= 2) { columns = known; continue }
        if (row.length > 1 && !row.some(c => /\d{1,2}[:.]\d{2}/.test(c)) && row.some(c => c.length > 3) && !columns) {
          const missing = row.filter(c => c.length > 3 && !/kalk|var/i.test(c) && !piers.has(pier(c)))
          if (missing.length) problems.push(`İskele konumu yok: ${missing.join(', ')} (${name})`)
        }
        if (row.length === 1 && ends.length === 2) { // iki iskeleli hat, yalnız kalkışlar
          const at = pier(row[0]); if (ends.includes(at)) { single = at; continue }
          const m = single && row[0].match(/^(\d{1,2})[:.](\d{2})\s*(\*+)?/); if (!m) continue
          const other = ends.find(e => e !== single), t = +m[1] * 60 + +m[2], key = single + '>' + other
          const km = lengthOf(seaParts.get(key) ?? seaParts.get(other + '>' + single) ?? seaRoute(piers.get(single).at, piers.get(other).at) ?? [piers.get(single).at, piers.get(other).at]) / 1000
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push({ calls: [[single, t], [other, t + Math.round(km / 20 * 60 + 5)]], days: m[3] && marks.has(m[3]) ? base.filter(d => !marks.get(m[3]).includes(d)) : base })
          continue
        }
        if (!columns || row.length < 2) continue
        const calls = []; let last = -1, days = [...base]
        row.forEach((cell, i) => {
          const m = cell.match(/(\d{1,2})[:.](\d{2})\s*(\*+)?/); if (!m || !columns[i]) return
          let t = +m[1] * 60 + +m[2]; if (t < last) { if (last - t < 600) return; t += 1440 }
          last = t; if (columns[i] !== calls.at(-1)?.[0]) calls.push([columns[i], t])
          if (m[3] && marks.has(m[3])) days = days.filter(d => !marks.get(m[3]).includes(d))
        })
        if (calls.length < 2) continue
        const key = calls.map(c => c[0]).join('>')
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push({ calls, days })
      }
    }
    if (!groups.size) { problems.push(`Vapur tablosu okunamadı: ${name}`); continue }
    lines.set(id, { mode: 'vapur', name: 'Vapur', long: title(name), color: '#0B7FAB', operator: 'Şehir Hatları', tariff: '', note: '' })
    let n = 0
    for (const [key, runs] of groups) {
      const names = key.split('>'), ids = names.map(k => { const s = 'v-' + k.replace(/ /g, '_'), q = piers.get(k)
        if (!stops.has(s)) stops.set(s, { name: PIER_NAMES[k] ?? q.name, lat: q.at[0], lon: q.at[1], mode: 'vapur', area: '', toward: '' }); return s })
      const p = { id: `${id}|${++n}`, line: id, dir: n % 2 ? 'G' : 'D', head: stops.get(ids.at(-1)).name, stops: ids, source: 'gtfs', points: [], index: [0] }
      names.forEach((k, i) => {
        if (!i) return
        const a = names[i - 1], known = seaParts.get(a + '>' + k) ?? [...(seaParts.get(k + '>' + a) ?? [])].reverse()
        const part = known.length > 1 ? known : seaRoute(piers.get(a).at, piers.get(k).at) ?? []
        // Çizgi iskelenin kendisinde başlar ve biter: aynı yerdeki komşu iskeleye bağlı olabilir
        const line = part.length > 1 ? [piers.get(a).at, ...part.filter(q => meters(q, piers.get(a).at) > 25 && meters(q, piers.get(k).at) > 25), piers.get(k).at] : [piers.get(a).at, piers.get(k).at]
        if (part.length < 2) problems.push(`Deniz yolu düz çizildi: ${a} > ${k}`)
        p.points.push(...(p.points.length ? line.slice(1) : line)); p.index.push(p.points.length - 1)
      })
      // Durak süreleri: seferlerin ortancası
      p.offsets = names.map((_, i) => { const v = runs.map(r => r.calls[i][1] - r.calls[0][1]).sort((a, b) => a - b); return v[v.length >> 1] })
      patterns.push(p); made++
      for (const day of DAYS) addTimes(p.id, day, runs.filter(r => r.days.includes(day)).map(r => r.calls[0][1]))
    }
  }
  log(`Şehir Hatları: ${links.length} sayfa, ${made} güzergâh`)
}
const PIER_NAMES = { KADIKOY: 'Kadıköy İskelesi', EMINONU: 'Eminönü İskelesi', BESIKTAS: 'Beşiktaş İskelesi', KABATAS: 'Kabataş İskelesi', KARAKOY: 'Karaköy İskelesi', USKUDAR: 'Üsküdar İskelesi', EYUP: 'Eyüpsultan İskelesi' }

/** Başlıktan günler: "Hafta İçi ve Cumartesi" -> I, C. Bir şey yazmıyorsa her gün. */
function daysIn(text) {
  const t = plain(text), out = new Set()
  if (/HER GUN/.test(t)) return DAYS
  if (/HAFTA ?ICI|IS GUN|PAZARTESI/.test(t)) out.add('I')
  if (/CUMARTESI|C TESI|CTESI/.test(t)) out.add('C')
  if (/(^| )PAZAR( |$)|TATIL/.test(t)) out.add('P')
  if (/HAFTA ?SONU/.test(t)) { out.add('C'); out.add('P') }
  return out.size ? [...out] : DAYS
}
/** "** PAZAR ... YAPILMAZ" -> o işaretli seferin olmadığı günler */
function noteRules(text) {
  const out = new Map()
  for (const m of text.matchAll(/(\*+)\s*([^*]+)/g)) {
    const t = plain(m[2]); if (!/YAPILMAZ|YAPILIR/.test(t)) continue
    const days = daysIn(m[2]); if (days === DAYS) continue
    out.set(m[1], /YAPILMAZ/.test(t) ? days : DAYS.filter(d => !days.includes(d)))
  }
  return out
}

// ---------------------------------------------------------------- havalimanı servisleri

const IST = 'hvIST', SAW = 'hvSAW'
/** Servis durakları: hava.ist/duraklar.php ve havabus.com'daki tarifler, konumlar oradaki İETT duraklarından. */
const AIRPORT_STOPS = {
  [IST]: ['İstanbul Havalimanı (-2. kat)', 41.258800, 28.742600], [SAW]: ['Sabiha Gökçen Havalimanı', 40.908600, 29.314600],
  aksaray: ['Aksaray Metro', 41.010785, 28.949758], ulubatli: ['Ulubatlı', 41.0241, 28.9305], ayvansaray: ['Ayvansaray', 41.0382, 28.9374],
  nurtepe: ['Nurtepe Viyadük', 41.0767, 28.9588], avcilar: ['Avcılar Camii', 40.9852, 28.7224], marmarapark: ['Beylikdüzü (Marmara Park)', 41.0077, 28.6602],
  tuyap: ['Tüyap', 41.0231, 28.6249], bcekmece: ['Büyükçekmece', 41.0213, 28.5825], tepecik: ['Tepecik', 41.0298, 28.5547],
  otogar: ['Esenler Otogarı', 41.0402, 28.8942], malkocoglu: ['Malkoçoğlu', 41.1144, 28.8517], cebeci: ['Cebeci Mahallesi', 41.1080, 28.8737],
  yesevi: ['Hoca Ahmet Yesevi', 41.0954, 28.8784], hasdal: ['Hasdal', 41.1033, 28.9545], kocatepe: ['Merter Kocatepe', 41.0035, 28.8902],
  omur: ['İncirli Ömür', 40.9985, 28.8733], sirinevler: ['Şirinevler', 40.9921, 28.8447], kuleli: ['Kuleli (Yenibosna)', 40.9919, 28.8361],
  ido: ['Bakırköy İDO', 40.9745, 28.8762], atakoy: ['Ataköy 3. Kısım', 40.9818, 28.8593], kadikoy: ['Kadıköy', 40.9937, 29.0246],
  acibadem: ['Acıbadem Metro', 41.0017, 29.0455], yenisahra: ['Yenisahra', 40.9853, 29.0897], tepeustu: ['Tepeüstü', 41.0215, 29.1302],
  bahcesehir: ['Bahçeşehir Merkez', 41.0622, 28.6877], ispartakule: ['Ispartakule Blokları', 41.0644, 28.7116], metrokent: ['Başakşehir Metrokent', 41.1083, 28.8010],
  halkali: ['Halkalı İstasyon', 41.0204, 28.7690], halkalimeydan: ['Halkalı Meydan', 41.0344, 28.7907], gunespark: ['Güneşpark Evleri', 41.0399, 28.7888],
  ataturk: ['Atatürk Mahallesi (ArenaPark)', 41.0555, 28.7926], demirciler: ['Demirciler Sitesi (Mall of İstanbul)', 41.0645, 28.8068],
  taksim: ['Taksim (Abdülhak Hamit Cad.)', 41.0411, 28.9848], besiktas: ['Beşiktaş Meydan', 41.0432, 29.0078],
  zincirlikuyu: ['Zincirlikuyu Metrobüs', 41.0669, 29.0132], levent4: ['4. Levent', 41.0875, 29.0070], piyalepasa: ['Piyalepaşa', 41.0396, 28.9673],
  catladikapi: ['Çatladıkapı (Sultanahmet)', 41.0023, 28.9747], sirkeci: ['Sirkeci (Eminönü)', 41.0171, 28.9754], sishane: ['Şişhane', 41.0292, 28.9689],
  turabi: ['Türabi Baba', 41.0322, 28.9684], haskoy: ['Hasköy Parkı', 41.0403, 28.9509], minyaturk: ['Miniatürk', 41.0588, 28.9503],
  beyazit: ['Beyazıt Meydan', 41.0100, 28.9640], vefa: ['Vefa', 41.0181, 28.9577], fener: ['Fener', 41.0304, 28.9515], balat: ['Balat', 41.0339, 28.9480],
  alibeykoy: ['Alibeyköy Metro', 41.0778, 28.9504], silivri: ['Silivri Otogar', 41.0727, 28.2644], selimpasa: ['Selimpaşa', 41.0560, 28.3694],
  kumburgaz: ['Kumburgaz', 41.0315, 28.4535], serbest: ['Çatalca Serbest Bölge', 41.1271, 28.4782], catalcapazar: ['Çatalca Organik Pazar', 41.1423, 28.4591],
  catalcapark: ['Çatalca Millet Bahçesi', 41.1450, 28.4634], avlu: ['Arnavutköy Avlu AVM', 41.1832, 28.7350], arnavutkoy: ['Arnavutköy', 41.1847, 28.7411],
  arnavutkoybel: ['Arnavutköy Belediyesi', 41.1853, 28.7206], yesilcami: ['Taşoluk Yeşil Cami', 41.1923, 28.7197], tasolukyolu: ['Taşoluk Yolu', 41.1959, 28.7284],
  cardak: ['Çardaktepe', 41.2040, 28.7284], fatihcad: ['Fatih Caddesi', 41.2117, 28.7130]
}
/**
 * Havaist hatları. Kesin saat listesi yalnız hava.ist'te ve otomatik okumaya kapalı. İlk sefer, son sefer ve günlük
 * sefer sayısı bilinen hatlarda saatler eşit aralıkla yazılır ve "yaklasik" işaretlenir; bilinmeyenlerde boş kalır.
 * Ücret kuruş, tek yön, İstanbulkart/uygulama. Kontrol tarihi: Aralık 2026. Güncellemek için bu tabloyu değiştir.
 *  [kod, uzun ad, ücret, süre (dk), duraklar (şehir > havalimanı), havalimanına [ilk, son, adet], havalimanından [...], gece boşluğu]
 */
const HAVAIST = [
  ['HVL-1', 'Aksaray - İstanbul Havalimanı', 47000, 90, 'aksaray ulubatli ayvansaray nurtepe', ['01:15', '23:45', 27], ['00:15', '23:30', 27], ['02:30', '04:30']],
  ['HVL-2', 'Avcılar - Beylikdüzü - İstanbul Havalimanı', 46000, 90, 'avcilar marmarapark tuyap bcekmece tepecik'],
  ['HVL-3', 'Esenler Otogarı - Sultangazi - İstanbul Havalimanı', 37000, 75, 'otogar yesevi cebeci malkocoglu hasdal'],
  ['HVL-4', 'Bakırköy - İstanbul Havalimanı', 42000, 80, 'ido atakoy sirinevler kuleli'],
  ['HVL-4-A', 'Merter - Bakırköy - İstanbul Havalimanı', 42000, 80, 'kocatepe omur sirinevler kuleli'],
  ['HVL-6', 'Kadıköy - İstanbul Havalimanı', 51500, 120, 'kadikoy acibadem yenisahra tepeustu', ['00:15', '23:00', 19], ['00:00', '22:45', 19]],
  ['HVL-7', 'Bahçeşehir - İstanbul Havalimanı', 37000, 70, 'bahcesehir ispartakule metrokent'],
  ['HVL-8', 'Halkalı - İstanbul Havalimanı', 35000, 80, 'halkali halkalimeydan gunespark ataturk demirciler metrokent'],
  ['HVL-9', 'Taksim - Beşiktaş - İstanbul Havalimanı', 47000, 90, 'taksim besiktas zincirlikuyu levent4', ['00:30', '23:30', 30], ['00:30', '23:45', 30], ['02:15', '04:30']],
  ['HVL-9', 'Taksim - Beşiktaş - İstanbul Havalimanı', 47000, 90, 'taksim piyalepasa nurtepe', undefined, undefined, undefined, 1], // ekspres: ayrı saati yayımlanmıyor
  ['HVL-11', 'Sabiha Gökçen Havalimanı - İstanbul Havalimanı', 51500, 120, SAW, ['00:05', '22:50', 22], ['00:05', '22:50', 22]],
  ['HVL-12', 'Beyazıt - Balat - İstanbul Havalimanı', 37000, 135, 'beyazit vefa fener balat alibeykoy', ['07:00', '21:00', 8], ['07:00', '21:00', 8]],
  ['HVL-13', 'Sultanahmet - Eminönü - İstanbul Havalimanı', 42000, 110, 'catladikapi sirkeci sishane turabi haskoy minyaturk', ['05:00', '22:00', 26], ['07:15', '23:45', 26]],
  ['HVİST-7', 'Silivri - Çatalca - İstanbul Havalimanı', 45000, 120, 'silivri selimpasa kumburgaz serbest catalcapazar catalcapark'],
  ['HVİST-5A', 'Arnavutköy - İstanbul Havalimanı', 0, 50, 'avlu arnavutkoy arnavutkoybel yesilcami tasolukyolu cardak fatihcad']
]

function evenly([first, last, count], gap) {
  const a = minutes(first), b = minutes(last), [g0, g1] = gap ? gap.map(minutes) : [0, 0]
  const awake = b - a - (g1 - g0), out = []
  for (let i = 0; i < count; i++) { let m = a + Math.round(awake * i / (count - 1)); if (gap && m > g0) m += g1 - g0; out.push(m) }
  return out
}

async function airport() {
  const waiting = []
  const add = (code, dir, ids, duration, list) => {
    ids = ids.map(k => k.startsWith('hv') ? k : 'hv-' + k)
    for (const id of ids) if (!stops.has(id)) {
      const [name, lat, lon] = AIRPORT_STOPS[id.replace('hv-', '')]
      stops.set(id, { name, lat, lon, mode: 'havalimani', area: '', toward: '' })
    }
    const p = { id: code + '|' + dir, line: code, dir, head: stops.get(ids.at(-1)).name.replace(/ \(.*/, ''), stops: ids, minutes: duration }
    waiting.push([p, ids.map(s => [stops.get(s).lat, stops.get(s).lon])]); patterns.push(p)
    if (list?.length) DAYS.forEach(day => addTimes(p.id, day, list))
  }
  for (const [code, long, fare, duration, path, to, from, gap, variant] of HAVAIST) {
    const ids = [...path.split(' '), IST]
    lines.set(code, { mode: 'havalimani', name: code, long, color: '#0E7490', operator: 'Havaist', tariff: fare ? 'SABİT ' + fare : 'ÖZEL TARİFE', note: 'yaklasik' })
    add(code, 'G' + (variant || ''), ids, duration, to && evenly(to, gap))
    add(code, 'D' + (variant || ''), [...ids].reverse(), duration, code === 'HVL-12' ? ['07:00', '09:00', '11:15', '13:00', '15:00', '17:00', '19:00', '21:00'].map(minutes) : from && evenly(from, gap))
  }
  // Havabüs saatleri ve ücreti sayfasından okunur
  for (const [code, long, slug, path, duration] of [
    ['HB-Taksim', 'Taksim - Sabiha Gökçen Havalimanı', 'taksim-sabihagokcenhavalimani', ['taksimgezi', SAW], 90],
    ['HB-Kadıköy', 'Kadıköy - Yenisahra - Sabiha Gökçen Havalimanı', 'kadikoy-sabihagokcenhavalimani', ['kadikoy', 'yenisahra', SAW], 60]
  ]) try {
    AIRPORT_STOPS.taksimgezi = ['Taksim (Gezi Parkı metro çıkışı)', 41.0385, 28.9862]
    const text = unescape((await get(`havabus-${slug}.html`, `https://www.havabus.com/yolcuservisi/${slug}.aspx`)).toString('utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, '\n'))
    const part = text.slice(text.search(/Departure hour|Kalkış saat|kalkış saat/i))
    const [, there = '', back = ''] = part.split(/Departure hour[^\n]*|[^\n]*kalkış saatler[^\n]*/i)
    const read = s => [...s.split(/There are|Uçak rötar|Rötar/i)[0].matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b/g)].map(m => +m[1] * 60 + +m[2]).map(m => m < 180 && s === back ? m + 1440 : m)
    const fare = Math.round(parseFloat((text.match(/₺\s*([\d.]+,\d\d)/)?.[1] ?? '0').replace(/\./g, '').replace(',', '.')) * 100)
    if (read(there).length < 5 || read(back).length < 5 || !fare) throw new Error('sayfa düzeni değişmiş')
    lines.set(code, { mode: 'havalimani', name: code.replace('HB-', 'Havabüs '), long, color: '#B45309', operator: 'Havabüs', tariff: 'SABİT ' + fare, note: '' })
    add(code, 'G', path, duration, read(there)); add(code, 'D', [...path].reverse(), duration, read(back))
  } catch (e) { problems.push(`Havabüs okunamadı (${code}): ${e.message}`) }
  await roads([...waiting, ...loose])
  waiting.forEach(([p]) => spread(p, p.minutes))
  log(`Havalimanı servisleri: ${new Set(waiting.map(w => w[0].line)).size} hat`)
}

// ---------------------------------------------------------------- yer adları (internetsiz arama)

/** OSM etiketinden tür kodu. Kodların Türkçesi uygulamada PlaceSearch.kt içinde. */
function placeKind([place, amenity, shop, tourism, leisure, office, healthcare, railway, building, historic, aeroway, natural, landuse], name) {
  if (/^(city|town|island)$/.test(place)) return 'ilce'
  if (place === 'square') return 'meydan'
  if (place === 'locality') return 'mevki'
  if (place) return 'mahalle'
  if (aeroway) return 'havalimani'
  if (shop === 'mall' || shop === 'department_store') return 'avm'
  if ((building || landuse || shop) && !amenity && /(alışveriş (ve \S+ )?merkezi|(^|\s)avm)$/iu.test(name)) return 'avm'
  if (amenity === 'hospital' || healthcare === 'hospital' || /hastanesi$/i.test(name) && building) return 'hastane'
  if (amenity === 'university' || amenity === 'college' || building === 'university') return 'universite'
  if (amenity === 'bus_station' || amenity === 'ferry_terminal') return 'terminal'
  if (leisure === 'stadium') return 'stadyum'
  if (tourism === 'museum' || /^(theatre|cinema|arts_centre|library|conference_centre|exhibition_centre|events_venue)$/.test(amenity) || tourism === 'gallery') return 'kultur'
  if (/^(hotel|hostel|guest_house|motel|apartment|chalet)$/.test(tourism) || building === 'hotel') return 'otel'
  if (tourism === 'attraction' || tourism === 'viewpoint' || historic) return 'gezi'
  if (amenity === 'place_of_worship' || building === 'mosque' || building === 'church') return 'ibadet'
  if (/^(school|kindergarten|driving_school|prep_school|language_school)$/.test(amenity) || building === 'school') return 'okul'
  if (leisure || natural || tourism) return 'park'
  if (/^(restaurant|cafe|fast_food|bar|pub|nightclub)$/.test(amenity)) return 'yemek'
  if (amenity === 'pharmacy' || healthcare === 'pharmacy') return 'eczane'
  if (/^(clinic|doctors|dentist)$/.test(amenity) || healthcare) return 'saglik'
  if (/^(townhall|courthouse|police|fire_station|post_office|embassy|public_building|community_centre|social_facility|prison)$/.test(amenity) || office === 'government') return 'kamu'
  if (amenity === 'bank') return 'banka'
  if (amenity === 'fuel') return 'benzin'
  if (shop) return 'magaza'
  if (office) return 'isyeri'
  if (landuse || amenity === 'grave_yard') return 'bolge'
  return 'bina'
}

async function places() {
  const box = '(40.78,27.95,41.62,29.98)'
  const body = q => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) })
  const keys = ['place', 'amenity', 'shop', 'tourism', 'leisure', 'office', 'healthcare', 'railway', 'building', 'historic', 'aeroway', 'natural', 'landuse']
  const [poi, roadsText] = await Promise.all([
    get('osm-yerler.tsv', 'https://overpass-api.de/api/interpreter', body(`[out:csv(::type,::lat,::lon,name,alt_name,${keys.join(',')};false;"\t")][timeout:200];(
      nwr[name][place~"^(city|town|suburb|quarter|neighbourhood|village|hamlet|island|square|locality)$"]${box};
      nwr[name][amenity]${box};nwr[name][shop]${box};nwr[name][tourism]${box};nwr[name][leisure]${box};nwr[name][office]${box};nwr[name][healthcare]${box};
      nwr[name][historic]${box};nwr[name][aeroway~"^(aerodrome|terminal)$"]${box};nwr[name][natural~"^(beach|peak|bay|water|cape)$"]${box};
      nwr[name][landuse~"^(residential|commercial|industrial|retail|cemetery|military)$"]${box};nwr[name][building]${box};);out center;`)),
    get('osm-sokaklar.tsv', 'https://overpass-api.de/api/interpreter', body(`[out:csv(::lat,::lon,name;false;"\t")][timeout:200];way[highway~"^(trunk|primary|secondary|tertiary|unclassified|residential|pedestrian|living_street)$"][name]${box};out center;`))
  ])
  // İlçe, en yakın İETT durağından; mahalle, en yakın mahalle noktasından
  const cell = (lat, lon) => Math.floor(lat / 0.01) + ':' + Math.floor(lon / 0.013)
  const grid = list => { const g = new Map(); for (const x of list) { const k = cell(x.lat, x.lon); if (!g.has(k)) g.set(k, []); g.get(k).push(x) } return g }
  const nearest = (g, lat, lon, limit) => {
    let best = null, bd = limit
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const x of g.get(cell(lat + a * 0.01, lon + b * 0.013)) ?? []) { const d = meters([lat, lon], [x.lat, x.lon]); if (d < bd) { bd = d; best = x } }
    return best
  }
  const rows = poi.toString('utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
  const areas = grid([...stops.values()].filter(s => s.area && s.mode === 'otobus'))
  const quarters = grid(rows.filter(r => /^(neighbourhood|quarter|suburb|village)$/.test(r[5])).map(r => ({ lat: +r[1], lon: +r[2], name: clean(r[3]) })))
  const where = (lat, lon, own) => [nearest(quarters, lat, lon, 1500)?.name, nearest(areas, lat, lon, 1200)?.area].filter((x, i, a) => x && x !== own && a.indexOf(x) === i).join(', ')
  const out = [], seen = new Set()
  const put = (kind, name, other, lat, lon) => {
    if (name.length < 3 || !/\p{L}{2}/u.test(name) || /^(\p{L}|\d+)[- ]?\d*\s*(blok|block)$/iu.test(name) || /^blok\b/i.test(name)) return
    const key = plain(name) + '|' + Math.round(lat * 400) + '|' + Math.round(lon * 400); if (seen.has(key)) return // ~250 m içinde aynı ad
    seen.add(key); out.push([kind, name, other, kind === 'ilce' ? 'İstanbul' : where(lat, lon, name), Math.round(lat * 1e5), Math.round(lon * 1e5)])
  }
  for (const r of rows) { const name = clean(r[3]); put(placeKind(r.slice(5), name), name, clean(r[4]).split(';')[0], +r[1], +r[2]) }
  // Sokak parçaları ad ve yakınlığa göre birleşir
  const streets = new Map()
  for (const l of roadsText.toString('utf8').split('\n').filter(Boolean)) {
    const [lat, lon, raw] = l.split('\t'), name = clean(raw), list = streets.get(name) ?? streets.set(name, []).get(name)
    const near = list.find(s => meters([s.lat, s.lon], [+lat, +lon]) < 900)
    if (near) { near.n++ } else list.push({ lat: +lat, lon: +lon, n: 1 })
  }
  for (const [name, list] of streets) for (const s of list) put('sokak', name, '', s.lat, s.lon)
  if (out.length < 20000) { problems.push('Yer adları eksik geldi, eski dosya korundu'); return }
  fs.writeFileSync(path.join(OUT, 'yerler.tsv'), out.map(r => r.join('\t')).join('\n') + '\n')
  const kinds = {}; for (const r of out) kinds[r[0]] = (kinds[r[0]] ?? 0) + 1
  log(`Yer adları: ${out.length}`, JSON.stringify(kinds))
}

// ---------------------------------------------------------------- fark ve yazma

const read = n => { const f = path.join(OUT, n); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : [] }

/** Yayındaki sürüme göre ne değişti? Uygulamada "Değişiklikler" altında görünür. */
function compare() {
  const oldLines = new Map(read('hatlar.tsv').map(r => [r[0], r])), oldPatterns = new Map(read('guzergahlar.tsv').map(r => [r[0], r]))
  fixSpelling()
  const oldStops = new Map(read('duraklar.tsv').map(r => [r[0], r]))
  if (!oldLines.size) return []
  const out = [], name = id => stops.get(id)?.name ?? oldStops.get(id)?.[1] ?? id
  for (const [id, l] of lines) if (!oldLines.has(id)) out.push(['yeni', id, `${l.name} hattı eklendi: ${l.long}`])
  for (const [id, r] of oldLines) if (!lines.has(id)) out.push(['kalkti', id, `${r[2]} hattı kaldırıldı: ${r[3]}`])
  for (const p of patterns) {
    const old = oldPatterns.get(p.id)?.[4]?.split(','); if (!old || !lines.has(p.line)) continue
    const added = p.stops.filter(s => !old.includes(s)), gone = old.filter(s => !p.stops.includes(s))
    if (added.length || gone.length) out.push(['guzergah', p.line, `${lines.get(p.line).name} (${p.head} yönü) ` +
      [added.length && `eklenen durak: ${added.map(name).join(', ')}`, gone.length && `kalkan durak: ${gone.map(name).join(', ')}`].filter(Boolean).join('; ')])
  }
  const count = rows => { const m = new Map(); for (const r of rows) if (r[1] === 'I') m.set(r[0], (m.get(r[0]) ?? '') + r[2] + r[3]); return m }
  const before = count(read('tarife.tsv')), after = count(times), changed = new Set()
  for (const [id, t] of after) if (before.has(id) && before.get(id) !== t) changed.add(id.split('|')[0])
  for (const id of changed) if (lines.has(id)) out.push(['tarife', id, `${lines.get(id).name} sefer saatleri değişti`])
  return out
}

/** Kaynağı o gün yanıt vermeyen çizgi, durakları değişmediyse yayındaki sürümden alınır. */
function keepShapes() {
  const old = new Map(read('guzergahlar.tsv').map(r => [r[0], r])); let kept = 0
  for (const p of patterns) {
    const r = old.get(p.id); if (p.points?.length || !r?.[6] || r[4] !== p.stops.join(',')) continue
    Object.assign(p, { points: decode(r[6]), index: r[7].split(',').map(Number), source: 'eski' }); kept++
  }
  if (kept) problems.push(`${kept} güzergâhın çizgisi önceki sürümden alındı`)
}

async function write() {
  keepShapes()
  const used = new Set(patterns.flatMap(p => p.stops))
  const kinds = {}; for (const l of lines.values()) kinds[l.mode] = (kinds[l.mode] ?? 0) + 1
  const drawn = {}; for (const p of patterns) drawn[p.points?.length ? p.source : 'yok'] = (drawn[p.points?.length ? p.source : 'yok'] ?? 0) + 1
  const news = compare()
  try { news.unshift(...await updateFares(OUT, UA, problems)) } catch (e) { problems.push('Ücret tablosu okunamadı, eskisi korundu: ' + e.message) }
  const save = (n, rows) => fs.writeFileSync(path.join(OUT, n), rows.map(r => r.map(c => String(c ?? '').replace(/[\t\n]/g, ' ')).join('\t')).join('\n') + '\n')
  save('duraklar.tsv', [...stops].filter(([id]) => used.has(id)).map(([id, s]) => [id, s.name, s.lat.toFixed(6), s.lon.toFixed(6), s.mode, s.area, s.toward]))
  save('hatlar.tsv', [...lines].map(([id, l]) => [id, l.mode, l.name, l.long, l.color, l.operator, l.tariff, l.note]))
  save('guzergahlar.tsv', patterns.map(p => [p.id, p.line, p.dir, p.head, p.stops.join(','), p.offsets.join(','), p.points?.length ? encode(p.points) : '', p.points?.length ? p.index.join(',') : '']))
  save('tarife.tsv', times)
  const now = new Date(), today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
  // Girişler alınamazsa eski dosya kalır
  try { writeEntrances(await overpass('osm-giris.json', ENTRANCES), [...used].filter(c => stops.has(c)).map(c => ({ ...stops.get(c), code: c })), today) }
  catch (e) { problems.push('Girişler yenilenemedi: ' + e.message) }
  // İstasyon donanımı: durak kodu, asansör, yürüyen merdiven, tuvalet, mescit, bebek bakım odası (Metro İstanbul)
  const facts = stationList.flatMap(s => {
    const d = s.DetailInfo; if (!d || !+d.Latitude) return []
    const near = [...used].filter(c => c.startsWith('r' + s.LineName + '-')).map(c => [meters([stops.get(c).lat, stops.get(c).lon], [+d.Latitude, +d.Longitude]), c]).sort((a, b) => a[0] - b[0])[0]
    const own = [...used].find(c => c.startsWith('r' + s.LineName + '-') && plain(stops.get(c).name) === plain(s.Description)) ?? (near?.[0] < 300 ? near[1] : null)
    return own ? [[own, +d.Lift || 0, +d.Escolator || 0, +!!d.WC, +!!d.Masjid, +!!d.BabyRoom]] : []
  }).filter((r, i, a) => a.findIndex(x => x[0] === r[0]) === i && (r[1] || r[2] || r[3] || r[4] || r[5]))
  if (facts.length > 100) save('istasyon-bilgi.tsv', facts); else problems.push('İstasyon donanımı alınamadı, eski dosya korundu')
  const age = Math.round((Date.parse(today) - Date.parse(CHECKED)) / 86400e3)
  if (age > 90) problems.push('TCDD saatleri (Marmaray, M11, T6) 90 günden uzun süredir siteyle karşılaştırılmadı, son kontrol ' + CHECKED)
  const old = read('degisiklikler.tsv')
  save('degisiklikler.tsv', [...news.map(n => [today, ...n]), ...old].slice(0, 400))
  fs.writeFileSync(path.join(OUT, 'surum.json'), JSON.stringify({ tarih: today, hatlar: lines.size, duraklar: used.size, guzergahlar: patterns.length, turler: kinds, paket: now.toISOString().slice(0, 16) }, null, 1))
  // Metro servisinin boş bıraktığı güzergâhların saatini sonradan resmi-seferler.mjs koyduysa uyarı gereksizdir
  const solved = t => { const id = /^(?:Tarife boş geldi, yaklaşık aralık yazıldı|Metro yönü eşleşmedi): ([^|]+)\|/.exec(t)?.[1]; return id && lines.get(id)?.note !== 'yaklasik' }
  problems.splice(0, problems.length, ...problems.filter(t => !solved(t)))
  fs.writeFileSync(path.join(CACHE, 'rapor.txt'), [...new Set(problems)].join('\n'))
  log('Hat türleri', kinds, '\nÇizgi kaynağı', drawn, `\n${news.length} değişiklik, ${new Set(problems).size} uyarı (araclar/.onbellek/rapor.txt)`)
}

// ---------------------------------------------------------------- akış

const started = Date.now()
const [osmRail, osmBus] = await Promise.all([
  overpass('osm-rayli.json', '[out:json][timeout:90];relation["type"="route"]["route"~"^(subway|light_rail|tram|train|funicular|aerialway)$"]["ref"](40.75,28.0,41.45,29.6);out geom;node(r);out;'),
  overpass('osm-otobus.json', '[out:json][timeout:120];relation["type"="route"]["route"="bus"](40.8,28.0,41.5,29.9);out geom;')
])
log(`OSM alındı (${Math.round((Date.now() - started) / 1000)} sn)`)
await Promise.all([rail(osmRail), gtfs().then(ferries), iett(osmBus.filter(e => e.type === 'relation'))])
await airport()
for (const s of stops.values()) if (s.area && s.area === upper(s.area)) s.area = title(s.area)
fixSpelling() // yer adlarına yazılan ilçeler de düzgün olsun
if (!process.argv.includes('--yersiz') || !fs.existsSync(path.join(OUT, 'yerler.tsv'))) await places()
await write()
log(`Bitti: ${Math.round((Date.now() - started) / 1000)} sn`)
