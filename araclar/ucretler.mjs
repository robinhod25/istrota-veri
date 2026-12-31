// Ücret tablosu: assets/veri/ucretler.tsv
//
// Kaynak: İBB Toplu Ulaşım Hizmetleri Müdürlüğü'nün PDF tarifeleri (tuhim.ibb.gov.tr/ucret-tarifeler).
// Yeni tarife yayımlanınca PDF okunur, bütün satırlar bulunur ve makul çıkarsa tablo kendiliğinden değişir.
// Bir satır bile bulunamazsa eski tablo korunur ve uyarı yazılır: yarım tablo yayımlanmaz.
// PDF'i metne çevirmek için pdftotext gerekir (poppler-utils).
//
// Kolonlar: tür, anahtar, tam, öğrenci, öğretmen ve 60 yaş (kuruş). Tek tutarlı satırlarda yalnız üçüncü kolon dolu.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = 'https://tuhim.ibb.gov.tr'
const ascii = s => s.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i')
const kurus = s => Math.round(parseFloat(s.replace(/\./g, '').replace(',', '.')) * 100)
const numbers = line => [...line.matchAll(/\d{1,3}(?:\.\d{3})*,\d{2}/g)].map(m => kurus(m[0]))

/** [istanbulkart], [minibus], [taksi]: PDF'lerin metni. Eksik satırda hata verir. */
export function parseFares({ istanbulkart, minibus, taksi }) {
  const text = istanbulkart.replace(/[–—]/g, '-'), lines = text.split(/\r?\n/), rows = []
  const from = (a, b) => { const i = lines.findIndex(l => a.test(ascii(l))); if (i < 0) throw new Error('bölüm yok: ' + a)
    const j = lines.findIndex((l, k) => k > i && b.test(ascii(l))); return lines.slice(i, j < 0 ? undefined : j) }
  const pick = (part, test, count = 3) => { const l = part.find(l => test.test(ascii(l)) && numbers(l).length >= count); if (!l) throw new Error('satır yok: ' + test); return numbers(l).slice(0, count) }
  const put = (kind, key, values) => rows.push([kind, key, ...values])

  const day = /(\d{2})\.(\d{2})\.(20\d{2})\s+tarihinden/.exec(ascii(text)); if (!day) throw new Error('geçerlilik tarihi yok')
  rows.push(['tarih', `${day[3]}-${day[2]}-${day[1]}`])

  const first = from(/^\s*1\. iett/, /^\s*2\. ido/)
  ;[/^\s*ilk binis/, /^\s*1\. ?aktarma/, /^\s*2\. ?aktarma/, /^\s*3\. ?aktarma/].forEach((t, i) => put('aktarma', i, pick(first, t)))
  const suburb = from(/sirkeci- ?kazlicesme yuzeysel/, /^\s*11\. /)
  ;[/^\s*ilk binis/, /^\s*1\. ?aktarma/, /^\s*2\. ?aktarma/, /^\s*3\. ?aktarma/].forEach((t, i) => put('banliyo', i, pick(suburb, t)))

  const steps = (kind, part, test) => {
    const found = part.filter(l => test.test(l) && numbers(l).length >= 3).map(l => [+test.exec(l)[2] || +test.exec(l)[1], numbers(l).slice(0, 3)])
    if (found.length < 5) throw new Error('basamaklar eksik: ' + kind)
    found.forEach(([to, v], i) => put(kind, i === found.length - 1 ? 99 : to, v))
  }
  steps('metrobus', from(/^\s*9\. metrobus/, /^\s*10\. tcdd/), /^\s*(\d{1,2})(?:-(\d{1,2})\+?)?\s{3,}/)
  steps('m11', from(/^\s*a\. halkali/, /^\s*b\. halkali/), /^\s*(\d{1,2})-(\d{1,2}) .STASYON/)
  steps('marmaray', from(/^\s*b\. halkali/, /^\s*c\. sirkeci/), /^\s*(\d{1,2})-(\d{1,2}) .STASYON/)

  const sea = from(/^\s*3\. sehir ?i?c?i? vapurlari|^\s*3\. sehir/, /^\s*4\. aktarma/)
  for (const [test, ...keys] of [
    [/uskudar-eminonu/, 'uskudar-eminonu'], [/ortakoy-uskudar/, 'ortakoy-uskudar'], [/kabatas-uskudar/, 'kabatas-uskudar'], [/ortakoy-kadikoy/, 'ortakoy-kadikoy'],
    [/uskudar-kadikoy/, 'uskudar-kadikoy'], [/kadikoy-kabatas/, 'kadikoy-kabatas'], [/kadikoy-eminonu/, 'kadikoy-eminonu'], [/kadikoy-karakoy/, 'kadikoy-karakoy'],
    [/kadikoy-besiktas/, 'kadikoy-besiktas'], [/besiktas-uskudar/, 'besiktas-uskudar'], [/anadolu h.*asiyan/, 'anadolu hisari-kucuksu', 'anadolu hisari-asiyan', 'kucuksu-asiyan'],
    [/istinye ?- ?cubuklu/, 'istinye-cubuklu'], [/beykoz ?- ?yenikoy/, 'beykoz-yenikoy'], [/karakoy-bostanci/, 'karakoy-bostanci'], [/asiyan-uskudar/, 'asiyan-uskudar'],
    [/beykoz-sariyer/, 'beykoz-sariyer'], [/cengelkoy-kabatas/, '*cengelkoy'], [/bostanci-moda/, '*ugramali']
  ]) { const v = pick(sea, test); keys.forEach(k => put('vapur', k, v)) }
  const harem = from(/^\s*2\. ido/, /^\s*3\. sehir/)
  put('vapur', 'sirkeci-harem', [pick(harem, /yolcu \(tam\)/, 1)[0], pick(harem, /yolcu \(ogrenci\)/, 1)[0], pick(harem, /yolcu \(sosyal/, 1)[0]])
  const onward = from(/^\s*4\. aktarma/, /^\s*5\. adalar/)
  ;[/^\s*1\. ?aktarma/, /^\s*2\. ?aktarma/, /^\s*3\. ?aktarma/].forEach((t, i) => put('vapuraktarma', i + 1, pick(onward, t)))
  put('vapur', '*adalar', pick(from(/^\s*5\. adalar/, /^\s*6\. ido/), /^\s*ilk binis/))

  // Normal tarife dışı otobüslerde "2 bilet": hat hat yazılı, hepsinde aynı tutar
  const base = rows.find(r => r[0] === 'aktarma').slice(2), twice = from(/^\s*13\. normal/, /^$a/).map(numbers).find(v => v.length >= 3 && v[0] === base[0] * 2 && v[1] > base[1] * 1.5 && v[2] > base[2] * 1.5)
  if (!twice) throw new Error('iki biletli hat ücreti yok'); put('cift', '', twice.slice(0, 3))

  const passes = from(/^\s*7\. sinirli/, /^\s*8\. mavi/).filter(l => /gecislik bilet/.test(ascii(l)) && numbers(l).length === 1).map(l => numbers(l)[0])
  if (passes.length !== 12) throw new Error('sınırlı bilet fiyatları eksik: ' + passes.length)
  passes.forEach((v, i) => put('bilet', i + 1, [v]))

  const van = minibus.replace(/[–—]/g, '-').split(/\r?\n/)
  for (const to of [4, 7, 11, 15, 20]) { const l = van.find(l => new RegExp(`^\\s*\\d+ ?- ?${to} KM`).test(l)); if (!l) throw new Error('minibüs basamağı yok: ' + to); put('minibus', to, [numbers(l)[0]]) }
  const extra = /(\d+,\d{2}) TL\)/.exec(van.find(l => /20 Km/i.test(l) && /TL\)/.test(l)) ?? ''); if (!extra) throw new Error('minibüs km farkı yok')
  put('minibus', 'km', [kurus(extra[1])])

  // İlk tablo sarı taksidir
  const cab = taksi.split(/\r?\n/), open = cab.findIndex(l => /TL\/KM/.test(l)), least = cab.find(l => /NIMUM .CRET/i.test(ascii(l).toUpperCase()))
  const near = cab.slice(open - 3, open + 5), start = near.find(l => /^\s*\d+,\d{2} TL\s/.test(l) && !/KM/.test(l)) ?? ''
  put('taksi', 'acilis', [numbers(start)[0]])
  put('taksi', 'km', [kurus(/(\d+,\d{2}) TL\/KM/.exec(near.join('\n'))[1])]); put('taksi', 'enaz', [numbers(least)[0]])
  return rows
}

