import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { Form, Table, Spinner } from 'react-bootstrap';

/**
 * Pondy Apps Hub — Pondy Pass shared login across Rent Pondy, Pondy Property
 * and Pondy Job.
 *   - "Shared login": a number already logged in to one Pondy app is logged in
 *     here automatically when the person opens Rent Pondy from inside that app.
 *   - "Show other apps": the app shows the other Pondy apps inside it.
 * Backed by GET/PUT `${API}/hub/admin/settings` and GET `${API}/hub/admin/stats`.
 */
const APP_NAMES = { rp: 'Rent Pondy', pp: 'Pondy Property', pj: 'Pondy Job' };

const PondyAppsHub = () => {
  const API_URL = process.env.REACT_APP_API_URL;
  const adminName = localStorage.getItem('adminName') || '';
  const headers = adminName ? { 'x-admin-name': adminName } : {};

  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [s, st] = await Promise.all([
        axios.get(`${API_URL}/hub/admin/settings`),
        axios.get(`${API_URL}/hub/admin/stats`, { params: { days: 30 } }),
      ]);
      setSettings(s.data);
      setStats(st.data);
    } catch (err) {
      setError('Failed to load the hub settings.');
    } finally {
      setLoading(false);
    }
  }, [API_URL]);

  useEffect(() => { load(); }, [load]);

  const save = async (field, value) => {
    const prev = settings;
    setSettings({ ...settings, [field]: value });
    setSaving(field);
    setError('');
    setSavedMsg('');
    try {
      const res = await axios.put(`${API_URL}/hub/admin/settings`, { [field]: value }, { headers });
      setSettings(res.data);
      const label = field === 'sharedLogin' ? 'Shared login' : 'Show other apps';
      setSavedMsg(`${label} turned ${value ? 'ON' : 'OFF'}.`);
    } catch (err) {
      setSettings(prev);
      setError('Failed to save. Please try again.');
    } finally {
      setSaving('');
    }
  };

  const cardStyle = {
    padding: '18px 20px',
    borderRadius: 12,
    border: '1px solid #e3e3e3',
    background: '#fff',
    boxShadow: '0 2px 10px rgba(0,0,0,0.05)',
    marginBottom: 16,
  };
  const statBox = {
    flex: '1 1 160px',
    padding: '14px 16px',
    borderRadius: 10,
    background: '#f6f9f2',
    border: '1px solid #e3ecd6',
  };
  const fmt = (d) => (d ? new Date(d).toLocaleString() : '—');

  const switchCard = (field, title, help) => (
    <div style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ fontWeight: 600, color: '#333' }}>{title}</div>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {saving === field && <span style={{ marginRight: 10, color: '#888', fontSize: 13 }}>Saving…</span>}
          <Form.Check
            type="switch"
            id={`hub-${field}`}
            checked={!!(settings && settings[field])}
            disabled={loading || !settings || !!saving}
            onChange={(e) => save(field, e.target.checked)}
            label={settings && settings[field] ? 'ON' : 'OFF'}
          />
        </div>
      </div>
      <div style={{ fontSize: 13, color: '#888', marginTop: 4 }}>{help}</div>
    </div>
  );

  return (
    <div style={{ padding: '24px', maxWidth: 820, margin: '0 auto' }}>
      <h3 style={{ fontWeight: 700, color: '#333', marginBottom: 4 }}>Pondy Apps Hub</h3>
      <p style={{ color: '#777', marginBottom: 20, fontSize: 14 }}>
        One login across <strong>Rent Pondy</strong>, <strong>Pondy Property</strong> and{' '}
        <strong>Pondy Job</strong>. These switches control Rent Pondy only; each app has its own.
      </p>

      {loading && !settings ? (
        <div className="p-4 text-center"><Spinner animation="border" /></div>
      ) : (
        <>
          {switchCard(
            'sharedLogin',
            'Shared login (same number in all 3 apps)',
            'When ON, a person already logged in to Pondy Property or Pondy Job is logged in to Rent Pondy automatically (no OTP). When OFF, they must log in here with OTP.'
          )}
          {switchCard(
            'showOtherApps',
            'Show other apps inside the app',
            'When ON, the Rent Pondy app shows Pondy Property and Pondy Job so people can open them from inside the app.'
          )}
          {settings && (
            <div style={{ fontSize: 12, color: '#999', marginTop: -6, marginBottom: 16 }}>
              Last changed by <strong>{settings.updatedBy || '—'}</strong> at <strong>{fmt(settings.updatedAt)}</strong>
            </div>
          )}

          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 600, color: '#333' }}>Last 30 days — people who came from the other apps</div>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={load} disabled={loading}>
                {loading ? 'Loading…' : 'Refresh'}
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 12 }}>
              <div style={statBox}>
                <div style={{ fontSize: 12, color: '#777' }}>Logins via other apps</div>
                <div style={{ fontSize: 26, fontWeight: 700, color: '#2e7d32' }}>{stats?.totals?.logins ?? 0}</div>
                <div style={{ fontSize: 12, color: '#777' }}>
                  Pondy Property {stats?.byApp?.pp?.logins ?? 0} · Pondy Job {stats?.byApp?.pj?.logins ?? 0}
                </div>
              </div>
              <div style={statBox}>
                <div style={{ fontSize: 12, color: '#777' }}>New users brought by other apps</div>
                <div style={{ fontSize: 26, fontWeight: 700, color: '#2e7d32' }}>{stats?.totals?.newUsers ?? 0}</div>
                <div style={{ fontSize: 12, color: '#777' }}>
                  Pondy Property {stats?.byApp?.pp?.newUsers ?? 0} · Pondy Job {stats?.byApp?.pj?.newUsers ?? 0}
                </div>
              </div>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ fontWeight: 600, color: '#333', marginBottom: 10 }}>Recent shared logins (latest 50)</div>
            {stats?.recent?.length ? (
              <Table striped bordered hover responsive size="sm" className="mb-0">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Phone</th>
                    <th>Came from</th>
                    <th>New user</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.recent.map((r, i) => (
                    <tr key={`${r.phone}-${r.at}-${i}`}>
                      <td>{i + 1}</td>
                      <td>{r.phone}</td>
                      <td>{APP_NAMES[r.from] || r.from}</td>
                      <td>{r.newUser ? 'Yes' : 'No'}</td>
                      <td>{fmt(r.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <div style={{ fontSize: 13, color: '#888' }}>No shared logins yet.</div>
            )}
          </div>
        </>
      )}

      {savedMsg && <p style={{ color: '#2e7d32', fontSize: 13, marginTop: 12 }}>{savedMsg}</p>}
      {error && <p style={{ color: '#c62828', fontSize: 13, marginTop: 12 }}>{error}</p>}
    </div>
  );
};

export default PondyAppsHub;
