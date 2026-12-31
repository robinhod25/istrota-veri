// Raylı hatların resmî seferleri: hangi tren nereden nereye, saat kaçta gider?
//
// OSM çizgisinden kurulan güzergâhların üstüne uygulanır. Aynı peronda son durağı farklı trenler
// (Marmaray'da Halkalı ve Ataköy, T1'de Bağcılar ve Cevizlibağ) ayrı güzergâh olur.
//
// Kaynaklar (31.12.2026):
//  - TCDD Taşımacılık, istasyon istasyon hareket saatleri: tcddtasimacilik.gov.tr/marmaray/tr/neredennereye
//    (M11: gayrettepe_neredennereye, T6: sirkeci_neredennereye). Site her gün için tek liste verir.
//    Trenler bu listelerden tek tek kuruldu; sefer sayıları ve süreler sitenin genel bilgisiyle aynıdır:
//    Gebze-Halkalı 148 + 2 gece seferi, Pendik-Ataköy 139 sefer, 108 ve 63 dakika; T6 günde 83 sefer.
//    Site Halkalı'nın kendi kalkışını listelemez: Mustafa Kemal saatinden 3 dakika geri gidildi, 05.58 ve 23.28
//    basına verilen saatlerle aynıdır.
//  - Metro İstanbul, İBB açık servisi (GetDirectionById, GetTimeTable): M7'nin parçaları, T1'in kısa seferi, T3.
//  - İETT açık servisi (GetPlanlananSeferSaati): T2. Tünel (F2): iett.istanbul/icerik/tunel; sıklığı yayımlanmıyor.

/** TCDD hatlarının (Marmaray, M11, T6) saatleri bu dosyada elle yazılıdır. Siteyle en son karşılaştırıldığı gün. */
export const CHECKED = '2026-12-31'

const DAYS = ['I', 'C', 'P']
const minutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
const every = (from, to, step) => { const out = []; for (let t = minutes(from); t <= minutes(to); t += step) out.push(t); return out }

// Duraktan durağa dakika
const B1_WEST = [2, 2, 2, 2, 4, 3, 2, 2, 2, 2, 3, 3, 3, 2, 2, 2, 3, 2, 2, 2, 3, 2, 3, 2, 2, 3, 3, 4, 4, 3, 4, 2, 3, 2, 2, 3, 2, 3, 2, 3, 3, 3]
const B1_EAST = [3, 2, 3, 2, 3, 2, 3, 3, 2, 3, 2, 4, 3, 4, 4, 3, 2, 2, 2, 3, 2, 3, 2, 2, 2, 3, 2, 2, 2, 3, 3, 3, 2, 2, 2, 2, 3, 3, 3, 2, 2, 2]
const M11_WEST = [4, 5, 5, 3, 8, 6, 3, 5, 4, 6, 4, 4, 3, 4]
const M11_EAST = [4, 3, 4, 4, 6, 4, 5, 3, 6, 8, 3, 5, 5, 4]
const T6_WEST = [4, 3, 2, 2, 2, 2, 2]
const T6_EAST = [2, 2, 2, 4, 2, 3, 4]

/**
 * Son sütun kalkışlar. Tek saat yazılanlar sabahın ilk trenleridir: araçlar 06.00 dolayında uçtan değil
 * ara istasyonlardan da yola çıkar.
 */