/** Eski tabloyla aynı satırlar var mı, artışlar akla yatkın mı? */
export function sensible(fresh, old) {
  const key = r => r[0] + '|' + r[1], was = new Map(old.map(r => [key(r), r]))
  for (const r of old) if (r[0] !== 'tarih' && !fresh.some(x => key(x) === key(r))) return 'eksik satır: ' + key(r)
  for (const r of fresh) { const o = was.get(key(r)); if (r[0] === 'tarih') continue
    for (let i = 2; i < r.length; i++) if (!(r[i] > 0) || o && (r[i] < o[i] * 0.6 || r[i] > o[i] * 2.5)) return `şüpheli tutar: ${key(r)} ${o?.[i]} > ${r[i]}` }
  return ''
}

export const readFares = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l && l[0] !== '#').map(l => l.split('\t').map((c, i) => i > 1 ? +c : c)) : []
const HEAD = '# Ücretler, kuruş: tür, anahtar, tam, öğrenci, öğretmen ve 60 yaş. Kaynak: İBB Toplu Ulaşım Ücret Tarifeleri (tuhim.ibb.gov.tr). araclar/ucretler.mjs yazar.\n'
const text = rows => HEAD + rows.map(r => r.join('\t')).join('\n') + '\n'

/**
 * PDF'ten hat hat çözülemeyen ücretler (dolmuş, havalimanı otobüsü): elle-ucretler.tsv. Dosya eski tarifeden kalmışsa
 * tutarlar tam bilet kadar artmış sayılır ve elle bakılması için uyarı yazılır.
 */
