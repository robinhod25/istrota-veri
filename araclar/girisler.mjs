// İstasyon giriş ve çıkışları: OpenStreetMap (ODbL) ve giris-listesi.tsv -> assets/veri/girisler.tsv
// Tek başına da çalışır:  node araclar/girisler.mjs [overpass-yaniti.json]
//
// Kolonlar: kimlik, durak kodları, numara, ad, enlem, boylam, asansör (1/0), basamaksız (1/0),
//           engelli erişimi (1: uygun, 0: uygun değil, boş: kaynak kapı kapı yazmıyor)
// Emin olunmayan numara boş bırakılır; uydurulmaz.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'veri')

export const QUERY = `[out:json][timeout:120];(
  nwr["railway"~"^(subway_entrance|train_station_entrance)$"](40.75,28.0,41.45,29.55);
  nwr["highway"="elevator"](40.75,28.0,41.45,29.55);
);out center tags;`

function meters(a, b) {
  const r = Math.PI / 180
  return Math.hypot((b[1] - a[1]) * r * Math.cos((a[0] + b[0]) / 2 * r), (b[0] - a[0]) * r) * 6371000
}
const plain = s => s.toLocaleLowerCase('tr-TR').replace(/[ıî]/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g')
  .replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c').replace(/â/g, 'a').replace(/[^a-z0-9]+/g, ' ').trim()

/** "Giriş 3", "3", "Çıkış 3" -> "3" */
const numberIn = text => /^(?:giriş|çıkış|exit|entrance)?\s*(\d{1,2}|[A-Z])$/iu.exec(text)?.[1]?.toUpperCase() ?? ''

/** Elle doğrulanan düzeltme ve ekler: araclar/giris-listesi.tsv. Kolonlar dosyanın başında yazar. */
export function readList(file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'giris-listesi.tsv')) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l && l[0] !== '#').map(l => {
    const [id, codes, number, name, lat, lon, source] = l.split('\t')
    if (!source) throw new Error('giris-listesi.tsv satırı eksik: ' + l)
    return { id, codes, number, name, lat, lon, source }
  })
}

/** Engelli erişimi kapı kapı yazan istasyonlar: durak kodu -> uygun olmayan numaralar ("*": hepsi). */
export function readAccess(file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'erisim-listesi.tsv')) {
  return new Map(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l && l[0] !== '#').map(l => l.split('\t')).map(r => [r[0], new Set(r[1].split(','))]))
}

/**
 * [stops]: {code, name, lat, lon, mode}. Sokak tramvayı duraklarına metro girişi yazılmaz.
 * [list]: readList(). Kimliği olan satır OSM kaydını düzeltir (boş alan: OSM'deki kalsın, "-": sil),
 * kimliksiz satır yeni giriş ekler.
 */
