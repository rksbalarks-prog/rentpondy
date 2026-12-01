// WhatsApp > Register — "Upload photos" for a listing made on WhatsApp.
//
//   GET  /wa-photos/<ref>        the page (public: https://rentpondy.com/PPC/PPC/wa-photos/<ref>)
//   POST /wa-photos/<ref>        one photo (multipart field "photo")
//   POST /wa-photos/<ref>/done   "Finished" -> WhatsApp confirmation (+ Pay now if not live)
//
// WHY THIS PAGE: photos picked INSIDE the WhatsApp form arrive as Meta media ids
// only; SmartGrowth holds the account token and exposes no way to download them
// (checked 1 Dec 2026). So, like PM's bot, the owner gets a link and uploads the
// photos here instead.
//
// Each photo is stored exactly like the app stores listing photos: a file in
// uploads/ named <ms>-<random>.<ext>, and "uploads/<file>" pushed onto
// AddModel.photos — capped at the app's 15. The ref (sg_register.photoRef) is
// random and opens ONE listing only; nothing in the URL picks the listing.
// The page shrinks each photo in the phone's browser first (≤1600 px JPEG), so
// an upload on mobile data is a few hundred KB, not 5 MB.
//
// Layout (owner, 1 Dec 2026): two fixed buttons — "Add photos" and "Finished" —
// whose labels never change; progress shows on a status line and on each tile.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { SgRegister } = require('../models');

const router = express.Router();

const MAX_PHOTOS = 15;
const MAX_BYTES = 10 * 1024 * 1024;
const LINK_DAYS = 30;
const UPLOAD_DIR = path.resolve(__dirname, '../../uploads');   // the app's own uploads/
const PUBLIC_BASE = 'https://rentpondy.com/PPC/PPC';
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** jpg / png / webp by the file's own first bytes — never by its name. */
function imageExt(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return '';
}

/** The registration + listing a ref opens, or { error }. */
async function openRef(raw) {
  const ref = String(raw || '').toLowerCase().replace(/[^a-f0-9]/g, '');
  if (ref.length !== 32) return { error: 'Link not found' };
  const reg = await SgRegister.findOne({ photoRef: ref, intent: 'owner' }).lean();
  if (!reg || !reg.rentId) return { error: 'Link not found' };
  if (Date.now() - new Date(reg.updatedAt || reg.createdAt).getTime() > LINK_DAYS * 86400000) return { error: 'Link expired' };
  const AddModel = require('../../AddModel');
  const listing = await AddModel.findOne({ rentId: Number(reg.rentId) }).select('rentId photos propertyType area').lean();
  if (!listing) return { error: 'Property not found' };
  return { ref, reg, listing, AddModel };
}

function shell(title, inner) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + ' — Rent Pondy</title>' +
    '<style>*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f8;color:#1d2733;padding:20px}' +
    '.c{background:#fff;border-radius:16px;box-shadow:0 6px 24px rgba(0,0,0,.08);padding:22px 18px;max-width:440px;margin:0 auto}' +
    'h1{font-size:20px;margin:0 0 4px}p{margin:6px 0;color:#4a5866;line-height:1.45}.s{font-size:12px;color:#8593a0}.n{font-weight:600;color:#1d2733}' +
    '.btns{display:flex;gap:10px;margin:16px 0 6px}' +
    '.b{flex:1;border:0;border-radius:12px;padding:15px 10px;font-size:16px;font-weight:600;cursor:pointer;font-family:inherit}' +
    '.b.add{background:#2e7d32;color:#fff}.b.fin{background:#fff;color:#2e7d32;border:2px solid #2e7d32}' +
    '.b:disabled{opacity:.45;cursor:default}input[type=file]{display:none}' +
    '.st{min-height:22px;font-size:14px;font-weight:600;color:#2e7d32;margin:8px 0 2px}.st.bad{color:#c62828}' +
    '.g{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}' +
    '.t{position:relative;aspect-ratio:1;border-radius:10px;overflow:hidden;background:#e8ecef}.t img{width:100%;height:100%;object-fit:cover;display:block}' +
    '.t span{position:absolute;left:0;right:0;bottom:0;font-size:11px;padding:3px;text-align:center;color:#fff;background:rgba(0,0,0,.55)}' +
    '.t.ok span{background:rgba(46,125,50,.85)}.t.bad span{background:rgba(198,40,40,.9)}' +
    '.done{text-align:center;padding:10px 0}.done .big{font-size:44px;margin:4px 0}.hide{display:none}' +
    '</style></head><body><div class="c">' + inner + '</div></body></html>';
}