const TCDD = [
  { line: 'rB1', ends: ['GEBZE', 'HALKALI'], steps: B1_WEST, dir: 'G', runs: [
    ['GEBZE', 'HALKALI', [...every('06:05', '22:50', 15), minutes('23:20')]],
    ['PENDIK', 'ATAKOY', every('06:09', '20:39', 15)],
    ['PENDIK', 'ZEYTINBURNU_FISEKHANE', every('20:54', '22:39', 15)],
    ['TUZLA', 'HALKALI', ['06:03']], ['PENDIK', 'HALKALI', ['06:02']], ['MALTEPE', 'HALKALI', ['06:02']],
    ['ERENKOY', 'HALKALI', ['06:00']], ['USKUDAR', 'HALKALI', ['05:59']], ['YENI_MAHALLE', 'HALKALI', ['06:02']],
    ['KARTAL', 'ATAKOY', ['06:00']], ['KUCUKYALI', 'ATAKOY', ['06:00']], ['SOGUTLUCESME', 'ATAKOY', ['06:00']], ['YENIKAPI', 'ATAKOY', ['05:59']]
  ] },
  { line: 'rB1', ends: ['HALKALI', 'GEBZE'], steps: B1_EAST, dir: 'D', runs: [
    ['HALKALI', 'GEBZE', [...every('05:58', '22:58', 15), minutes('23:28')]],
    ['ATAKOY', 'PENDIK', every('06:09', '21:54', 15)],
    ['ATAKOY', 'GEBZE', ['06:02']], ['YENIKAPI', 'GEBZE', ['06:00']], ['SOGUTLUCESME', 'GEBZE', ['06:00']],
    ['IDEALTEPE', 'GEBZE', ['06:00']], ['YUNUS', 'GEBZE', ['06:02']],
    ['ZEYTINBURNU_FISEKHANE', 'PENDIK', ['06:01']], ['USKUDAR', 'PENDIK', ['06:00']], ['SUADIYE', 'PENDIK', ['06:01']], ['CEVIZLI', 'PENDIK', ['06:00']]
  ] },
  { line: 'rM11', ends: ['GAYRETTEPE', 'HALKALI'], steps: M11_WEST, dir: 'D', runs: [
    ['GAYRETTEPE', 'HALKALI', every('05:58', '23:58', 15)],
    ['GOKTURK', 'HALKALI', ['06:00']], ['TASOLUK', 'HALKALI', ['06:07']], ['KAYASEHIR', 'HALKALI', ['06:06']]
  ] },
  { line: 'rM11', ends: ['HALKALI', 'GAYRETTEPE'], steps: M11_EAST, dir: 'G', runs: [
    ['HALKALI', 'GAYRETTEPE', every('06:03', '23:48', 15)],
    ['KAYASEHIR', 'GAYRETTEPE', ['06:01']], ['KARGO_TERMINALI', 'GAYRETTEPE', ['06:07']],
    ['GOKTURK', 'GAYRETTEPE', ['06:07']], ['KAGITHANE', 'GAYRETTEPE', ['06:05']]
  ] },
  { line: 'rT6', ends: ['SIRKECI', 'KAZLICESME'], steps: T6_WEST, dir: 'D', runs: [['SIRKECI', 'KAZLICESME', every('06:00', '23:05', 25)]] },
  { line: 'rT6', ends: ['KAZLICESME', 'SIRKECI'], steps: T6_EAST, dir: 'G', runs: [['KAZLICESME', 'SIRKECI', every('06:02', '22:42', 25)]] }
]

/** Teknik arıza ya da ek sefer yüzünden hattın bir bölümünde çalışan Metro İstanbul seferleri: [istasyon no, yön no, ilk durak, son durak, yön]. */
const METRO = {
  // Çağlayan-Mecidiyeköy arasında tren yok (7.12.2026'dan beri). Hat düzelince servis yönleri değişir, bölünme kendiliğinden kalkar
  rM7: { ref: 'M7', whole: [[160, 'MAHMUTBEY', /^Mahmutbey\s*->\s*Y[ıi]ld[ıi]z/i], [144, 'YILDIZ', /^Y[ıi]ld[ıi]z\s*->\s*Mahmutbey/i]], runs: [
    [160, 109, 'MAHMUTBEY', 'NURTEPE', 'G'], [149, 108, 'NURTEPE', 'MAHMUTBEY', 'D'], [149, 111, 'NURTEPE', 'CAGLAYAN', 'G'],
    [147, 110, 'CAGLAYAN', 'NURTEPE', 'D'], [146, 75, 'MECIDIYEKOY', 'YILDIZ', 'G'], [144, 74, 'YILDIZ', 'MECIDIYEKOY', 'D']
  ] },
  rT1: { ref: 'T1', runs: [[78, 27, 'EMINONU', 'CEVIZLIBAG_A_O_Y', 'G'], [64, 26, 'CEVIZLIBAG_A_O_Y', 'EMINONU', 'D']] }
}

// Ringin OSM'de son durakla ilk durak arasındaki kesimi ve servisin Damga Sokak için verdiği süre (İDO'dan 14 dakika)
const T3_LAST = 14
const T3_CLOSE = [[40.98901, 29.0206], [40.98909, 29.02067], [40.98959, 29.02135], [40.98978, 29.0216], [40.98984, 29.02172], [40.98998, 29.02212]]

/**
 * [net]: {patterns, times, lines}; güzergâhlar {id, line, dir, head, stops, offsets, points, index}, saatler [güzergâh, gün, biçim, metin].
 * [ask]: {directions(hat), table(istasyon, yön), iett(hat)}; saat listeleri gün başından dakika olarak {I, C, P}.
 * [nameOf]: durak kodundan ad.
 */
