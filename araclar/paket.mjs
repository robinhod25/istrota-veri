// Günlük veri paketi: denetler, sıkıştırır, yayın klasörünü hazırlar. .github/workflows/veri.yml çalıştırır.
//
//   node araclar/paket.mjs onceki <adres>            yayındaki paketi assets/veri'ye indirir (değişiklikler ona göre bulunur)
//   node araclar/paket.mjs yayinla <eski> <yayin>    assets/veri'yi <eski> klasörüyle karşılaştırır, sağlamsa <yayin>'a paketler
//
// Denetim iki derecelidir. Bozuk veri (eksik durak, ters saat, kayıp dosya) hiçbir zaman yayımlanmaz. Beklenmeyen azalma
// (kapanan metro hattı, yarım gelen liste) önce bekletilir; aynı durum 7 gün sürerse gerçek sayılıp yayımlanır.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DATA = path.join(HERE, '..', 'assets', 'veri'), CACHE = path.join(HERE, '.onbellek')
const FORMAT = 1 // DataPackage.FORMAT ile birlikte artırılır
const WAIT = 7
// Bunlar depoda elle yazılır; yayındaki eskisi üstüne yazmasın
const BY_HAND = ['ayarlar.tsv', 'takvim.tsv', 'istasyon-durum.tsv', 'ucretsiz.tsv', 'vagon.tsv', 'aktarmalar.tsv']
const sha = b => crypto.createHash('sha256').update(b).digest('hex')
const rows = (dir, name) => { const f = path.join(dir, name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(l => l.trim() && l[0] !== '#').map(l => l.replace(/\r$/, '').split('\t')) : [] }

/** Döndürdüğü: broken bozukluklar, drops beklenmeyen azalmalar. */
export function check(now, before) {
  const broken = [], drops = []
  const stops = new Map(rows(now, 'duraklar.tsv').map(r => [r[0], r])), lines = new Map(rows(now, 'hatlar.tsv').map(r => [r[0], r])), patterns = rows(now, 'guzergahlar.tsv'), times = rows(now, 'tarife.tsv')
  const say = (list, text) => { if (list.length < 40) list.push(text) }
  for (const s of stops.values()) if (!(s[2] > 40.5 && s[2] < 41.8 && s[3] > 27.5 && s[3] < 30.3)) say(broken, 'İstanbul dışında durak: ' + s[0])
  for (const p of patterns) {
    const halts = p[4].split(','), offsets = p[5].split(',').map(Number), marks = p[7] ? p[7].split(',').map(Number) : null
    if (!lines.has(p[1])) say(broken, 'hattı olmayan güzergâh: ' + p[0])
    if (halts.length < 2 || halts.some(c => !stops.has(c))) say(broken, 'durağı eksik güzergâh: ' + p[0])
    if (offsets.length !== halts.length || offsets.some((x, i) => !(x >= 0) || i && x < offsets[i - 1])) say(broken, 'durak süreleri bozuk: ' + p[0])
    if (marks && (marks.length !== halts.length || marks.some((x, i) => i && x < marks[i - 1]))) say(broken, 'çizgisi bozuk: ' + p[0])
  }
  const known = new Set(patterns.map(p => p[0])), strange = times.filter(r => !known.has(r[0])).length
  if (strange > times.length * 0.02) broken.push(`güzergâhı olmayan ${strange} tarife satırı`)
  for (const [name, least] of [['yerler.tsv', 20000], ['girisler.tsv', 600], ['ucretler.tsv', 70], ['istasyon-bilgi.tsv', 100], ['takvim.tsv', 7], ['ayarlar.tsv', 3], ['hatlar.tsv', 700], ['tarife.tsv', 3000]])
    if (rows(now, name).length < least) broken.push(`${name} eksik: ${rows(now, name).length} satır`)

  for (const [name, part] of [['duraklar.tsv', 0.95], ['hatlar.tsv', 0.95], ['guzergahlar.tsv', 0.95], ['tarife.tsv', 0.93], ['girisler.tsv', 0.95], ['yerler.tsv', 0.9]]) {
    const a = rows(before, name).length, b = rows(now, name).length
    if (b < a * part) drops.push(`${name}: ${a} satırdan ${b} satıra indi`)
  }
  const scheduled = new Set(times.map(r => r[0].split('|')[0]))
  const had = new Set(rows(before, 'tarife.tsv').map(r => r[0].split('|')[0]))
  for (const l of rows(before, 'hatlar.tsv')) if (['metro', 'marmaray', 'tramvay', 'funikuler', 'teleferik', 'metrobus'].includes(l[1])) {
    if (!lines.has(l[0])) drops.push(`${l[2]} hattı listeden çıktı`)
    else if (had.has(l[0]) && !scheduled.has(l[0])) drops.push(`${l[2]} hattının saatleri yok`)
  }
  return { broken, drops }
}

/** Sağlam dosyaları gzip'le yazar. Dosya adında özeti vardır: yayın yenilenirken yarım okunmaz. */
export function pack(from, to) {
  fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to, { recursive: true })
  const info = JSON.parse(fs.readFileSync(path.join(from, 'surum.json'), 'utf8')), files = {}
  let size = 0
  for (const name of fs.readdirSync(from).filter(n => /^[a-z-]+\.(tsv|json)$/.test(n)).sort()) {
    const body = fs.readFileSync(path.join(from, name)), hash = sha(body), file = `${name}.${hash.slice(0, 12)}.gz`, small = zlib.gzipSync(body, { level: 9 })
    fs.writeFileSync(path.join(to, file), small); files[name] = { dosya: file, sha256: hash, boyut: small.length }; size += small.length
  }
  fs.writeFileSync(path.join(to, 'paket.json'), JSON.stringify({ bicim: FORMAT, paket: info.paket, tarih: info.tarih, dosyalar: files }, null, 1))
  return size
}