function byHand(fresh, problems) {
  const list = readFares(path.join(path.dirname(fileURLToPath(import.meta.url)), 'elle-ucretler.tsv')), base = list.find(r => r[0] === 'tarife'), rows = list.filter(r => r !== base)
  if (base[1] === fresh[0][1]) return rows
  problems.push(`Yeni tarife var (${fresh[0][1]}): araclar/elle-ucretler.tsv içindeki dolmuş ve havalimanı otobüsü ücretleri elle güncellenmeli, şimdilik oranla artırıldı`)
  const rate = fresh.find(r => r[0] === 'aktarma')[2] / base[2]
  return rows.map(([kind, key, full]) => [kind, key, Math.round(full * rate / 100) * 100])
}

/** Tabloyu gerekiyorsa yeniler. Döndürdüğü: ["ucret", "", açıklama] satırları. */
export async function updateFares(folder, agent, problems) {
  const file = path.join(folder, 'ucretler.tsv'), old = readFares(file)
  const load = async url => { const r = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()) }
  const page = (await load(ROOT + '/ucret-tarifeler/')).toString('utf8')
  const links = [...page.matchAll(/href="([^"]*\/media\/[^"]*\.pdf)"/gi)].map(m => m[1])
  const read = async test => {
    const link = links.find(l => test.test(ascii(decodeURI(l)))); if (!link) throw new Error('PDF bulunamadı: ' + test)
    const pdf = path.join(os.tmpdir(), `ucret-${process.pid}.pdf`); fs.writeFileSync(pdf, await load(new URL(encodeURI(decodeURI(link)), ROOT).href))
    try { return execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-']).toString('utf8') } finally { fs.rmSync(pdf, { force: true }) }
  }
  const fresh = parseFares({ istanbulkart: await read(/istanbulkart\.pdf$/), minibus: await read(/minib.*tarifesi\.pdf$/), taksi: await read(/taksi-tasima.*tarifesi\.pdf$/) })
  const all = [...fresh, ...byHand(fresh, problems)]
  const bad = sensible(all, old); if (bad) { problems.push('Yeni ücret tablosu elle bakılmalı, eskisi korundu: ' + bad); return [] }
  const value = r => r.join('|'), changed = all.filter(r => !old.some(o => value(o) === value(r)))
  if (!changed.length && old.length) return []
  fs.writeFileSync(file, text(all))
  if (!old.length) return []
  const a = old.find(r => r[0] === 'aktarma' && r[1] === '0'), b = all.find(r => r[0] === 'aktarma' && String(r[1]) === '0'), tl = k => (k / 100).toFixed(2).replace('.', ',')
  return [['ucret', '', a[2] !== b[2] ? `Tam İstanbulkart ücreti ${tl(a[2])} TL yerine ${tl(b[2])} TL oldu, bütün ücretler yenilendi` : `${changed.length} ücret yenilendi`]]
}