export function entranceRows(elements, stops, list = readList(), access = readAccess()) {
  const at = e => [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon]
  const refOf = t => /^(?:giriş|çıkış)?\s*(\d{1,2}|[A-Z])\b/iu.exec((t.ref ?? '').trim())?.[1] ?? ''
  // Yalnız asansörle inilen kapılar OSM'de "Giriş 4" adlı asansör olarak durur
  const isDoor = e => /entrance/.test(e.tags?.railway ?? '') ||
    (e.tags?.highway === 'elevator' && /^(?:giriş|çıkış)\s*\d{1,2}$/iu.test((e.tags.name ?? e.tags.ref ?? '').trim()))
  // Yalnız sokağa çıkan asansör: katı yazılmış ama sokak katı (0) içinde olmayan, istasyonun içindedir
  const lifts = elements.filter(e => e.tags?.highway === 'elevator' && e.tags.access !== 'no' && e.tags.access !== 'private' &&
    (!e.tags.level || e.tags.level.split(';').includes('0'))).map(e => ({ at: at(e), street: !!e.tags.level }))
  const rail = stops.filter(s => /^r/.test(s.code))
  const known = new Set(stops.map(s => s.code))
  // Kaldırılmış durağın satırı bütün güncellemeyi durdurmasın
  list = list.map(r => ({ ...r, codes: r.codes && r.codes !== '-' ? r.codes.split(',').filter(c => known.has(c) || console.warn('giris-listesi.tsv: durak yok: ' + c)).join(',') : r.codes }))
    .filter((r, i) => r.codes || !list[i].codes)
  const fixes = new Map(list.filter(r => r.id).map(r => [r.id, r]))
  const isMetro = s => /^rM/.test(s.code)
  const rows = []
  for (const e of elements) {
    const t = e.tags ?? {}, fix = fixes.get(String(e.id))
    if (fix?.codes === '-') continue
    if (!fix && (!isDoor(e) || t.access === 'no' || t.access === 'private' || /v\.?i\.?p|personel/i.test(t.name ?? ''))) continue
    const here = fix?.lat ? [+fix.lat, +fix.lon] : at(e)
    // Numarası yazan kapı uzun bir geçidin ucunda olabilir (Hastane-Adliye 3, Halkalı Caddesi 1)
    const reach = isDoor(e) && (numberIn((t.name ?? '').trim()) || refOf(t)) ? 460 : 350
    const all = rail.map(s => ({ s, d: meters(here, [s.lat, s.lon]) })).sort((a, b) => a.d - b.d)
    const near = all.filter(x => x.d < (all[0].d < 350 ? 350 : reach))
    const deep = near.filter(x => x.s.mode !== 'tramvay')
    const close = deep.length ? deep : near
    if (!close.length && !fix?.codes) continue

    const name = (t.name ?? '').trim()
    const inName = numberIn(name)
    const inRef = refOf(t)
    const last = /(?:giriş|çıkış)\s*(\d{1,2})$/iu.exec(name)?.[1] ?? inName // "Temapark İstasyonu Giriş 1"
    const number = inRef && last && inRef !== last ? '' : inRef || inName
    const key = plain(name)
    // İstasyonun kendi adı ya da yalnız "Giriş" bilgi taşımaz
    const useful = name && !inName && !/^(giris|cikis)( \d+)?$/.test(key) && !/istasyon|metro|marmaray/.test(key) &&
      !close.map(x => plain(x.s.name)).some(s => key.includes(s) || s.includes(key))

    let codes = fix?.codes ? fix.codes.split(',') : close.filter(x => x.d <= close[0].d + 60).map(x => x.s.code)
    if (!fix?.codes) {
      const first = close[0].s
      // Numara tabelanın asıldığı istasyonundur; yandaki Marmaray durağına taşınmaz
      if (number) codes = codes.filter(c => /^rB/.test(c) === /^rB/.test(first.code))
      // Aynı adlı metro istasyonları tek yapıdır, kapıları ortaktır
      if (isMetro(first)) close.forEach(x => { if (isMetro(x.s) && plain(x.s.name) === plain(first.name) && !codes.includes(x.s.code)) codes.push(x.s.code) })
    }
    const pick = (own, found) => own === '-' ? '' : own || found
    rows.push({
      id: String(e.id), codes, number: pick(fix?.number, number), name: pick(fix?.name, useful ? name : ''), here, sure: !!fix,
      lift: false, // Yeraltı kapısının basamaksızlığı, taşındığı sokak merdiveni için geçerli değildir
      flat: t.wheelchair === 'yes' && !fix?.lat, alone: t.highway === 'elevator'
    })
  }
  const count = {}
  for (const r of list.filter(r => !r.id)) {
    const codes = r.codes.split(','), here = [+r.lat, +r.lon]
    count[codes[0]] = (count[codes[0]] ?? 0) + 1
    rows.push({ id: `E${codes[0]}-${count[codes[0]]}`, codes, number: r.number, name: r.name, here, sure: true, lift: false, flat: false })
  }

  // Asansör en yakın kapınındır. Sokak katına çıktığı yazılıysa 40 m, yazılı değilse 15 m içinde aranır
  for (const l of lifts) {
    const [d, door] = rows.reduce((best, r) => { const d = meters(l.at, r.here); return d < best[0] ? [d, r] : best }, [Infinity, null])
    if (door && d < (l.street ? 40 : 15)) door.lift = true
  }

  const mates = (a, b) => a !== b && a.number && a.number === b.number && a.codes.some(c => b.codes.includes(c))
  // Merdivenin yanındaki asansör ayrı kapı değildir
  const doors = rows.filter(a => {
    const twin = a.alone && !a.sure && rows.find(b => !b.alone && mates(a, b) && meters(a.here, b.here) < 60)
    if (twin) twin.lift = true
    return !twin
  })
  // Aynı istasyonda aynı numara birbirinden uzak iki yerde yazıyorsa biri yanlıştır, hangisi bilinmez
  for (const a of doors) for (const b of doors) if (!a.sure && mates(a, b) && meters(a.here, b.here) > 40) a.clash = true
  const reach = r => { // "1", "0" ya da ""
    const rule = r.codes.map(c => access.get(c)).find(Boolean)
    if (!rule || r.clash || rule.has('*') && r.codes.length > 1) return '' // ortak kapı öbür istasyonundur
    return rule.has('*') || rule.has(r.number) ? '0' : r.number ? '1' : ''
  }
  for (const r of doors) if (reach(r) === '0') { if (r.lift) console.log(`  asansör ile erişim bilgisi çelişiyor: ${r.codes[0]} ${r.number}`); r.lift = false }
  return doors.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })).map(r => [
    r.id, r.codes.join(','), r.clash ? '' : r.number, r.name, r.here[0].toFixed(6), r.here[1].toFixed(6), +r.lift, +r.flat, reach(r)
  ])
}