export async function applyOfficial(net, ask, nameOf, log = console.log) {
  const { patterns, times, lines } = net
  const code = (line, name) => `${line}-${name}`
  const drop = keep => { for (const list of [patterns, times]) for (let i = list.length - 1; i >= 0; i--) if (!keep(list[i])) list.splice(i, 1) }
  const forget = id => drop(r => !(Array.isArray(r) && r[0] === id))
  const put = (id, day, list) => {
    const sorted = [...new Set(list)].sort((a, b) => a - b)
    if (sorted.length) times.push([id, day, 'L', sorted.map((t, i) => i ? t - sorted[i - 1] : t).join(' ')])
  }
  const base = (line, a, b) => {
    const found = patterns.filter(p => p.line === line && p.stops[0] === code(line, a) && p.stops.at(-1) === code(line, b)).sort((x, y) => y.stops.length - x.stops.length)[0]
    if (!found) throw new Error(`Güzergâh yok: ${line} ${a} > ${b}`)
    return found
  }
  /** [whole] güzergâhının bir bölümü. */
  const part = (whole, a, b, id) => {
    const i = whole.stops.indexOf(code(whole.line, a)), j = whole.stops.indexOf(code(whole.line, b))
    if (i < 0 || j <= i) throw new Error(`Durak yok: ${whole.id} ${a} > ${b}`)
    const p = { ...whole, id, head: nameOf(whole.stops[j]), stops: whole.stops.slice(i, j + 1), offsets: whole.offsets.slice(i, j + 1).map(o => Math.round((o - whole.offsets[i]) * 10) / 10) }
    if (whole.points?.length) { p.points = whole.points.slice(whole.index[i], whole.index[j] + 1); p.index = whole.index.slice(i, j + 1).map(n => n - whole.index[i]) }
    return p
  }

  // TCDD hatları baştan kurulur
  const wholes = TCDD.map(t => ({ ...base(t.line, ...t.ends), dir: t.dir }))
  const own = new Set(TCDD.map(t => t.line))
  drop(r => !own.has(Array.isArray(r) ? r[0].split('|')[0] : r.line))
  const count = {}
  TCDD.forEach((t, k) => {
    const whole = wholes[k]
    if (whole.stops.length !== t.steps.length + 1) throw new Error(`${t.line}: ${whole.stops.length} durak, ${t.steps.length} süre`)
    whole.offsets = [0]; t.steps.forEach(s => whole.offsets.push(whole.offsets.at(-1) + s))
    t.runs.forEach(([a, b, list], n) => {
      count[t.line] = (count[t.line] ?? 2) + (n ? 1 : 0)
      const p = part(whole, a, b, n ? `${t.line}|${t.dir}${count[t.line]}` : `${t.line}|${t.dir}`)
      patterns.push(p)
      DAYS.forEach(day => put(p.id, day, list.map(x => typeof x === 'string' ? minutes(x) : x)))
    })
    lines.get(t.line).note = ''
  })

  // Metro İstanbul'un bölünmüş ve kısa seferleri
  for (const [line, m] of Object.entries(METRO)) {
    const directions = await ask.directions(m.ref)
    const known = m.runs.filter(r => directions.some(d => d.DirectionId === r[1]))
    const all = patterns.filter(p => p.line === line).sort((a, b) => b.stops.length - a.stops.length).slice(0, 2)
    const parts = new Set(patterns.filter(p => p.line === line && !all.includes(p)).map(p => p.id))
    drop(r => Array.isArray(r) ? !parts.has(r[0]) : !parts.has(r.id))
    const whole = (m.whole ?? []).map(([station, first, name]) => [station, first, directions.find(d => name.test(d.DirectionName.trim()))])
    if (whole.length && whole.every(w => w[2])) {
      log(`  ${m.ref} yeniden uçtan uca çalışıyor`)
      for (const [station, first, d] of whole) {
        const p = all.find(p => p.stops[0] === code(line, first)), table = await ask.table(station, d.DirectionId)
        forget(p.id); DAYS.forEach(day => put(p.id, day, table[day] ?? []))
      }
      lines.get(line).note = ''
      continue
    }
    // Bölünmüş hattın uçtan uca güzergâhı saatsiz kalır: haritada çizilir, tren önerilmez
    if (m.whole) all.forEach(p => forget(p.id))
    let n = 2
    for (const [station, direction, a, b, dir] of known) {
      const whole = all.find(p => p.stops.indexOf(code(line, a)) >= 0 && p.stops.indexOf(code(line, a)) < p.stops.indexOf(code(line, b)))
      const p = part(whole, a, b, `${line}|${dir}${++n}`), table = await ask.table(station, direction)
      if (!DAYS.some(d => table[d]?.length)) { log(`  Tarife boş: ${p.id}`); continue }
      patterns.push({ ...p, dir }); DAYS.forEach(d => put(p.id, d, table[d] ?? []))
    }
    lines.get(line).note = ''
  }

  // T3 saat yönünde dönen ring: Kadıköy İDO'dan kalkar, Damga Sokak'tan sonra yine oraya döner
  const ring = patterns.find(p => p.line === 'rT3'), tram = await ask.table(189, 23)
  if (ring && ring.stops[0] !== ring.stops.at(-1)) {
    const scale = T3_LAST / ring.offsets.at(-1)
    ring.offsets = [...ring.offsets.map(o => Math.round(o * scale * 10) / 10), T3_LAST + 1]
    ring.stops = [...ring.stops, ring.stops[0]]; ring.head = nameOf(ring.stops[0])
    if (ring.points?.length) { ring.points = [...ring.points, ...T3_CLOSE]; ring.index = [...ring.index, ring.points.length - 1] }
  }
  if (ring && DAYS.every(d => tram[d]?.length)) { forget(ring.id); DAYS.forEach(d => put(ring.id, d, tram[d])); lines.get('rT3').note = '' }

  // T2: İETT'de G yönü Taksim'den kalkar
  const old = await ask.iett('T2')
  for (const p of patterns.filter(p => p.line === 'rT2')) {
    const list = old[p.stops[0] === 'rT2-TAKSIM' ? 'G' : 'D']
    if (!list || !DAYS.every(d => list[d]?.length)) { log(`  T2 saatleri alınamadı: ${p.id}`); continue }
    forget(p.id); DAYS.forEach(d => put(p.id, d, list[d])); lines.get('rT2').note = ''
  }

  // Tünel: ilk ve son sefer resmî, 5 dakikalık aralık tahmindir
  for (const p of patterns.filter(p => p.line === 'rF2')) {
    forget(p.id); DAYS.forEach(d => times.push([p.id, d, 'F', `${minutes(d === 'P' ? '07:30' : '07:00')} ${minutes('22:45')} 5`]))
  }

  // B2: hızlı tren hattının yapımı yüzünden 19.6.2026'dan beri süresiz kapalı. Saati olmayan hat rotaya girmez
  for (const p of patterns.filter(p => p.line === 'rB2')) forget(p.id)
  if (lines.has('rB2')) lines.get('rB2').note = 'kapali: 19 Haziran 2026\'dan beri seferler süresiz durduruldu (Halkalı - Kapıkule hızlı tren hattının yapımı)'
}

