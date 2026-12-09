import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { Form, Table, Spinner, Button, Badge } from 'react-bootstrap';

/**
 * Stay Finder (Google) — 9 Dec 2026.
 * Finds tourist stays (hotels, resorts, guest houses, homestays, villas,
 * hostels, cottages) around Pondicherry with Google Places — the same key as
 * Pondicherry Matrimony's Places Finder — and imports them into Place To Stay
 * as HIDDEN listings. Open each in "Place To Stay (Add, Edit, Delete)", add
 * photos and tariff, then show it.
 * Backed by `${API}/stay-finder/*` (PPC/StayFinder/StayFinderRouter.js).
 */
const STATUS_TABS = [
  { key: 'new', label: 'New' },
  { key: 'imported', label: 'Imported' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'all', label: 'All' },
];

const StayFinder = () => {
  const API_URL = process.env.REACT_APP_API_URL;

  const [options, setOptions] = useState({ types: [], areas: [] });
  const [status, setStatus] = useState(null);
  const [type, setType] = useState('all');
  const [area, setArea] = useState('Pondicherry');
  const [customArea, setCustomArea] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchMsg, setSearchMsg] = useState('');
  const [error, setError] = useState('');

  const [tab, setTab] = useState('new');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ places: [], total: 0, pages: 1 });
  const [loadingList, setLoadingList] = useState(false);
  const [selected, setSelected] = useState({});
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState(false);
  const [capInput, setCapInput] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      const res = await axios.get(`${API_URL}/stay-finder/status`);
      setStatus(res.data);
      setCapInput(String(res.data.cap));
    } catch (err) {
      setError('Failed to load the Stay Finder status.');
    }
  }, [API_URL]);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await axios.get(`${API_URL}/stay-finder/places`, { params: { status: tab, q, page } });
      setList(res.data);
      setSelected({});
    } catch (err) {
      setError('Failed to load the places.');
    } finally {
      setLoadingList(false);
    }
  }, [API_URL, tab, q, page]);

  useEffect(() => {
    axios.get(`${API_URL}/stay-finder/options`).then((r) => setOptions(r.data)).catch(() => {});
    loadStatus();
  }, [API_URL, loadStatus]);

  useEffect(() => { loadList(); }, [loadList]);

  const search = async (force) => {
    const where = area === '__custom' ? customArea.trim() : area;
    if (!where) { setError('Type an area to search.'); return; }
    setSearching(true);
    setError('');
    setSearchMsg('');
    try {
      const res = await axios.post(`${API_URL}/stay-finder/search`, { type, area: where, force: !!force });
      const d = res.data;
      setSearchMsg(`Found ${d.found} stays (${d.newPlaces} new) with ${d.requests} Google request${d.requests === 1 ? '' : 's'}. `
        + `This month: ${d.used} / ${d.cap}.${d.stopped ? ` ${d.stopped}` : ''}${d.error ? ` Google: ${d.error}` : ''}`);
      setTab('new');
      setPage(1);
      loadStatus();
      loadList();
    } catch (err) {
      const r = err.response;
      if (r && r.status === 409 && r.data && r.data.code === 'RECENT') {
        if (window.confirm(r.data.message)) { setSearching(false); search(true); return; }
      } else {
        setError((r && r.data && r.data.message) || 'Search failed.');
      }
    } finally {
      setSearching(false);
    }
  };

  const selectedIds = Object.keys(selected).filter((k) => selected[k]);

  const setEdit = (id, field, value) => setEdits((e) => ({ ...e, [id]: { ...(e[id] || {}), [field]: value } }));

  const doImport = async (ids) => {
    if (!ids.length) return;
    if (!window.confirm(`Import ${ids.length} stay${ids.length === 1 ? '' : 's'} into Place To Stay? They are added HIDDEN — add photos and tariff, then show them.`)) return;
    setBusy(true);
    setError('');
    setSearchMsg('');
    try {
      const body = { ids, edits: {} };
      ids.forEach((id) => { if (edits[id]) body.edits[id] = edits[id]; });
      const res = await axios.post(`${API_URL}/stay-finder/import`, body);
      const failed = res.data.results.filter((r) => !r.ok);
      const done = res.data.results.filter((r) => r.ok);
      let msg = `Imported ${done.length}: ${done.map((r) => `${r.name} (${r.propertyId})`).join(', ') || '—'}.`;
      if (failed.length) msg += ` Not imported ${failed.length}: ${failed.map((r) => `${r.name || r.id} — ${r.message}`).join('; ')}.`;
      setSearchMsg(msg);
      loadStatus();
      loadList();
    } catch (err) {
      setError((err.response && err.response.data && err.response.data.message) || 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const doSkip = async (ids, undo) => {
    if (!ids.length) return;
    setBusy(true);
    try {
      await axios.post(`${API_URL}/stay-finder/skip`, { ids, undo: !!undo });
      loadStatus();
      loadList();
    } catch (err) {
      setError('Could not update.');
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    try {
      const res = await axios.get(`${API_URL}/stay-finder/export.csv`, { params: { status: tab }, responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `stay-finder-${tab}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError('Export failed.');
    }
  };

  const saveCap = async () => {
    try {
      await axios.put(`${API_URL}/admin/platform-config`, { stayFinderCap: Number(capInput) });
      loadStatus();
      setSearchMsg('Monthly limit saved.');
    } catch (err) {
      setError((err.response && err.response.data && err.response.data.message) || 'Could not save the limit.');
    }
  };

  const card = {
    padding: '16px 18px',
    borderRadius: 12,
    border: '1px solid #e3e3e3',
    background: '#fff',
    boxShadow: '0 2px 10px rgba(0,0,0,0.05)',
    marginBottom: 16,
  };

  return (
    <div className="container-fluid p-3">
      <h4 style={{ color: '#4F4B7E', fontWeight: 700 }}>Stay Finder (Google)</h4>
      <p className="text-muted" style={{ fontSize: 14 }}>
        Find tourist stays around Pondicherry on Google and add them to Place To Stay. Only stays come back
        (hotels, resorts, guest houses, homestays, villas, hostels, cottages). Imported stays are hidden until you
        add photos and tariff and show them.
      </p>

      {error && <div className="alert alert-danger py-2">{error}</div>}
      {searchMsg && <div className="alert alert-success py-2" style={{ fontSize: 14 }}>{searchMsg}</div>}

      <div style={card}>
        <div className="d-flex flex-wrap gap-3 align-items-end">
          <Form.Group>
            <Form.Label style={{ fontSize: 13 }}>Type of stay</Form.Label>
            <Form.Select value={type} onChange={(e) => setType(e.target.value)} style={{ minWidth: 200 }}>
              {options.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </Form.Select>
          </Form.Group>
          <Form.Group>
            <Form.Label style={{ fontSize: 13 }}>Area</Form.Label>
            <Form.Select value={area} onChange={(e) => setArea(e.target.value)} style={{ minWidth: 200 }}>
              {options.areas.map((a) => <option key={a} value={a}>{a}</option>)}
              <option value="__custom">Other area…</option>
            </Form.Select>
          </Form.Group>
          {area === '__custom' && (
            <Form.Group>
              <Form.Label style={{ fontSize: 13 }}>Area name</Form.Label>
              <Form.Control value={customArea} onChange={(e) => setCustomArea(e.target.value)} placeholder="e.g. Pillaichavady" />
            </Form.Group>
          )}
          <Button onClick={() => search(false)} disabled={searching || (status && !status.keySet)} style={{ background: '#4F4B7E', border: 'none' }}>
            {searching ? <><Spinner animation="border" size="sm" /> Searching…</> : 'Search Google'}
          </Button>
        </div>
        {status && (
          <div className="d-flex flex-wrap gap-4 mt-3 align-items-center" style={{ fontSize: 13 }}>
            <span>Google key: {status.keySet ? <Badge bg="success">set</Badge> : <Badge bg="danger">missing</Badge>}</span>
            <span>Google requests this month: <b>{status.used}</b> / {status.cap}</span>
            <span className="d-flex align-items-center gap-2">
              Monthly limit
              <Form.Control size="sm" style={{ width: 90 }} value={capInput} onChange={(e) => setCapInput(e.target.value.replace(/\D/g, ''))} />
              <Button size="sm" variant="outline-secondary" onClick={saveCap}>Save</Button>
            </span>
            <span className="text-muted">1 request = up to 20 stays. Free 7,000 a month (shared with PM).</span>
          </div>
        )}
      </div>

      <div style={card}>
        <div className="d-flex flex-wrap gap-2 align-items-center mb-3">
          {STATUS_TABS.map((t) => (
            <Button key={t.key} size="sm" variant={tab === t.key ? 'primary' : 'outline-primary'}
              onClick={() => { setTab(t.key); setPage(1); }}>
              {t.label}{status && status.counts && t.key !== 'all' ? ` (${status.counts[t.key] || 0})` : ''}
            </Button>
          ))}
          <Form.Control size="sm" style={{ maxWidth: 240 }} placeholder="Search name / area / phone"
            value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <div className="ms-auto d-flex gap-2">
            {tab === 'new' && (
              <>
                <Button size="sm" variant="success" disabled={busy || !selectedIds.length} onClick={() => doImport(selectedIds)}>
                  Import selected ({selectedIds.length})
                </Button>
                <Button size="sm" variant="outline-secondary" disabled={busy || !selectedIds.length} onClick={() => doSkip(selectedIds)}>
                  Skip selected
                </Button>
              </>
            )}
            <Button size="sm" variant="outline-dark" onClick={exportCsv}>Download Excel (CSV)</Button>
          </div>
        </div>

        {loadingList ? <Spinner animation="border" size="sm" /> : (
          <div style={{ overflowX: 'auto' }}>
            <Table bordered hover size="sm" style={{ fontSize: 13 }}>
              <thead style={{ background: '#f4f3fa' }}>
                <tr>
                  {tab === 'new' && (
                    <th>
                      <Form.Check
                        checked={list.places.length > 0 && list.places.every((p) => selected[p._id])}
                        onChange={(e) => {
                          const s = {};
                          if (e.target.checked) list.places.forEach((p) => { s[p._id] = true; });
                          setSelected(s);
                        }}
                      />
                    </th>
                  )}
                  <th>Stay</th>
                  <th>Type</th>
                  <th>Address</th>
                  <th>Phone</th>
                  <th>Pincode</th>
                  <th>Google rating</th>
                  <th>Links</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {list.places.length === 0 && (
                  <tr><td colSpan={9} className="text-center text-muted p-3">No stays here yet. Search Google above.</td></tr>
                )}
                {list.places.map((p) => {
                  const e = edits[p._id] || {};
                  const editable = p.status === 'new';
                  return (
                    <tr key={p._id}>
                      {tab === 'new' && (
                        <td><Form.Check checked={!!selected[p._id]} onChange={(ev) => setSelected({ ...selected, [p._id]: ev.target.checked })} /></td>
                      )}
                      <td style={{ minWidth: 180 }}>
                        <b>{p.name}</b>
                        {p.alreadyListed && <div><Badge bg="warning" text="dark">Already in Place To Stay {p.alreadyListed !== 'yes' ? p.alreadyListed : ''}</Badge></div>}
                        {p.status === 'imported' && <div><Badge bg="success">Imported {p.importedPropertyId}</Badge></div>}
                        {p.status === 'skipped' && <div><Badge bg="secondary">Skipped</Badge></div>}
                      </td>
                      <td>
                        {editable ? (
                          <Form.Control size="sm" style={{ width: 120 }} value={e.stayType !== undefined ? e.stayType : (p.stayType || '')}
                            onChange={(ev) => setEdit(p._id, 'stayType', ev.target.value)} />
                        ) : p.stayType}
                        <div className="text-muted" style={{ fontSize: 11 }}>{p.primaryTypeLabel}</div>
                      </td>
                      <td style={{ minWidth: 220 }}>
                        {p.address}
                        <div className="text-muted" style={{ fontSize: 11 }}>Area: {p.area}</div>
                      </td>
                      <td>
                        {editable ? (
                          <Form.Control size="sm" style={{ width: 120 }} placeholder={p.phoneRaw || '10 digits'}
                            value={e.phone !== undefined ? e.phone : (p.phone || '')}
                            onChange={(ev) => setEdit(p._id, 'phone', ev.target.value.replace(/\D/g, '').slice(0, 10))} />
                        ) : (p.phone || p.phoneRaw || '—')}
                        {editable && !p.phone && p.phoneRaw && <div className="text-muted" style={{ fontSize: 11 }}>Google: {p.phoneRaw}</div>}
                      </td>
                      <td>
                        {editable ? (
                          <Form.Control size="sm" style={{ width: 90 }} value={e.pincode !== undefined ? e.pincode : (p.pincode || '')}
                            onChange={(ev) => setEdit(p._id, 'pincode', ev.target.value.replace(/\D/g, '').slice(0, 6))} />
                        ) : (p.pincode || '—')}
                      </td>
                      <td>{p.rating ? `${p.rating} ★ (${p.ratingCount || 0})` : '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {p.mapsUri && <a href={p.mapsUri} target="_blank" rel="noreferrer">Map</a>}
                        {p.website && <> · <a href={p.website} target="_blank" rel="noreferrer">Website</a></>}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {p.status === 'new' && (
                          <>
                            <Button size="sm" variant="success" disabled={busy} onClick={() => doImport([p._id])}>Import</Button>{' '}
                            <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => doSkip([p._id])}>Skip</Button>
                          </>
                        )}
                        {p.status === 'skipped' && (
                          <Button size="sm" variant="outline-primary" disabled={busy} onClick={() => doSkip([p._id], true)}>Undo skip</Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        )}
        {list.pages > 1 && (
          <div className="d-flex gap-2 align-items-center">
            <Button size="sm" variant="outline-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Prev</Button>
            <span style={{ fontSize: 13 }}>Page {page} of {list.pages} ({list.total} stays)</span>
            <Button size="sm" variant="outline-secondary" disabled={page >= list.pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </div>

      {status && status.recent && status.recent.length > 0 && (
        <div style={card}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Recent searches</div>
          <Table size="sm" style={{ fontSize: 12 }}>
            <thead><tr><th>When</th><th>Type</th><th>Area</th><th>Found</th><th>New</th><th>Requests</th><th>By</th><th>Note</th></tr></thead>
            <tbody>
              {status.recent.map((r) => (
                <tr key={r._id}>
                  <td>{new Date(r.createdAt).toLocaleString()}</td>
                  <td>{r.type}</td>
                  <td>{r.area}</td>
                  <td>{r.results}</td>
                  <td>{r.newPlaces}</td>
                  <td>{r.requests}</td>
                  <td>{r.by}</td>
                  <td className="text-danger">{r.error}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </div>
  );
};

export default StayFinder;