export function writeEntrances(elements, stops, day) {
  const rows = entranceRows(elements, stops)
  if (rows.length < 600) throw new Error('Giriş verisi eksik görünüyor: ' + rows.length)
  fs.writeFileSync(path.join(OUT, 'girisler.tsv'),
    `# OpenStreetMap katkıcıları (ODbL), Vikipedi (CC BY-SA 4.0), ${day}\n` + rows.map(r => r.join('\t')).join('\n') + '\n')
  return rows
}

/** Hat hat kapsam: istasyon, girişi bilinen, numarası bilinen. */
export function coverage(rows, patterns) {
  const lines = new Map()
  for (const r of patterns) if (r[1].startsWith('r')) {
    if (!lines.has(r[1])) lines.set(r[1], new Set())
    r[4].split(',').forEach(c => lines.get(r[1]).add(c))
  }
  return [...lines].map(([line, codes]) => {
    const list = [...codes]
    const own = c => rows.filter(r => r[1].split(',').includes(c))
    return [line.slice(1), list.length, list.filter(c => own(c).length).length, list.filter(c => own(c).some(r => r[2])).length,
      list.filter(c => own(c).length && own(c).every(r => r[2])).length]
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = f => fs.readFileSync(path.join(OUT, f), 'utf8').trim().split('\n').map(l => l.split('\t'))
  const stops = read('duraklar.tsv').map(r => ({ code: r[0], name: r[1], lat: +r[2], lon: +r[3], mode: r[4] }))
  let elements
  if (process.argv[2]) elements = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).elements
  else {
    const answer = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', body: 'data=' + encodeURIComponent(QUERY),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'istrota-veri-araci/1.0' }
    })
    if (!answer.ok) throw new Error('Overpass ' + answer.status)
    elements = (await answer.json()).elements
  }
  const rows = writeEntrances(elements, stops, new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }))
  console.log(rows.length + ' giriş yazıldı')
  console.log('hat\tistasyon\tgirişi bilinen\tnumaralı girişi olan\tbütün girişleri numaralı')
  coverage(rows, read('guzergahlar.tsv')).forEach(r => console.log(r.join('\t')))
}