const API = 'https://api.ibb.gov.tr/'
const METRO_API = API + 'MetroIstanbul/api/MetroMobile/V2/'
const AGENT = { 'User-Agent': 'istrota-veri-araci/1.0' }

/** Gelecek haftanın salısı, cumartesisi ve pazarı. */
export function sampleDays() {
  const now = new Date(), day = n => { const d = new Date(now); d.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7) + n); return d.toISOString().slice(0, 10) }
  return { I: day(1), C: day(5), P: day(6) }
}

/** Saatleri doğrudan servislerden soran [ask]. */
export function liveAsk() {
  const json = async (url, init) => {
    for (let i = 0; ; i++) try {
      const r = await fetch(url, { ...init, headers: { ...AGENT, ...init?.headers }, signal: AbortSignal.timeout(20000) })
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return await r.text()
    } catch (e) { if (i === 2) throw e }
  }
  let lines
  return {
    async directions(ref) {
      lines ??= JSON.parse(await json(METRO_API + 'GetLines')).Data
      const id = lines.find(l => l.Name.replace(/[^\w]/g, '') === ref).Id
      return JSON.parse(await json(METRO_API + 'GetDirectionById/' + id)).Data
    },
    /** Saatler takvim gününe yazılıdır: cumartesi listesindeki 00.30, cumayı cumartesiye bağlayan gecedir. */
    async table(station, direction) {
      const out = {}
      for (const [day, date] of Object.entries(sampleDays())) {
        const hours = await Promise.all([...Array(24).keys()].map(async h => {
          const body = JSON.stringify({ BoardingStationId: station, DirectionId: direction, DateTime: `${date}T${String(h).padStart(2, '0')}:00:00` })
          const data = JSON.parse(await json(METRO_API + 'GetTimeTable', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })).Data ?? []
          return (data[0]?.TimeInfos?.Times ?? []).map(minutes).filter(m => Math.floor(m / 60) === h)
        }))
        out[day] = hours.flat()
      }
      return out
    },
    async iett(line) {
      const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetPlanlananSeferSaati_json xmlns="http://tempuri.org/"><HatKodu>${line}</HatKodu></GetPlanlananSeferSaati_json></soap:Body></soap:Envelope>`
      const text = await json(API + 'iett/UlasimAnaVeri/PlanlananSeferSaati.asmx', { method: 'POST', body, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"http://tempuri.org/GetPlanlananSeferSaati_json"' } })
      const out = {}
      for (const r of JSON.parse(text.match(/_jsonResult>([\s\S]*?)<\//)?.[1] ?? '[]')) ((out[r.SYON] ??= {})[r.SGUNTIPI] ??= []).push(minutes(r.DT))
      return out
    }
  }
}
