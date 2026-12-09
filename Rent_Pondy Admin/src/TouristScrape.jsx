import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { Form, Table, Spinner, Button, Badge, Modal } from 'react-bootstrap';

/**
 * Tourist Scrape — 9 Dec 2026 (owner: "same condition as PM").
 * Tourist attractions around Pondicherry from Google Places, run like
 * Pondicherry Matrimony's Places Finder:
 *   - tick subcategories + areas; "Fetch next page" takes ONE page of 20 —
 *     the next one not fetched yet — so no page is ever paid for twice;
 *   - deleted places never come back (Deleted tab has Restore);
 *   - new places are Pending Review / Unverified; edits are kept when a place
 *     is found again; emails + social links read from each website;
 *   - Google photos are only fetched when you open them (monthly limit).
 * Backed by `${API}/tourist-scrape/*` (PPC/TouristScrape/TouristScrapeRouter.js).
 */
const TABS = ['Pending Review', 'Approved', 'Rejected', 'Duplicate', 'All', 'Deleted'];
const EDIT_FIELDS = [
  ['name', 'Name'], ['phone', 'Phone'], ['mobile', 'Mobile (10 digits)'], ['whatsapp', 'WhatsApp'],
  ['website', 'Website'], ['emails', 'Emails'], ['area', 'Area'], ['entryFee', 'Entry fee'],
  ['bestTime', 'Best time to visit'], ['timeNeeded', 'Time needed'], ['ourDescription', 'Our description', 'textarea'],
  ['notes', 'Notes', 'textarea'],
];