router.get('/wa-photos/:ref', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const o = await openRef(req.params.ref);
    if (o.error) {
      return res.status(404).type('html').send(shell(o.error, '<h1>' + esc(o.error) + '</h1>' +
        '<p>Type <b>photos</b> in the Rent Pondy WhatsApp chat to get a fresh link.</p>'));
    }
    const photos = Array.isArray(o.listing.photos) ? o.listing.photos : [];
    const have = photos.length;
    const what = [o.listing.propertyType, o.listing.area].filter((x) => x && x !== '-').join(' · ');
    const thumbs = photos.map((p) => '<div class="t ok"><img loading="lazy" src="' + esc(PUBLIC_BASE + '/' + String(p).replace(/^\/+/, '')) + '" alt=""><span>Added</span></div>').join('');

    res.type('html').send(shell('Add photos',
      '<div id="up">' +
      '<h1>📷 Add photos</h1>' +
      '<p>Property ID <span class="n">' + esc(o.listing.rentId) + '</span>' + (what ? ' — ' + esc(what) : '') + '</p>' +
      '<p class="s"><span id="cnt">' + have + '</span> of ' + MAX_PHOTOS + ' photos added</p>' +
      '<div class="btns"><button class="b add" id="add" type="button">📷 Add photos</button>' +
      '<button class="b fin" id="fin" type="button">✅ Finished</button></div>' +
      '<input id="f" type="file" accept="image/*" multiple>' +
      '<div class="st" id="st"></div>' +
      '<p class="s">Clear, bright photos of each room get more tenant calls. Add as many as you like (up to ' + MAX_PHOTOS + '), then tap <b>Finished</b>.</p>' +
      '<div class="g" id="g">' + thumbs + '</div>' +
      '</div>' +
      '<div id="dn" class="done hide"><div class="big">✅</div><h1 id="dt"></h1>' +
      '<p>We have sent you a message on WhatsApp. You can close this page now.</p>' +
      '<p class="s"><a href="" id="more">Add more photos</a></p></div>' +
      '<script>' +
      // Post back to the page's own public address (nginx adds a /PPC the app never sees).
      'var have=' + have + ',MAX=' + MAX_PHOTOS + ',URL_=location.pathname,busy=false;' +
      'var $=function(i){return document.getElementById(i);};' +
      'var f=$("f"),g=$("g"),cnt=$("cnt"),st=$("st"),add=$("add"),fin=$("fin");' +
      'function say(t,bad){st.textContent=t;st.className="st"+(bad?" bad":"");}' +
      'function lock(on){busy=on;add.disabled=on||have>=MAX;fin.disabled=on;}' +
      'lock(false);if(have>=MAX)say("Photo limit reached ("+MAX+")");' +
      'add.onclick=function(){if(!busy&&have<MAX)f.click();};' +
      'function shrink(file){return new Promise(function(ok){' +
      ' if(!window.createImageBitmap||!document.createElement("canvas").toBlob){ok(file);return;}' +
      ' createImageBitmap(file).then(function(b){var s=Math.min(1,1600/Math.max(b.width,b.height));' +
      '  var c=document.createElement("canvas");c.width=Math.round(b.width*s);c.height=Math.round(b.height*s);' +
      '  c.getContext("2d").drawImage(b,0,0,c.width,c.height);c.toBlob(function(x){ok(x||file);},"image/jpeg",0.85);' +
      ' }).catch(function(){ok(file);});});}' +
      'function tile(src){var d=document.createElement("div");d.className="t";d.innerHTML="<img alt=\\"\\"><span>Waiting…</span>";' +
      ' d.firstChild.src=src;g.insertBefore(d,g.firstChild);return d;}' +
      'function one(file,d){d.lastChild.textContent="Uploading…";return shrink(file).then(function(b){' +
      ' var fd=new FormData();fd.append("photo",b,"photo.jpg");' +
      ' return fetch(URL_,{method:"POST",body:fd}).then(function(r){return r.json();});' +
      '}).then(function(j){if(j&&j.ok){d.className="t ok";d.lastChild.textContent="Added";have=j.count;cnt.textContent=have;return true;}' +
      ' d.className="t bad";d.lastChild.textContent=(j&&j.message)||"Failed";return false;' +
      '}).catch(function(){d.className="t bad";d.lastChild.textContent="Failed";return false;});}' +
      'f.onchange=function(){var fs=Array.prototype.slice.call(f.files||[]);f.value="";' +
      ' fs=fs.slice(0,Math.max(0,MAX-have));if(!fs.length)return;lock(true);' +
      ' var tiles=fs.map(function(x){return tile(window.URL.createObjectURL(x));}),okN=0,i=0;' +
      ' fs.reduce(function(p,x,k){return p.then(function(){say("Uploading "+(k+1)+" of "+fs.length+"…");return one(x,tiles[k]).then(function(o){if(o)okN++;});});},Promise.resolve())' +
      ' .then(function(){lock(false);var bad=fs.length-okN;' +
      '  say(okN+" photo"+(okN==1?"":"s")+" added ✓"+(bad?" — "+bad+" failed, try again":"")+(have>=MAX?" (limit reached)":""),bad>0&&okN==0);});};' +
      'fin.onclick=function(){if(busy)return;lock(true);say("Saving…");' +
      ' fetch(URL_+"/done",{method:"POST"}).then(function(r){return r.json();}).catch(function(){return {ok:false};}).then(function(j){' +
      '  var n=(j&&typeof j.count=="number")?j.count:have;' +
      '  $("dt").textContent=n>0?(n+" photo"+(n==1?"":"s")+" added to your property"):"No photos added";' +
      '  $("up").className="hide";$("dn").className="done";$("more").href=URL_;});};' +
      '</script>'));
  } catch (e) {
    console.error('[wa-photos] page', e.message);
    res.status(500).type('html').send(shell('Something went wrong', '<h1>Something went wrong</h1><p>Please try the link again.</p>'));
  }
});

