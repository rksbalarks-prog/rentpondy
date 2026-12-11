// "Are you an Owner or a Tenant?" — asked after login (owner, 1 Dec 2026).
//
// Shown once a user is logged in (localStorage phoneNumber) and has not chosen
// yet (GET /user/role). Owner / Tenant -> POST /user/select-role, which saves the
// choice, auto-sets the admin Login Report remark (Owner / Tenant) and sends a
// WhatsApp message that continues with ONLY that flow (form, photos, payment).
// "Skip for now" hides it until the next login (the login screens clear
// rp_role_skip). Mounted once beside the router in index.js; it watches
// localStorage so it notices a login without a page reload.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Modal } from 'react-bootstrap';

const API = process.env.REACT_APP_API_URL;
const GREEN = '#059669';
const INK = '#1F2937';

const phone10 = () => String(localStorage.getItem('phoneNumber') || '').replace(/\D+/g, '').slice(-10);

function readCache() {
  try { return JSON.parse(localStorage.getItem('rp_user_role') || 'null'); } catch (_) { return null; }
}

export default function RolePrompt() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const checked = useRef('');   // the phone number already checked this page load

  const check = useCallback(async () => {
    const p = phone10();
    if (p.length !== 10 || checked.current === p) return;
    checked.current = p;
    const cache = readCache();
    if (cache && cache.phone === p && cache.role) return;            // already chose
    if (localStorage.getItem('rp_role_skip') === p) return;           // skipped on this login
    try {
      const { data } = await axios.get(`${API}/user/role`, { params: { phone: p } });
      if (data && data.role) {
        localStorage.setItem('rp_user_role', JSON.stringify({ phone: p, role: data.role }));
        return;
      }
      setShow(true);
    } catch (_) { /* never block the site over this */ }
  }, []);

  useEffect(() => {
    check();
    const t = setInterval(check, 2000);                  // notices a login (no reload)
    const onStorage = () => check();
    window.addEventListener('storage', onStorage);
    return () => { clearInterval(t); window.removeEventListener('storage', onStorage); };
  }, [check]);

  const choose = async (role) => {
    const p = phone10();
    if (p.length !== 10) { setShow(false); return; }
    setBusy(role); setError('');
    try {
      await axios.post(`${API}/user/select-role`, { phoneNumber: p, role });
      localStorage.setItem('rp_user_role', JSON.stringify({ phone: p, role }));
      setDone(role);
      setTimeout(() => setShow(false), 2600);
    } catch (e) {
      setError('Could not save your choice. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const skip = () => {
    localStorage.setItem('rp_role_skip', phone10());
    setShow(false);
  };

  const card = (role, icon, title, line) => (
    <button
      type="button"
      onClick={() => choose(role)}
      disabled={!!busy}
      style={{
        flex: 1, minWidth: 0, background: '#fff', border: `2px solid ${GREEN}`, borderRadius: 14,
        padding: '18px 10px', cursor: 'pointer', color: INK, textAlign: 'center',
        opacity: busy && busy !== role ? 0.5 : 1,
      }}
    >
      <div style={{ fontSize: 34, lineHeight: 1 }}>{icon}</div>
      <div style={{ fontWeight: 700, fontSize: 17, marginTop: 8, color: GREEN }}>{busy === role ? 'Saving…' : title}</div>
      <div style={{ fontSize: 12.5, color: '#4B5563', marginTop: 4 }}>{line}</div>
    </button>
  );

  return (
    <Modal show={show} onHide={skip} centered backdrop="static" keyboard={false}>
      <Modal.Body style={{ padding: '26px 22px 18px', fontFamily: 'Inter, sans-serif' }}>
        {done ? (
          <div style={{ textAlign: 'center', padding: '8px 0' }}>
            <div style={{ fontSize: 42 }}>✅</div>
            <div style={{ fontWeight: 700, fontSize: 18, color: INK, marginTop: 6 }}>
              Thank you{done === 'owner' ? ', Owner' : ', Tenant'}!
            </div>
            <div style={{ fontSize: 14, color: '#4B5563', marginTop: 6 }}>
              We have sent you a WhatsApp message to continue
              {done === 'owner' ? ' with your property details.' : ' with what you are looking for.'}
            </div>
          </div>
        ) : (
          <>
            <div style={{ fontWeight: 700, fontSize: 19, color: INK, textAlign: 'center' }}>Welcome to Rent Pondy 👋</div>
            <div style={{ fontSize: 14, color: '#4B5563', textAlign: 'center', margin: '6px 0 18px' }}>
              Tell us who you are, so we can help you faster.
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              {card('owner', '🏠', 'Owner', 'I want to rent out my property')}
              {card('tenant', '🔑', 'Tenant', 'I am looking for a home to rent')}
            </div>
            {error && <div style={{ color: '#B91C1C', fontSize: 13, textAlign: 'center', marginTop: 12 }}>{error}</div>}
            <div style={{ textAlign: 'center', marginTop: 16 }}>
              <button type="button" onClick={skip} disabled={!!busy}
                style={{ background: 'none', border: 0, color: '#6B7280', fontSize: 14, textDecoration: 'underline', cursor: 'pointer' }}>
                Skip for now
              </button>
            </div>
          </>
        )}
      </Modal.Body>
    </Modal>
  );
}
