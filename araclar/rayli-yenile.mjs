// Yalnız raylı hatların saatlerini ve kısa seferlerini yeniler; otobüs, durak ve yer verisine dokunmaz.
// Kullanım (proje klasöründe): node araclar/rayli-yenile.mjs
import fs from 'node:fs'
import path from 'node:path'
import { applyOfficial, liveAsk } from './resmi-seferler.mjs'

const OUT = ['assets/veri', 'app/src/main/assets/veri'].find(f => fs.existsSync(f))
const read = n => fs.readFileSync(path.join(OUT, n), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
const save = (n, rows) => fs.writeFileSync(path.join(OUT, n), rows.map(r => r.join('\t')).join('\n') + '\n')
const isRail = id => /^r[A-Z]/.test(id)

function decode(text) {
  const out = []; let i = 0, la = 0, lo = 0
  const take = () => { let s = 0, r = 0, b; do { b = text.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5 } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1 }
  while (i < text.length) { la += take(); lo += take(); out.push([la / 1e5, lo / 1e5]) }
  return out
}
function encode(points) {
  let out = '', la = 0, lo = 0
  const put = v => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5 } out += String.fromCharCode(v + 63) }
  for (const p of points) { const [x, y] = p.map(v => Math.round(v * 1e5)); put(x - la); put(y - lo); la = x; lo = y }
  return out
}

const names = new Map(read('duraklar.tsv').map(r => [r[0], r[1]]))
const lineRows = read('hatlar.tsv'), patternRows = read('guzergahlar.tsv'), timeRows = read('tarife.tsv')
const lines = new Map(lineRows.map(r => [r[0], { row: r, get note() { return r[7] ?? '' }, set note(v) { r[7] = v } }]))
const patterns = patternRows.filter(r => isRail(r[0])).map(r => ({
  id: r[0], line: r[1], dir: r[2], head: r[3], stops: r[4].split(','), offsets: r[5].split(',').map(Number),
  points: r[6] ? decode(r[6]) : [], index: r[7] ? r[7].split(',').map(Number) : []
}))
const times = timeRows.filter(r => isRail(r[0]))
const before = new Map(); for (const r of times) before.set(r[0].split('|')[0], (before.get(r[0].split('|')[0]) ?? '') + r.slice(1).join())

// Eski dosyalarda hafta sonunun 00.00 seferleri bir gün geç yazılmıştı: cumartesi listesindeki gece yarısı cuma gecesidir
for (const r of times) if (lines.get(r[0].split('|')[0]).row[5] === 'Metro İstanbul' && r[2] === 'L') {
  let t = 0; const list = r[3].split(' ').map((d, i) => t = i ? t + +d : +d).map(m => m >= 1440 ? m - 1440 : m)
  r[3] = [...new Set(list)].sort((a, b) => a - b).map((m, i, a) => i ? m - a[i - 1] : m).join(' ')
}
await applyOfficial({ patterns, times, lines }, liveAsk(), c => names.get(c))

const after = new Map(); for (const r of times) after.set(r[0].split('|')[0], (after.get(r[0].split('|')[0]) ?? '') + r.slice(1).join())
const changed = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k))
const order = [...new Set(patternRows.filter(r => isRail(r[0])).map(r => r[1]))]
patterns.sort((a, b) => order.indexOf(a.line) - order.indexOf(b.line))
times.sort((a, b) => order.indexOf(a[0].split('|')[0]) - order.indexOf(b[0].split('|')[0]))
// Raylı satırlar dosyadaki eski yerlerinde kalır
const merge = (all, fresh) => { const at = all.findIndex(r => isRail(r[0])), rest = all.filter(r => !isRail(r[0])); rest.splice(at, 0, ...fresh); return rest }
save('hatlar.tsv', lineRows)
save('guzergahlar.tsv', merge(patternRows, patterns.map(p => [p.id, p.line, p.dir, p.head, p.stops.join(','), p.offsets.join(','), encode(p.points), p.points.length ? p.index.join(',') : ''])))
save('tarife.tsv', merge(timeRows, times))

const now = new Date(), today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
const version = JSON.parse(fs.readFileSync(path.join(OUT, 'surum.json'), 'utf8'))
const news = changed.map(k => [today, 'tarife', k, k === 'rB2' ? 'B2 seferleri durduruldu: saatleri kaldırıldı' : `${lines.get(k).row[2]} sefer saatleri yenilendi`])
const log = read('degisiklikler.tsv').filter(r => !news.some(n => n.every((c, i) => c === r[i])))
save('degisiklikler.tsv', [...news, ...log].slice(0, 400))
fs.writeFileSync(path.join(OUT, 'surum.json'), JSON.stringify({ ...version, tarih: today, paket: now.toISOString().slice(0, 16), guzergahlar: read('guzergahlar.tsv').length }, null, 1))
console.log('Saati değişen hatlar:', changed.map(k => k.slice(1)).join(' '))