router.post('/wa-photos/:ref', (req, res) => {
  upload.single('photo')(req, res, async (err) => {
    try {
      if (err) return res.status(400).json({ ok: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'Too large (max 10 MB)' : 'Upload failed' });
      const o = await openRef(req.params.ref);
      if (o.error) return res.status(404).json({ ok: false, message: o.error });
      const buf = req.file && req.file.buffer;
      const ext = imageExt(buf);
      if (!ext) return res.status(400).json({ ok: false, message: 'Not a photo' });

      const name = Date.now() + '-' + crypto.randomInt(1e9) + ext;
      const stored = 'uploads/' + name;
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);

      // Only while the listing has fewer than MAX_PHOTOS (photos.14 does not exist).
      const r = await o.AddModel.updateOne(
        { rentId: o.listing.rentId, ['photos.' + (MAX_PHOTOS - 1)]: { $exists: false } },
        { $push: { photos: stored } });
      if (!r.modifiedCount) {
        fs.unlink(path.join(UPLOAD_DIR, name), () => {});
        return res.status(409).json({ ok: false, message: 'Limit reached' });
      }
      await SgRegister.updateOne({ _id: o.reg._id }, { $set: { updatedAt: new Date() } });
      const after = await o.AddModel.findOne({ rentId: o.listing.rentId }).select('photos').lean();
      res.json({ ok: true, count: (after && after.photos ? after.photos.length : 0), path: stored });
    } catch (e) {
      console.error('[wa-photos] upload', e.message);
      res.status(500).json({ ok: false, message: 'Upload failed' });
    }
  });
});

// "Finished": confirm on WhatsApp (with Pay now while the listing is not live).
router.post('/wa-photos/:ref/done', async (req, res) => {
  try {
    const o = await openRef(req.params.ref);
    if (o.error) return res.status(404).json({ ok: false, message: o.error });
    const count = Array.isArray(o.listing.photos) ? o.listing.photos.length : 0;
    let told = false;
    try {
      const { notifyPhotosDone } = require('../engine/registerBot');
      told = await notifyPhotosDone(o.reg.phone, o.listing.rentId, count, o.ref);
    } catch (e) { console.error('[wa-photos] notify', e.message); }
    res.json({ ok: true, count, told });
  } catch (e) {
    console.error('[wa-photos] done', e.message);
    res.status(500).json({ ok: false, message: 'Could not finish' });
  }
});

module.exports = router;