const TouristScrape = () => {
  const API_URL = process.env.REACT_APP_API_URL;
  const T = `${API_URL}/tourist-scrape`;

  const [opts, setOpts] = useState({ taxonomy: [], areas: [], listingStatuses: [], verifyStatuses: [] });
  const [status, setStatus] = useState(null);
  const [subs, setSubs] = useState({});
  const [areas, setAreas] = useState({ Pondicherry: true });
  const [extraAreas, setExtraAreas] = useState([]);
  const [newArea, setNewArea] = useState('');
  const [fetching, setFetching] = useState(false);
  const [log, setLog] = useState([]);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const [tab, setTab] = useState('Pending Review');
  const [fMain, setFMain] = useState('');
  const [fSub, setFSub] = useState('');
  const [fVer, setFVer] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ places: [], total: 0, pages: 1 });
  const [deleted, setDeleted] = useState([]);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState({});
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [caps, setCaps] = useState({ touristCap: '', touristPhotoCap: '' });

  const allSubs = useMemo(() => opts.taxonomy.flatMap((g) => g.subs.map((s) => ({ ...s, main: g.main }))), [opts]);
  const subLabel = (k) => (allSubs.find((s) => s.key === k) || {}).label || k;
  const pickedSubs = allSubs.filter((s) => subs[s.key]).map((s) => s.key);
  const areaList = [...opts.areas, ...extraAreas];
  const pickedAreas = areaList.filter((a) => areas[a]);

  const loadStatus = useCallback(async () => {
    try {
      const r = await axios.get(`${T}/status`);
      setStatus(r.data);
      setCaps({ touristCap: String(r.data.cap), touristPhotoCap: String(r.data.photoCap) });
    } catch (e) { setError('Failed to load the Tourist Scrape status.'); }
  }, [T]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setSel({});
    try {
      if (tab === 'Deleted') {
        const r = await axios.get(`${T}/deleted`);
        setDeleted(r.data.places);
      } else {
        const r = await axios.get(`${T}/places`, { params: { status: tab, main: fMain, sub: fSub, verified: fVer, q, page } });
        setList(r.data);
      }
    } catch (e) { setError('Failed to load the places.'); } finally { setLoading(false); }
  }, [T, tab, fMain, fSub, fVer, q, page]);

  useEffect(() => {
    axios.get(`${T}/options`).then((r) => setOpts(r.data)).catch(() => setError('Failed to load the categories.'));
    loadStatus();
  }, [T, loadStatus]);
  useEffect(() => { loadList(); }, [loadList]);

  const fetchPages = async (n) => {
    if (!pickedSubs.length || !pickedAreas.length) { setError('Tick at least one subcategory and one area.'); return; }
    setFetching(true); setError(''); setMsg('');
    const lines = [];
    try {
      for (let i = 0; i < n; i++) {
        const r = await axios.post(`${T}/fetch`, { subs: pickedSubs, areas: pickedAreas });
        const d = r.data;
        if (!d.left) { lines.push('All ticked searches are finished — nothing left to fetch (no page is fetched twice).'); break; }
        if (d.stopped) { lines.push(d.stopped); break; }
        if (d.note) { lines.push(`${d.query} p${d.page}: ${d.note}`); continue; }
        lines.push(`${subLabel(d.sub)} · ${d.area} — "${d.query}" page ${d.page}: ${d.found} places, ${d.new} new, ${d.already} already had`
          + `${d.deleted ? `, ${d.deleted} deleted earlier (skipped)` : ''}${d.stays ? `, ${d.stays} stays left out` : ''}`
          + `${d.searchDone ? ' — search finished' : ''}. Requests this month ${d.used}/${d.cap}.`);
        setLog([...lines]);
      }
    } catch (e) {
      lines.push((e.response && e.response.data && e.response.data.message) || 'Fetch failed.');
    } finally {
      setLog([...lines]); setFetching(false); loadStatus(); loadList();
    }
  };

  const restart = async () => {
    if (!pickedSubs.length || !pickedAreas.length) return;
    if (!window.confirm('Restart the ticked searches from page 1? Google will charge for those pages again.')) return;
    const r = await axios.post(`${T}/restart`, { subs: pickedSubs, areas: pickedAreas });
    setMsg(`${r.data.restarted} search${r.data.restarted === 1 ? '' : 'es'} will start again from page 1.`);
    loadStatus();
  };

  const setField = async (p, field, value) => {
    try {
      const r = await axios.post(`${T}/set`, { id: p._id, field, value });
      setList((l) => ({ ...l, places: l.places.map((x) => (x._id === p._id ? { ...x, ...r.data.place } : x)) }));
      loadStatus();
    } catch (e) { setError('Could not save.'); }
  };

  const saveEdit = async () => {
    setBusy(true);
    try {
      const body = { id: edit._id };
      EDIT_FIELDS.forEach(([k]) => { body[k] = edit[k] || ''; });
      const r = await axios.post(`${T}/save`, body);
      setList((l) => ({ ...l, places: l.places.map((x) => (x._id === edit._id ? { ...x, ...r.data.place } : x)) }));
      setEdit(null);
    } catch (e) { setError('Could not save.'); } finally { setBusy(false); }
  };

  const selIds = Object.keys(sel).filter((k) => sel[k]);
  const delSelected = async () => {
    if (!selIds.length) return;
    if (!window.confirm(`Delete ${selIds.length} place${selIds.length === 1 ? '' : 's'}? A deleted place is never taken from Google again (you can restore it from Deleted).`)) return;
    setBusy(true);
    try {
      const r = await axios.post(`${T}/delete`, { ids: selIds });
      setMsg(`Deleted ${r.data.deleted}.`);
      loadStatus(); loadList();
    } catch (e) { setError('Could not delete.'); } finally { setBusy(false); }
  };

  const restore = async (placeIds) => {
    setBusy(true);
    try {
      const r = await axios.post(`${T}/restore`, { placeIds });
      setMsg(`Restored ${r.data.restored}.`);
      loadStatus(); loadList();
    } catch (e) { setError('Could not restore.'); } finally { setBusy(false); }
  };

  const readEmails = async () => {
    setBusy(true); setMsg(''); setError('');
    try {
      const r = await axios.post(`${T}/emails`, { limit: 10 });
      setMsg(`Read ${r.data.checked} websites — ${r.data.withEmail} with an email. ${r.data.left} websites left to read.`);
      loadStatus(); loadList();
    } catch (e) { setError((e.response && e.response.data && e.response.data.message) || 'Could not read the websites.'); } finally { setBusy(false); }
  };

  const showPhoto = async (p, i) => {
    setPhoto({ place: p, i, url: '', loading: true, err: '' });
    try {
      const r = await axios.get(`${T}/photo/${p._id}/${i}`, { params: { w: 800 } });
      setPhoto({ place: p, i, url: r.data.url, author: r.data.author, loading: false, err: '' });
      loadStatus();
    } catch (e) {
      setPhoto({ place: p, i, url: '', loading: false, err: (e.response && e.response.data && e.response.data.message) || 'No photo.' });
    }
  };

  const exportCsv = async () => {
    try {
      const r = await axios.get(`${T}/export.csv`, { params: { status: tab === 'All' || tab === 'Deleted' ? 'all' : tab }, responseType: 'blob' });
      const url = window.URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url; a.download = `tourist-scrape-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a); a.click(); a.remove(); window.URL.revokeObjectURL(url);
    } catch (e) { setError('Export failed.'); }
  };

  const saveCaps = async () => {
    try {
      await axios.put(`${API_URL}/platform-config/admin`, { touristCap: Number(caps.touristCap), touristPhotoCap: Number(caps.touristPhotoCap) });
      setMsg('Monthly limits saved.'); loadStatus();
    } catch (e) { setError((e.response && e.response.data && e.response.data.message) || 'Could not save the limits.'); }
  };

  const addArea = () => {
    const a = newArea.trim();
    if (!a) return;
    if (!areaList.includes(a)) setExtraAreas([...extraAreas, a]);
    setAreas({ ...areas, [a]: true });
    setNewArea('');
  };

  const planLine = (sub, area) => status && status.plan ? status.plan[`${sub}|${area.toLowerCase()}`] : null;

  const card = { padding: '16px 18px', borderRadius: 12, border: '1px solid #e3e3e3', background: '#fff', boxShadow: '0 2px 10px rgba(0,0,0,0.05)', marginBottom: 16 };

  return (
    <div className="container-fluid p-3">
      <h4 style={{ color: '#4F4B7E', fontWeight: 700 }}>Tourist Scrape</h4>
      <p className="text-muted" style={{ fontSize: 14 }}>
        Tourist attractions around Pondicherry from Google — beaches, temples, heritage, museums, Auroville, cafés, water sports,
        shopping and more. Same rules as Pondicherry Matrimony: one page of 20 per click, a page is never paid for twice, deleted
        places never come back, new places wait in Pending Review. (Hotels / guest houses are in Stay Finder.)
      </p>
      {error && <div className="alert alert-danger py-2" onClick={() => setError('')}>{error}</div>}
      {msg && <div className="alert alert-success py-2" style={{ fontSize: 14 }} onClick={() => setMsg('')}>{msg}</div>}

      {status && (
        <div style={card} className="d-flex flex-wrap gap-4 align-items-center">
          <span style={{ fontSize: 13 }}>Google key: {status.keySet ? <Badge bg="success">set</Badge> : <Badge bg="danger">missing</Badge>}</span>
          <span style={{ fontSize: 13 }}>Requests this month: <b>{status.used}</b> / {status.cap}</span>
          <span style={{ fontSize: 13 }}>Photos shown this month: <b>{status.photoUsed}</b> / {status.photoCap}</span>
          <span className="d-flex align-items-center gap-2" style={{ fontSize: 13 }}>
            Limits: requests
            <Form.Control size="sm" style={{ width: 80 }} value={caps.touristCap} onChange={(e) => setCaps({ ...caps, touristCap: e.target.value.replace(/\D/g, '') })} />
            photos
            <Form.Control size="sm" style={{ width: 80 }} value={caps.touristPhotoCap} onChange={(e) => setCaps({ ...caps, touristPhotoCap: e.target.value.replace(/\D/g, '') })} />
            <Button size="sm" variant="outline-secondary" onClick={saveCaps}>Save</Button>
          </span>
          <span className="text-muted" style={{ fontSize: 12 }}>1 request = 1 page of up to 20 places. Google's free 7,000 a month is shared with PM.</span>
        </div>
      )}

      <div style={card}>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>1. Tick what to search</div>
        <div className="d-flex flex-wrap gap-3">
          {opts.taxonomy.map((g) => (
            <div key={g.main} style={{ minWidth: 220, border: '1px solid #eee', borderRadius: 8, padding: '8px 10px' }}>
              <Form.Check
                label={<b>{g.main}</b>}
                checked={g.subs.every((s) => subs[s.key])}
                onChange={(e) => { const n = { ...subs }; g.subs.forEach((s) => { n[s.key] = e.target.checked; }); setSubs(n); }}
              />
              {g.subs.map((s) => (
                <Form.Check key={s.key} className="ms-3" style={{ fontSize: 13 }} label={s.label} title={`Searches: ${s.words.join(' / ')}`}
                  checked={!!subs[s.key]} onChange={(e) => setSubs({ ...subs, [s.key]: e.target.checked })} />
              ))}
            </div>
          ))}
        </div>
        <div style={{ fontWeight: 700, margin: '14px 0 8px' }}>2. Tick areas</div>
        <div className="d-flex flex-wrap gap-3 align-items-center">
          {areaList.map((a) => (
            <Form.Check key={a} inline label={a} checked={!!areas[a]} onChange={(e) => setAreas({ ...areas, [a]: e.target.checked })} style={{ fontSize: 13 }} />
          ))}
          <span className="d-flex gap-1">
            <Form.Control size="sm" style={{ width: 160 }} placeholder="Other area" value={newArea}
              onChange={(e) => setNewArea(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addArea()} />
            <Button size="sm" variant="outline-secondary" onClick={addArea}>Add</Button>
          </span>
        </div>

        {pickedSubs.length > 0 && pickedAreas.length > 0 && (
          <div className="mt-3" style={{ fontSize: 12 }}>
            <div style={{ fontWeight: 600 }}>Plan ({pickedSubs.length} × {pickedAreas.length})</div>
            <div className="d-flex flex-wrap gap-2 mt-1">
              {pickedSubs.flatMap((s) => pickedAreas.map((a) => {
                const pl = planLine(s, a);
                const words = (allSubs.find((x) => x.key === s) || { words: [] }).words.length;
                const done = pl && pl.done >= words;
                return (
                  <span key={`${s}|${a}`} style={{ padding: '2px 8px', borderRadius: 12, background: done ? '#e6f4ea' : pl ? '#fff7e0' : '#f1f1f1', border: '1px solid #ddd' }}>
                    {subLabel(s)} · {a}: {pl ? `${pl.pages} page${pl.pages === 1 ? '' : 's'}, ${pl.found} found, ${pl.new} new${done ? ' ✓ done' : ''}` : 'not started'}
                  </span>
                );
              }))}
            </div>
          </div>
        )}

        <div className="d-flex gap-2 mt-3">
          <Button disabled={fetching || (status && !status.keySet)} onClick={() => fetchPages(1)} style={{ background: '#4F4B7E', border: 'none' }}>
            {fetching ? <><Spinner size="sm" animation="border" /> Fetching…</> : 'Fetch next page (20)'}
          </Button>
          <Button variant="outline-primary" disabled={fetching} onClick={() => fetchPages(5)}>Fetch 5 pages</Button>
          <Button variant="outline-danger" disabled={fetching} onClick={restart}>Restart ticked searches</Button>
        </div>
        {log.length > 0 && (
          <ul className="mt-2 mb-0" style={{ fontSize: 12 }}>{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
        )}
      </div>

      <div style={card}>
        <div className="d-flex flex-wrap gap-2 align-items-center mb-3">
          {TABS.map((t) => (
            <Button key={t} size="sm" variant={tab === t ? 'primary' : 'outline-primary'} onClick={() => { setTab(t); setPage(1); }}>
              {t}{status && status.counts && status.counts[t] !== undefined ? ` (${status.counts[t]})` : ''}
              {t === 'Deleted' && status ? ` (${status.deleted})` : ''}
            </Button>
          ))}
        </div>
        {tab !== 'Deleted' && (
          <div className="d-flex flex-wrap gap-2 align-items-center mb-3">
            <Form.Select size="sm" style={{ width: 190 }} value={fMain} onChange={(e) => { setFMain(e.target.value); setFSub(''); setPage(1); }}>
              <option value="">All categories</option>
              {opts.taxonomy.map((g) => <option key={g.main} value={g.main}>{g.main}</option>)}
            </Form.Select>
            <Form.Select size="sm" style={{ width: 190 }} value={fSub} onChange={(e) => { setFSub(e.target.value); setPage(1); }}>
              <option value="">All subcategories</option>
              {allSubs.filter((s) => !fMain || s.main === fMain).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Form.Select>
            <Form.Select size="sm" style={{ width: 140 }} value={fVer} onChange={(e) => { setFVer(e.target.value); setPage(1); }}>
              <option value="">Verified or not</option>
              {opts.verifyStatuses.map((v) => <option key={v} value={v}>{v}</option>)}
            </Form.Select>
            <Form.Control size="sm" style={{ width: 220 }} placeholder="Search name / area / phone / email" value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <div className="ms-auto d-flex gap-2">
              <Button size="sm" variant="outline-success" disabled={busy} onClick={readEmails}>
                Find emails (10 websites){status ? ` — ${status.noEmailYet} left` : ''}
              </Button>
              <Button size="sm" variant="outline-danger" disabled={busy || !selIds.length} onClick={delSelected}>Delete selected ({selIds.length})</Button>
              <Button size="sm" variant="outline-dark" onClick={exportCsv}>Download Excel (CSV)</Button>
            </div>
          </div>
        )}

        {loading ? <Spinner size="sm" animation="border" /> : tab === 'Deleted' ? (
          <Table size="sm" bordered style={{ fontSize: 13 }}>
            <thead><tr><th>Name</th><th>Address</th><th>Deleted by</th><th>When</th><th /></tr></thead>
            <tbody>
              {deleted.length === 0 && <tr><td colSpan={5} className="text-center text-muted">Nothing deleted.</td></tr>}
              {deleted.map((d) => (
                <tr key={d.placeId}>
                  <td>{d.name}</td><td>{d.row && d.row.address}</td><td>{d.deletedBy}</td>
                  <td>{new Date(d.createdAt).toLocaleString()}</td>
                  <td><Button size="sm" variant="outline-primary" disabled={busy} onClick={() => restore([d.placeId])}>Restore</Button></td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <Table size="sm" bordered hover style={{ fontSize: 13 }}>
              <thead style={{ background: '#f4f3fa' }}>
                <tr>
                  <th><Form.Check checked={list.places.length > 0 && list.places.every((p) => sel[p._id])}
                    onChange={(e) => { const s = {}; if (e.target.checked) list.places.forEach((p) => { s[p._id] = true; }); setSel(s); }} /></th>
                  <th>Place</th><th>Category</th><th>Address</th><th>Contact</th><th>Google</th><th>Status</th><th>Verified</th><th />
                </tr>
              </thead>
              <tbody>
                {list.places.length === 0 && <tr><td colSpan={9} className="text-center text-muted p-3">No places here yet. Tick categories and areas above and fetch.</td></tr>}
                {list.places.map((p) => (
                  <tr key={p._id}>
                    <td><Form.Check checked={!!sel[p._id]} onChange={(e) => setSel({ ...sel, [p._id]: e.target.checked })} /></td>
                    <td style={{ minWidth: 170 }}>
                      <b>{p.name}</b>
                      {p.businessStatus && p.businessStatus !== 'OPERATIONAL' && <div><Badge bg="warning" text="dark">{p.businessStatus}</Badge></div>}
                      {p.entryFee && <div className="text-muted" style={{ fontSize: 11 }}>Entry: {p.entryFee}</div>}
                    </td>
                    <td>{p.subLabel}<div className="text-muted" style={{ fontSize: 11 }}>{p.mainCategory}{p.primaryTypeLabel ? ` · ${p.primaryTypeLabel}` : ''}</div></td>
                    <td style={{ minWidth: 200 }}>{p.address}<div className="text-muted" style={{ fontSize: 11 }}>Area: {p.area}{p.nearby ? ` · ${p.nearby}` : ''}</div></td>
                    <td style={{ minWidth: 160 }}>
                      {p.mobile || p.phone || '—'}
                      {p.emails && <div style={{ fontSize: 11 }}>{p.emails}</div>}
                      {p.social && Object.keys(p.social).length > 0 && (
                        <div style={{ fontSize: 11 }}>{Object.entries(p.social).map(([k, v]) => <a key={k} href={v} target="_blank" rel="noreferrer" className="me-1">{k}</a>)}</div>
                      )}
                      {p.website && <div style={{ fontSize: 11 }}><a href={p.website} target="_blank" rel="noreferrer">website</a>{p.emailCheckedAt ? '' : ' (not read yet)'}</div>}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {p.rating ? `${p.rating} ★ (${p.ratingCount || 0})` : '—'}
                      <div style={{ fontSize: 11 }}>
                        {p.mapsUri && <a href={p.mapsUri} target="_blank" rel="noreferrer">Map</a>}
                        {p.photoCount > 0 && <> · <a href="#photo" onClick={(e) => { e.preventDefault(); showPhoto(p, 0); }}>Photos ({p.photoCount})</a></>}
                      </div>
                    </td>
                    <td>
                      <Form.Select size="sm" value={p.listingStatus} onChange={(e) => setField(p, 'listingStatus', e.target.value)} style={{ width: 140 }}>
                        {opts.listingStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
                      </Form.Select>
                    </td>
                    <td>
                      <Form.Select size="sm" value={p.verificationStatus} onChange={(e) => setField(p, 'verificationStatus', e.target.value)} style={{ width: 120 }}>
                        {opts.verifyStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
                      </Form.Select>
                      {p.verifiedAt && <div className="text-muted" style={{ fontSize: 11 }}>{new Date(p.verifiedAt).toLocaleDateString()}</div>}
                    </td>
                    <td><Button size="sm" variant="outline-secondary" onClick={() => setEdit({ ...p })}>Edit</Button></td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        {tab !== 'Deleted' && list.pages > 1 && (
          <div className="d-flex gap-2 align-items-center">
            <Button size="sm" variant="outline-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Prev</Button>
            <span style={{ fontSize: 13 }}>Page {page} of {list.pages} ({list.total} places)</span>
            <Button size="sm" variant="outline-secondary" disabled={page >= list.pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </div>

      {status && status.recent && status.recent.length > 0 && (
        <div style={card}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Recent Google requests</div>
          <Table size="sm" style={{ fontSize: 12 }}>
            <thead><tr><th>When</th><th>Search</th><th>Found</th><th>New</th><th>By</th><th>Error</th></tr></thead>
            <tbody>
              {status.recent.map((r) => (
                <tr key={r._id}><td>{new Date(r.createdAt).toLocaleString()}</td><td>{r.query}</td><td>{r.results}</td><td>{r.newPlaces}</td><td>{r.by}</td><td className="text-danger">{r.error}</td></tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      <Modal show={!!edit} onHide={() => setEdit(null)} size="lg">
        <Modal.Header closeButton><Modal.Title style={{ fontSize: 18 }}>{edit && edit.name}</Modal.Title></Modal.Header>
        <Modal.Body>
          {edit && (
            <>
              <div className="text-muted mb-2" style={{ fontSize: 12 }}>
                Your changes are kept when Google finds this place again. {edit.address}
                {edit.openingHours && <div style={{ whiteSpace: 'pre-line' }}>{edit.openingHours}</div>}
                {edit.siteDescription && <div className="mt-1">Website says: {edit.siteDescription}</div>}
              </div>
              <div className="row">
                {EDIT_FIELDS.map(([k, label, kind]) => (
                  <Form.Group key={k} className={kind === 'textarea' ? 'col-12 mb-2' : 'col-md-6 mb-2'}>
                    <Form.Label style={{ fontSize: 12 }}>{label}</Form.Label>
                    <Form.Control size="sm" as={kind === 'textarea' ? 'textarea' : 'input'} rows={3}
                      value={edit[k] || ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />
                  </Form.Group>
                ))}
              </div>
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button>
          <Button disabled={busy} onClick={saveEdit} style={{ background: '#4F4B7E', border: 'none' }}>Save</Button>
        </Modal.Footer>
      </Modal>

      <Modal show={!!photo} onHide={() => setPhoto(null)} size="lg">
        <Modal.Header closeButton><Modal.Title style={{ fontSize: 16 }}>{photo && photo.place.name}</Modal.Title></Modal.Header>
        <Modal.Body className="text-center">
          {photo && photo.loading && <Spinner animation="border" />}
          {photo && photo.err && <div className="text-danger">{photo.err}</div>}
          {photo && photo.url && (
            <>
              <img src={photo.url} alt={photo.place.name} style={{ maxWidth: '100%', maxHeight: 480, borderRadius: 8 }} />
              <div className="text-muted mt-1" style={{ fontSize: 11 }}>Photo from Google{photo.author ? ` by ${photo.author}` : ''} — each photo opened counts toward the monthly limit.</div>
            </>
          )}
        </Modal.Body>
        <Modal.Footer className="justify-content-between">
          <span style={{ fontSize: 12 }}>Photo {photo ? photo.i + 1 : 0} of {photo ? photo.place.photoCount : 0}</span>
          <span>
            <Button size="sm" variant="outline-secondary" disabled={!photo || photo.i <= 0} onClick={() => showPhoto(photo.place, photo.i - 1)}>Prev</Button>{' '}
            <Button size="sm" variant="outline-secondary" disabled={!photo || photo.i >= photo.place.photoCount - 1} onClick={() => showPhoto(photo.place, photo.i + 1)}>Next</Button>
          </span>
        </Modal.Footer>
      </Modal>
    </div>
  );
};

export default TouristScrape;
