// Resmî hat çizgileri (İBB Açık Veri, İBB Açık Veri Lisansı):
//   İETT Hat Güzergahları Verisi         her otobüs hattının yol çizgisi (ana güzergâh kodu "_D0" ile biter)
//   Raylı Sistem Hatları Vektör Verisi   metro, tramvay ve füniküler hatları
// İkisi de yılda birkaç kez yenilenir. Otobüs dosyası 250 MB olduğu için bir kez indirilip özeti saklanır;
// yayın tarihi değişmedikçe yeniden indirilmez.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { Readable } from 'node:stream'

const CKAN = 'https://data.ibb.gov.tr/api/3/action/package_show?id='
const sleep = ms => new Promise(r => setTimeout(r, ms))

/** data.ibb.gov.tr sık sık 502 verir, birkaç kez denenir. */
async function ask(url, agent, limit = 60_000, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(limit) })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res
    } catch (e) { if (i >= tries) throw e; await sleep(2000 * i) }
  }
}
async function newest(id, agent) {
  const body = await (await ask(CKAN + id, agent)).json(), r = body.result.resources[0]
  return { url: r.url, date: r.last_modified ?? body.result.metadata_modified }
}

/** Özet önbelleği: kaynağın tarihi değişmediyse ya da kaynağa ulaşılamıyorsa saklanan kullanılır. */
async function kept(cache, name, id, agent, offline, build) {
  const file = path.join(cache, name), old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  if (old && offline) return old.data
  try {
    const src = await newest(id, agent)
    if (old?.date === src.date) return old.data
    const data = await build(src.url)
    fs.writeFileSync(file, JSON.stringify({ date: src.date, data }))
    return data
  } catch (e) { if (old) return old.data; throw e }
}

const round = c => [Math.round(c[1] * 1e6) / 1e6, Math.round(c[0] * 1e6) / 1e6]

/** "15F|G" -> ana güzergâhın çizgisi [enlem, boylam][] */
export async function busLines({ cache, agent, offline }) {
  const data = await kept(cache, 'resmi-otobus.json', 'iett-hat-guzergahlari', agent, offline, async url => {
    const res = await ask(url, agent, 900_000, 2), out = {}
    // Dosyada her hat tek satırdır; tamamı belleğe alınmadan okunur
    for await (const line of readline.createInterface({ input: Readable.fromWeb(res.body), crlfDelay: Infinity })) {
      if (!line.includes('_D0"')) continue
      const text = line.trim().replace(/,$/, ''); if (!text.startsWith('{')) continue
      const f = JSON.parse(text), p = f.properties
      if (f.geometry?.type === 'LineString') out[p.HAT_KODU + '|' + (p.YON[0] === 'G' ? 'G' : 'D')] = f.geometry.coordinates.map(round)
    }
    if (Object.keys(out).length < 1000) throw new Error('otobüs çizgileri eksik geldi')
    return out
  })
  return new Map(Object.entries(data))
}

const RAIL_NAMES = {
  M2: /^M2 /, M3: /^M3 Bakırköy/, M5: /^M5 /, M9: /^M9 /, M11: /^M11 /, M12: /^M12 /, M1A: /^M1A /, M1B: /^M1[AB] /, M4: /^M4 Kadıköy/,
  M6: /^M6 /, M7: /^M7 Yıldız/, M8: /^M8 /, F3: /Seyrantepe Füniküler/, B1: /Marmaray/
}
/** "M11" -> çizgi parçaları */
export async function railLines({ cache, agent, offline }) {
  const list = await kept(cache, 'resmi-rayli.json', 'rayli-ulasim-hatlari-vektor-verisi', agent, offline, async url =>
    (await (await ask(url, agent)).json()).features.map(f => ({ name: f.properties.PROJE_ADI,
      parts: (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates).map(l => l.map(round)) })))
  return new Map(Object.entries(RAIL_NAMES).map(([ref, name]) => [ref, list.filter(f => name.test(f.name)).flatMap(f => f.parts)]).filter(e => e[1].length))
}

function meters(a, b) {
  const x = (b[1] - a[1]) * Math.PI / 180 * Math.cos((a[0] + b[0]) * Math.PI / 360), y = (b[0] - a[0]) * Math.PI / 180
  return Math.hypot(x, y) * 6371000
}

/** Parçalı ray çizgisinden, durakları sırayla geçen tek yol. Makas ve depo kolları en kısa yolla elenir. */
export function trace(parts, halts) {
  const at = [], next = [], grid = new Map(), cell = q => [Math.floor(q[0] / 0.0005), Math.floor(q[1] / 0.0006)]
  parts.forEach(part => part.forEach((q, i) => {
    const from = part[i - 1], steps = i ? Math.max(1, Math.ceil(meters(from, q) / 25)) : 1
    for (let s = 1; s <= steps; s++) {
      const p = i ? [from[0] + (q[0] - from[0]) * s / steps, from[1] + (q[1] - from[1]) * s / steps] : q
      const n = at.push(p) - 1; next.push([])
      if (i || s > 1) { const d = meters(at[n - 1], p); next[n].push([n - 1, d]); next[n - 1].push([n, d]) }
      const k = cell(p).join(); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(n)
    }
  }))
  // Ayrı parçalar (iki tünel, makas) yakınsa bağlanır; geçiş pahalıdır ki yol tünelden tünele atlamasın
  at.forEach((p, n) => { const [a, b] = cell(p)
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const m of grid.get([a + x, b + y].join()) ?? [])
      if (m > n + 1) { const d = meters(p, at[m]); if (d < 45) { next[n].push([m, d + 150]); next[m].push([n, d + 150]) } } })
  const near = q => at.reduce((best, p, i) => { const d = meters(p, q); return d < best[1] ? [i, d] : best }, [-1, Infinity])
  const nodes = halts.map(near); if (nodes.some(n => n[1] > 150)) return null
  const out = []
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1][0], b = nodes[i][0], dist = new Float64Array(at.length).fill(Infinity), back = new Int32Array(at.length).fill(-1)
    dist[a] = 0; const buckets = [[a]]
    for (let k = 0; k < buckets.length && !(dist[b] < k * 20); k++) for (const n of buckets[k] ?? []) {
      if (Math.floor(dist[n] / 20) !== k) continue
      for (const [m, d] of next[n]) if (dist[n] + d < dist[m]) { dist[m] = dist[n] + d; back[m] = n; (buckets[Math.floor(dist[m] / 20)] ??= []).push(m) }
    }
    if (dist[b] > meters(halts[i - 1], halts[i]) * 1.8 + 400) return null
    const leg = []; for (let n = b; n >= 0; n = back[n]) leg.push(at[n])
    out.push(...leg.reverse().slice(i > 1 ? 1 : 0))
  }
  return out
}
