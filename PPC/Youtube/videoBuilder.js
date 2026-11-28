// Video builder for the auto engine — ffmpeg only, no GD. Ported from the
// proven dry-run (previewOne). Builds a vertical Short (1080x1920) or a 16:9
// evening round-up (1920x1080) from active listings, plus a watermarked thumb.
//
// PRIVACY: only ever draws listing type / BHK / rent / area-city and the OFFICE
// number. Never owner name, personal phone, door number, address or coordinates.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const FONT  = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const FONTB = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

function sh(cmd, args) {
  return new Promise((res, rej) => {
    execFile(cmd, args, { maxBuffer: 1 << 26 }, (e, so, se) =>
      e ? rej(new Error((se || so || e.message).split('\n').slice(-4).join(' '))) : res(so));
  });
}
const ff = (args) => sh('nice', ['-n', '10', 'ffmpeg', '-y', '-threads', '2', ...args]);

const str = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const ok  = (v) => { const s = str(v).toLowerCase(); return s && s !== 'undefined' && s !== 'null'; };
const cut = (s, n) => { s = str(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function mkWork() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ytauto-')); }

function dt(file, { size, color = 'white', x, y, bold = false, shadow = true }) {
  return `drawtext=fontfile=${bold ? FONTB : FONT}:textfile=${file}:fontsize=${size}:fontcolor=${color}`
    + `:x=${x}:y=${y}` + (shadow ? ':shadowcolor=black@0.65:shadowx=2:shadowy=2' : '');
}
function watermark(site) {
  const w = (x, y) => `drawtext=fontfile=${FONT}:text=${site}:fontsize=30:fontcolor=white@0.42:x=${x}:y=${y}`;
  return [w(40, 140), w(360, 470), w(120, 800)].join(',');
}

// privacy-safe display fields for one rental listing
function lines(p) {
  return {
    id:    '#' + (p.rentId != null ? p.rentId : ''),
    title: cut([ok(p.bedrooms) ? p.bedrooms : '', ok(p.propertyType) ? p.propertyType : (ok(p.propertyMode) ? p.propertyMode : 'Property')].filter(Boolean).join(' '), 34),
    tag:   cut('For ' + (ok(p.rentType) ? p.rentType : 'Rent'), 30),
    rent:  p.callForRent ? 'Call for Rent'
            : (Number(p.rentalAmount) > 0 ? 'Rs ' + Number(p.rentalAmount).toLocaleString('en-IN') + '/mo' : 'Price on request'),
    loc:   cut([p.area, p.city, p.district].filter(ok).slice(0, 2).join(', '), 34) || 'Puducherry',
    extra: cut([ok(p.furnished) ? p.furnished : '', ok(p.totalArea) ? (p.totalArea + ' ' + (ok(p.areaUnit) ? p.areaUnit : 'sqft')) : ''].filter(Boolean).slice(0, 2).join('  ·  '), 34),
  };
}

// writes each text into its own file so ffmpeg needs no escaping
function tf(work, text) {
  const p = path.join(work, 't' + crypto.randomBytes(4).toString('hex') + '.txt');
  fs.writeFileSync(p, str(text)); return p;
}

// ── one vertical card (1080x1920) ──
async function cardV(work, photo, p, n, total, out, o) {
  const L = lines(p);
  const f = {
    site: tf(work, o.site), hdr: tf(work, n + ' / ' + total), id: tf(work, L.id),
    title: tf(work, L.title), tag: tf(work, L.tag), rent: tf(work, L.rent),
    loc: tf(work, L.loc), extra: L.extra ? tf(work, L.extra) : null, office: tf(work, 'Call: ' + o.office),
  };
  const hex = o.color.replace('0x', '#');
  const draws = [
    dt(f.site, { size: 34, x: 185, y: 48, bold: true }),
    dt(f.hdr, { size: 34, x: 'w-text_w-40', y: 48, bold: true }),
    dt(f.id, { size: 30, color: hex, x: 'w-text_w-44', y: 150, bold: true }),
    dt(f.title, { size: 54, x: 70, y: 1500, bold: true }),
    dt(f.tag, { size: 34, color: '#C8F7D8', x: 72, y: 1566 }),
    dt(f.rent, { size: 46, color: '#FFE08A', x: 70, y: 1624, bold: true }),
    dt(f.loc, { size: 38, x: 70, y: 1690 }),
  ];
  if (f.extra) draws.push(dt(f.extra, { size: 32, color: '#DDDDDD', x: 72, y: 1746 }));
  draws.push(dt(f.office, { size: 36, x: 70, y: 1804, bold: true }));
  const graph = [
    '[0:v]split=2[a][b]',
    '[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=12,scale=1080:1920,eq=brightness=-0.24:saturation=0.75[bg]',
    `[b]scale=900:1090:force_original_aspect_ratio=decrease,${watermark(o.site)},pad=iw+20:ih+20:10:10:white[fg]`,
    '[1:v]scale=130:130[lg]',
    '[bg]drawbox=x=0:y=0:w=1080:h=120:color=black@0.40:t=fill,drawbox=x=40:y=1470:w=1000:h=380:color=black@0.46:t=fill[bgx]',
    '[bgx][fg]overlay=x=(W-w)/2:y=215+(1110-h)/2[v1]',
    '[v1][lg]overlay=x=40:y=28[v2]',
    `[v2]${draws.join(',')},fade=t=in:st=0:d=0.4,fade=t=out:st=${(o.T - 0.4).toFixed(2)}:d=0.4,format=yuv420p,setsar=1[v]`,
  ].join(';');
  await ff(['-loop', '1', '-i', photo, '-i', o.logo, '-f', 'lavfi', '-t', String(o.T), '-i', 'anullsrc=r=44100:cl=stereo',
    '-filter_complex', graph, '-map', '[v]', '-map', '2:a', '-t', String(o.T), '-r', '25',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
}

// ── vertical closing card ──
async function ctaV(work, out, o) {
  const f = { big: tf(work, o.ctaText || 'Find your next home'), site: tf(work, o.site), office: tf(work, 'Call ' + o.office) };
  const draws = [
    dt(f.big, { size: 64, x: '(w-text_w)/2', y: 760, bold: true }),
    dt(f.site, { size: 52, x: '(w-text_w)/2', y: 860, bold: true }),
    dt(f.office, { size: 44, x: '(w-text_w)/2', y: 950 }),
  ].join(',');
  const graph = ['[1:v]scale=320:320[lg]', '[0:v][lg]overlay=x=(W-w)/2:y=380[v1]',
    `[v1]${draws},fade=t=in:st=0:d=0.4,format=yuv420p,setsar=1[v]`].join(';');
  await ff(['-f', 'lavfi', '-t', String(o.TCTA), '-i', `color=c=${o.color}:s=1080x1920:r=25`,
    '-loop', '1', '-i', o.logo, '-f', 'lavfi', '-t', String(o.TCTA), '-i', 'anullsrc=r=44100:cl=stereo',
    '-filter_complex', graph, '-map', '[v]', '-map', '2:a', '-t', String(o.TCTA), '-r', '25',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
}

async function thumbV(photo, out, o) {
  const graph = `scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(720-iw)/2:(1280-ih)/2:black,${watermark(o.site)}`;
  await ff(['-i', photo, '-frames:v', '1', '-vf', graph, '-q:v', '3', out]);
}

async function concat(clips, out) {
  const list = path.join(path.dirname(out), 'list_' + crypto.randomBytes(3).toString('hex') + '.txt');
  fs.writeFileSync(list, clips.map((c) => "file '" + c + "'").join('\n'));
  await sh('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
}

/**
 * Build a vertical Short. items = [{ p: listingDoc, ph: absolutePhotoPath }].
 * opts: { office, color, logo, site, outDir }. Returns { mp4, thumb, rentIds }.
 */
async function buildShort(items, opts = {}) {
  const o = {
    office: opts.office || '+91 81227 14364', color: opts.color || '0x16A34A',
    logo: opts.logo || '/var/www/rentpondy.com/site/process/logo512.png',
    site: opts.site || 'rentpondy.com', T: 5.0, TCTA: 4.0, ctaText: opts.ctaText,
  };
  if (!items || items.length < 2) throw new Error('need at least 2 listings');
  const work = mkWork();
  const clips = [];
  for (let i = 0; i < items.length; i++) {
    const out = path.join(work, 'c' + i + '.mp4');
    await cardV(work, items[i].ph, items[i].p, i + 1, items.length, out, o);
    clips.push(out);
  }
  const cta = path.join(work, 'cta.mp4'); await ctaV(work, cta, o); clips.push(cta);
  const outDir = opts.outDir || work;
  fs.mkdirSync(outDir, { recursive: true });
  const id = crypto.randomBytes(5).toString('hex');
  const mp4 = path.join(outDir, 'short_' + id + '.mp4');
  const thumb = path.join(outDir, 'short_' + id + '.jpg');
  await concat(clips, mp4);
  await thumbV(items[0].ph, thumb, o);
  try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {}
  return { mp4, thumb, rentIds: items.map((x) => x.p.rentId) };
}

module.exports = { buildShort, lines, FONT, FONTB };