/** Yayındaki paketi indirir. Elle yazılan dosyalar depodaki halini korur. */
export async function previous(url, to, fetcher = fetch) {
  const load = async name => { const r = await fetcher(url.replace(/\/$/, '') + '/' + name, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}: ${name}`); return Buffer.from(await r.arrayBuffer()) }
  const list = JSON.parse(await load('paket.json')), own = JSON.parse(fs.readFileSync(path.join(to, 'surum.json'), 'utf8'))
  if (list.bicim !== FORMAT || list.paket <= own.paket) return false
  const got = []
  for (const [name, f] of Object.entries(list.dosyalar)) {
    if (!/^[a-z-]+\.(tsv|json)$/.test(name) || BY_HAND.includes(name)) continue
    const body = zlib.gunzipSync(await load(f.dosya)); if (sha(body) !== f.sha256) throw new Error('özet tutmadı: ' + name)
    got.push([name, body])
  }
  for (const [name, body] of got) fs.writeFileSync(path.join(to, name), body)
  return true
}

/** Azalma kaç gündür sürüyor? 7 günü doldurduysa true. */
export function waited(drops, file, today) {
  if (!drops.length) { fs.rmSync(file, { force: true }); return true }
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  // Sayılar her gün biraz oynar; aynı dosya ya da aynı hat için olan uyarı aynı sayılır
  const key = drops.map(d => d.replace(/:.*/, '')).sort().join('|'), since = old?.key === key ? old.since : today
  fs.writeFileSync(file, JSON.stringify({ key, since }))
  return Date.parse(today) - Date.parse(since) >= WAIT * 86400e3
}

async function main([command, a, b]) {
  if (command === 'onceki') {
    try { console.log(await previous(a, DATA) ? 'Yayındaki paket alındı' : 'Depodaki veri yayındakinden yeni') }
    catch (e) { console.log('Yayında paket yok, depodaki veriyle devam ediliyor: ' + e.message) }
    return
  }
  if (command !== 'yayinla') throw new Error('Kullanım: paket.mjs onceki <adres> | yayinla <eski> <yayin>')
  fs.mkdirSync(CACHE, { recursive: true })
  const { broken, drops } = check(DATA, a), today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
  const ready = process.argv.includes('--onayla') || waited(drops, path.join(CACHE, 'bekleyen.json'), today)
  const report = path.join(CACHE, 'rapor.txt'), warnings = fs.existsSync(report) ? fs.readFileSync(report, 'utf8').split('\n').filter(Boolean) : []
  const part = (title, list) => list.length ? `## ${title}\n\n${list.map(x => '- ' + x).join('\n')}\n\n` : ''
  const stop = broken.length > 0 || !ready
  fs.writeFileSync(path.join(CACHE, 'durum.md'), (stop ? 'Bugünkü veri yayımlanmadı, kullanıcılar bir önceki veriyle devam ediyor.\n\n' : '') +
    part('Bozuk veri', broken) + part(`Beklenmeyen azalma (${WAIT} gün sürerse kendiliğinden yayımlanır)`, drops) + part('Elle bakılacaklar', warnings))
  if (stop) { console.error('Yayımlanmadı:\n' + [...broken, ...drops].join('\n')); process.exitCode = 1; return }
  const size = pack(DATA, b)
  console.log(`Paket hazır: ${(size / 1048576).toFixed(1)} MB, ${warnings.length} uyarı`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2))
