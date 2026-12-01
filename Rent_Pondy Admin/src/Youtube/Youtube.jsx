// Communication > YouTube — connect the channel, see its videos and stats,
// read and moderate comments. Admin-only; all calls go through ytApi (/yt/*).
//
// No posting/upload here — that is the separate automation project. This is
// the manual panel: connect, list, reply, hide.

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Spinner, Form, Modal } from 'react-bootstrap';
import { ytGet, ytPost, autoGet, autoPost } from './ytApi';

const card = { background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: 16, marginBottom: 16 };
const fmtNum = (n) => (Number(n) || 0).toLocaleString('en-IN');
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

export default function Youtube() {
  const [cfg, setCfg] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null); // { type, text }

  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);

  const [videos, setVideos] = useState([]);
  const [vNext, setVNext] = useState('');
  const [vLoading, setVLoading] = useState(false);

  const [cmVideo, setCmVideo] = useState(null);
  const [threads, setThreads] = useState([]);
  const [cmNext, setCmNext] = useState('');
  const [cmLoading, setCmLoading] = useState(false);
  const [replyText, setReplyText] = useState({});

  const [tab, setTab] = useState('manual');
  const [auto, setAuto] = useState(null);
  const [autoForm, setAutoForm] = useState(null);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoBusy, setAutoBusy] = useState('');
  const [preview, setPreview] = useState(null);
  const [runRes, setRunRes] = useState(null);
  const [log, setLog] = useState([]);

  const loadCfg = useCallback(async () => {
    try { const c = await ytGet('/config'); setCfg(c); setErr(''); return c; }
    catch (e) { setErr(e.message); return null; }
  }, []);

  const loadVideos = useCallback(async (pageToken) => {
    setVLoading(true);
    try {
      const d = await ytGet('/videos', pageToken ? { pageToken } : undefined);
      setVideos((prev) => (pageToken ? [...prev, ...d.videos] : d.videos));
      setVNext(d.nextPageToken || '');
    } catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setVLoading(false); }
  }, []);

  const loadAuto = useCallback(async () => {
    try { const r = await autoGet('/config'); setAuto(r.auto); setAutoForm(r.auto); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
  }, []);

  useEffect(() => {
    (async () => {
      const c = await loadCfg();
      // Flags the OAuth callback appends when it redirects back here.
      const q = new URLSearchParams(window.location.search);
      if (q.get('yt') === 'connected') setMsg({ type: 'success', text: 'YouTube channel connected ✓' });
      else if (q.get('yt') === 'error') setMsg({ type: 'danger', text: 'Connect failed: ' + (q.get('msg') || '') });
      if (q.get('yt')) {
        q.delete('yt'); q.delete('msg');
        window.history.replaceState({}, '', window.location.pathname + (q.toString() ? '?' + q.toString() : ''));
      }
      if (c && c.connected) loadVideos();
    })();
  }, [loadCfg, loadVideos]);

  useEffect(() => { if (tab === 'auto' && !auto) loadAuto(); }, [tab, auto, loadAuto]);

  async function saveKeys() {
    setSaving(true);
    try {
      await ytPost('/settings', { clientId: clientId.trim(), clientSecret: clientSecret.trim() });
      setClientSecret('');
      setMsg({ type: 'success', text: 'Saved. Now click "Connect your channel".' });
      await loadCfg();
    } catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setSaving(false); }
  }

  async function connect() {
    setBusy(true);
    try { const r = await ytGet('/auth-url', { return: window.location.href }); window.location.href = r.url; }
    catch (e) { setMsg({ type: 'danger', text: e.message }); setBusy(false); }
  }

  async function disconnect() {
    if (!window.confirm('Disconnect this YouTube channel? You can reconnect anytime.')) return;
    setBusy(true);
    try { await ytPost('/disconnect', {}); setVideos([]); setVNext(''); await loadCfg(); setMsg({ type: 'info', text: 'Disconnected.' }); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setBusy(false); }
  }

  async function refreshChannel() {
    setBusy(true);
    try { await ytPost('/refresh-channel', {}); await loadCfg(); loadVideos(); setMsg({ type: 'success', text: 'Channel stats refreshed.' }); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setBusy(false); }
  }

  const loadComments = useCallback(async (videoId, pageToken) => {
    setCmLoading(true);
    try {
      const d = await ytGet('/comments', { videoId, ...(pageToken ? { pageToken } : {}) });
      setThreads((prev) => (pageToken ? [...prev, ...d.threads] : d.threads));
      setCmNext(d.nextPageToken || '');
    } catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setCmLoading(false); }
  }, []);

  function openComments(v) {
    setCmVideo(v); setThreads([]); setCmNext(''); setReplyText({});
    loadComments(v.id);
  }

  async function sendReply(parentId) {
    const text = (replyText[parentId] || '').trim();
    if (!text) return;
    try {
      await ytPost('/comment/reply', { parentId, text });
      setReplyText((s) => ({ ...s, [parentId]: '' }));
      setMsg({ type: 'success', text: 'Reply posted ✓' });
      if (cmVideo) loadComments(cmVideo.id);
    } catch (e) { setMsg({ type: 'danger', text: e.message }); }
  }

  async function hideComment(id) {
    if (!window.confirm('Hide this comment from your video? (reversible in YouTube Studio)')) return;
    try { await ytPost('/comment/hide', { commentId: id }); setMsg({ type: 'success', text: 'Comment hidden.' }); if (cmVideo) loadComments(cmVideo.id); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
  }

  // ── Auto-publish handlers ──
  const setF = (k, v) => setAutoForm((s) => ({ ...s, [k]: v }));
  async function saveAuto() {
    setAutoSaving(true);
    try { const r = await autoPost('/settings', autoForm); setAuto(r.auto); setAutoForm(r.auto); setMsg({ type: 'success', text: 'Settings saved ✓' }); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setAutoSaving(false); }
  }
  async function doPreview() {
    setAutoBusy('preview'); setPreview(null);
    try { const r = await autoPost('/preview', { cards: autoForm.cardsPerShort, voice: !!autoForm.voiceOn, music: !!autoForm.musicOn }); setPreview(r); setMsg({ type: 'success', text: 'Preview built (' + r.cards + ' cards) — nothing uploaded.' }); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setAutoBusy(''); }
  }
  async function doRunOnce() {
    if (!window.confirm('Run one cycle now?\n\nIf Auto-publish + Shorts are ON and the channel is connected, this will BUILD AND UPLOAD one Short to YouTube right now.')) return;
    setAutoBusy('run'); setRunRes(null);
    try { const r = await autoPost('/run-once', {}); setRunRes(r.result); await loadAuto(); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
    finally { setAutoBusy(''); }
  }
  async function loadLog() {
    try { const r = await autoGet('/log'); setLog(r.items || []); }
    catch (e) { setMsg({ type: 'danger', text: e.message }); }
  }

  const connected = cfg && cfg.connected;
  const configured = cfg && cfg.configured;
  const ch = cfg && cfg.channel;

  return (
    <div style={{ padding: '18px 20px', maxWidth: 1100 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>▶️ YouTube</h2>
        {connected && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <Button size="sm" variant="outline-secondary" disabled={busy} onClick={refreshChannel}>↻ Refresh</Button>
            <Button size="sm" variant="outline-danger" disabled={busy} onClick={disconnect}>Disconnect</Button>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 6, marginBottom: 14, borderBottom: '1px solid #e5e7eb', paddingBottom: 10 }}>
        <Button size="sm" variant={tab === 'manual' ? 'primary' : 'outline-primary'} onClick={() => setTab('manual')}>Channel &amp; comments</Button>
        <Button size="sm" variant={tab === 'auto' ? 'primary' : 'outline-primary'} onClick={() => setTab('auto')}>⚡ Auto-publish</Button>
      </div>

      {msg && <Alert variant={msg.type} dismissible onClose={() => setMsg(null)} style={{ fontSize: 13 }}>{msg.text}</Alert>}
      {err && <Alert variant="danger" style={{ fontSize: 13 }}>Could not reach the server: {err}</Alert>}
      {cfg && cfg.lastError ? <Alert variant="warning" style={{ fontSize: 13 }}>Last error from YouTube: {cfg.lastError}</Alert> : null}
      {!cfg && !err && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Spinner size="sm" animation="border" /> Loading…</div>}

      {tab === 'manual' && (<>
      {/* Connection / settings */}
      {cfg && !connected && (
        <div style={card}>
          <h5 style={{ marginTop: 0 }}>Connect your YouTube channel</h5>
          <p style={{ fontSize: 13, color: '#64748b' }}>
            Paste the <b>Google OAuth Client ID &amp; Secret</b> from your Google Cloud project
            (with <b>YouTube Data API v3</b> enabled). Then click Connect and sign in with the Google account that owns the channel.
          </p>
          <div style={{ fontSize: 12, background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, padding: '8px 10px', marginBottom: 12 }}>
            In Google Cloud → Credentials → your OAuth client, add this exact <b>Authorized redirect URI</b>:<br />
            <code style={{ userSelect: 'all' }}>{cfg.redirectUri}</code>
          </div>
          <Form.Group className="mb-2">
            <Form.Label style={{ fontSize: 12, fontWeight: 600 }}>Client ID</Form.Label>
            <Form.Control size="sm" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={cfg.clientIdMask || 'xxxx.apps.googleusercontent.com'} />
          </Form.Group>
          <Form.Group className="mb-3">
            <Form.Label style={{ fontSize: 12, fontWeight: 600 }}>
              Client Secret {configured && <span style={{ color: '#16a34a' }}>— saved (leave blank to keep)</span>}
            </Form.Label>
            <Form.Control size="sm" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="GOCSPX-…" />
          </Form.Group>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="primary" disabled={saving || !clientId.trim()} onClick={saveKeys}>{saving ? 'Saving…' : 'Save keys'}</Button>
            {configured && <Button size="sm" variant="success" disabled={busy} onClick={connect}>{busy ? 'Opening…' : 'Connect your channel →'}</Button>}
          </div>
        </div>
      )}

      {/* Channel header */}
      {connected && ch && (
        <div style={{ ...card, display: 'flex', gap: 16, alignItems: 'center' }}>
          {ch.thumb && <img src={ch.thumb} alt="" style={{ width: 64, height: 64, borderRadius: '50%' }} />}
          <div>
            <div style={{ fontWeight: 700, fontSize: 18 }}>
              {ch.title}{ch.customUrl && <span style={{ fontSize: 13, color: '#64748b', fontWeight: 400 }}> · {ch.customUrl}</span>}
            </div>
            <div style={{ display: 'flex', gap: 18, marginTop: 6, fontSize: 13 }}>
              <span><b>{fmtNum(ch.subscriberCount)}</b> subscribers</span>
              <span><b>{fmtNum(ch.videoCount)}</b> videos</span>
              <span><b>{fmtNum(ch.viewCount)}</b> views</span>
            </div>
          </div>
          {ch.id && <a href={'https://www.youtube.com/channel/' + ch.id} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 'auto', fontSize: 13 }}>Open on YouTube ↗</a>}
        </div>
      )}

      {/* Videos */}
      {connected && (
        <div style={card}>
          <h5 style={{ marginTop: 0 }}>Videos</h5>
          {vLoading && !videos.length ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Spinner size="sm" animation="border" /> Loading videos…</div>
          ) : !videos.length ? (
            <div style={{ color: '#64748b', fontSize: 13 }}>No videos on this channel yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {videos.map((v) => (
                <div key={v.id} style={{ display: 'flex', gap: 12, alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: 10 }}>
                  {v.thumb && <img src={v.thumb} alt="" style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8, background: '#eee' }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{v.title}</div>
                    <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>
                      {fmtDate(v.publishedAt)} · {fmtNum(v.views)} views · {fmtNum(v.likes)} likes · {fmtNum(v.comments)} comments
                      {v.privacy && v.privacy !== 'public' ? ' · ' + v.privacy : ''}
                    </div>
                  </div>
                  <Button size="sm" variant="outline-primary" onClick={() => openComments(v)}>💬 Comments</Button>
                  <a href={v.url} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-outline-secondary">Watch ↗</a>
                </div>
              ))}
              {vNext && (
                <div><Button size="sm" variant="outline-secondary" disabled={vLoading} onClick={() => loadVideos(vNext)}>{vLoading ? 'Loading…' : 'Load more'}</Button></div>
              )}
            </div>
          )}
        </div>
      )}

      </>)}

      {/* Auto-publish tab */}
      {tab === 'auto' && (
        !autoForm ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Spinner size="sm" animation="border" /> Loading…</div>
        ) : (
          <>
            {!auto.connected && (
              <Alert variant="warning" style={{ fontSize: 13 }}>
                Connect your channel in the <b>Channel &amp; comments</b> tab first. Auto-publish also needs upload permission — if you connected before this feature was added, <b>Disconnect and Connect again</b> to grant it.
              </Alert>
            )}

            <div style={card}>
              <h5 style={{ marginTop: 0 }}>⚡ Auto-publish — status</h5>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: 13 }}>
                <span>Channel: <b style={{ color: auto.connected ? '#16a34a' : '#dc2626' }}>{auto.connected ? 'connected' : 'not connected'}</b></span>
                <span>Master: <b>{auto.autoOn ? 'ON' : 'OFF'}</b></span>
                <span>Shorts: <b>{auto.shortsOn ? 'ON' : 'OFF'}</b></span>
                <span>Uploaded today: <b>{auto.uploadedToday}</b></span>
                <span>Fresh pool: <b>{auto.poolFresh}</b> listings</span>
                {auto.lastUploadAt && <span>Last upload: {fmtDate(auto.lastUploadAt)}</span>}
              </div>
              {auto.lastError ? <div style={{ color: '#b45309', fontSize: 12, marginTop: 8 }}>Last error: {auto.lastError}</div> : null}
              {auto.quotaParkedTill && new Date(auto.quotaParkedTill) > new Date() ? <div style={{ color: '#b45309', fontSize: 12, marginTop: 4 }}>Quota parked until {new Date(auto.quotaParkedTill).toLocaleString('en-IN')}</div> : null}
            </div>

            <div style={card}>
              <h5 style={{ marginTop: 0 }}>Switches</h5>
              <p style={{ fontSize: 12, color: '#64748b', marginTop: -4 }}>Nothing posts unless <b>both</b> Master and Shorts are ON. Start small.</p>
              <Form.Check type="switch" id="autoOn" label="Master — allow automatic uploads" checked={!!autoForm.autoOn} onChange={(e) => setF('autoOn', e.target.checked)} />
              <Form.Check type="switch" id="shortsOn" label="Shorts — post vertical Shorts from listings" checked={!!autoForm.shortsOn} onChange={(e) => setF('shortsOn', e.target.checked)} className="mt-2" />
              <div style={{ display: 'flex', gap: 20, marginTop: 12, flexWrap: 'wrap' }}>
                <Form.Group>
                  <Form.Label style={{ fontSize: 12, fontWeight: 600 }}>Shorts per day</Form.Label>
                  <Form.Select size="sm" style={{ width: 90 }} value={autoForm.shortsPerDay} onChange={(e) => setF('shortsPerDay', +e.target.value)}>
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                  </Form.Select>
                </Form.Group>
                <Form.Group>
                  <Form.Label style={{ fontSize: 12, fontWeight: 600 }}>Listings per Short</Form.Label>
                  <Form.Select size="sm" style={{ width: 90 }} value={autoForm.cardsPerShort} onChange={(e) => setF('cardsPerShort', +e.target.value)}>
                    {[3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}</option>)}
                  </Form.Select>
                </Form.Group>
                <Form.Group style={{ flex: 1, minWidth: 220 }}>
                  <Form.Label style={{ fontSize: 12, fontWeight: 600 }}>Office call / WhatsApp number (shown on video)</Form.Label>
                  <Form.Control size="sm" value={autoForm.officePhone || ''} onChange={(e) => setF('officePhone', e.target.value)} />
                </Form.Group>
              </div>
              <div style={{ display: 'flex', gap: 24, marginTop: 14, flexWrap: 'wrap' }}>
                <Form.Check type="switch" id="voiceOn" label="Voice-over (AI narration — small cost per video)" checked={!!autoForm.voiceOn} onChange={(e) => setF('voiceOn', e.target.checked)} />
                <Form.Check type="switch" id="musicOn" label="Background music" checked={!!autoForm.musicOn} onChange={(e) => setF('musicOn', e.target.checked)} />
              </div>
              <div style={{ marginTop: 12, fontSize: 12, color: '#94a3b8' }}>Coming next (greyed out): evening round-up, Facebook &amp; Instagram repost, YouTube Live.</div>
              <div style={{ display: 'flex', gap: 16, marginTop: 6 }}>
                <Form.Check type="switch" id="eveningOn" label="Evening video" disabled checked={false} readOnly />
                <Form.Check type="switch" id="fbOn" label="Facebook" disabled checked={false} readOnly />
                <Form.Check type="switch" id="igOn" label="Instagram" disabled checked={false} readOnly />
              </div>
              <Button size="sm" variant="primary" className="mt-3" disabled={autoSaving} onClick={saveAuto}>{autoSaving ? 'Saving…' : 'Save switches'}</Button>
            </div>

            <div style={card}>
              <h5 style={{ marginTop: 0 }}>Try it</h5>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <Button size="sm" variant="outline-success" disabled={autoBusy === 'preview'} onClick={doPreview}>{autoBusy === 'preview' ? 'Building…' : '🎬 Build preview (no upload)'}</Button>
                <Button size="sm" variant="outline-danger" disabled={autoBusy === 'run'} onClick={doRunOnce}>{autoBusy === 'run' ? 'Running…' : '▶️ Run once now'}</Button>
                <Button size="sm" variant="outline-secondary" onClick={loadLog}>Show recent log</Button>
              </div>
              {preview && (
                <div style={{ marginTop: 12, fontSize: 13 }}>
                  Built from {preview.cards} listings — nothing uploaded:
                  <div style={{ display: 'flex', gap: 12, marginTop: 6, alignItems: 'flex-start' }}>
                    {preview.thumbUrl && <img src={preview.thumbUrl} alt="" style={{ width: 90, borderRadius: 8, border: '1px solid #e5e7eb' }} />}
                    <video src={preview.videoUrl} controls style={{ width: 240, borderRadius: 8, background: '#000' }} />
                  </div>
                  <a href={preview.videoUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12 }}>Open video ↗</a>
                </div>
              )}
              {runRes && <div style={{ marginTop: 10, fontSize: 12, color: '#475569' }}>Result: <code>{JSON.stringify(runRes)}</code></div>}
              {log.length > 0 && (
                <div style={{ marginTop: 12, overflowX: 'auto' }}>
                  <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                    <thead><tr style={{ textAlign: 'left', color: '#64748b' }}><th>When</th><th>Kind</th><th>Listings</th><th>Status</th><th>Video</th></tr></thead>
                    <tbody>
                      {log.map((r) => (
                        <tr key={r._id} style={{ borderTop: '1px solid #f1f5f9' }}>
                          <td>{fmtDate(r.createdAt)}</td><td>{r.kind}</td>
                          <td>{(r.rentIds || []).map((x) => '#' + x).join(' ')}</td>
                          <td style={{ color: r.status === 'uploaded' ? '#16a34a' : r.status === 'failed' ? '#dc2626' : '#64748b' }}>{r.status}{r.error ? ' — ' + r.error : ''}</td>
                          <td>{r.youtubeId ? <a href={'https://youtu.be/' + r.youtubeId} target="_blank" rel="noopener noreferrer">watch ↗</a> : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )
      )}

      {/* Comments modal */}
      <Modal show={!!cmVideo} onHide={() => setCmVideo(null)} size="lg" scrollable>
        <Modal.Header closeButton><Modal.Title style={{ fontSize: 16 }}>Comments — {cmVideo && cmVideo.title}</Modal.Title></Modal.Header>
        <Modal.Body>
          {cmLoading && !threads.length ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Spinner size="sm" animation="border" /> Loading…</div>
          ) : !threads.length ? (
            <div style={{ color: '#64748b', fontSize: 13 }}>No comments.</div>
          ) : (
            threads.map((t) => (
              <div key={t.id} style={{ borderBottom: '1px solid #f1f5f9', padding: '10px 0' }}>
                <div style={{ display: 'flex', gap: 10 }}>
                  {t.authorImg && <img src={t.authorImg} alt="" style={{ width: 32, height: 32, borderRadius: '50%' }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13 }}>
                      <b>{t.author}</b> <span style={{ color: '#94a3b8', fontSize: 11 }}>{fmtDate(t.publishedAt)} · {fmtNum(t.likes)} likes</span>
                    </div>
                    <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', marginTop: 2 }}>{t.text}</div>
                    {t.replies && t.replies.map((r) => (
                      <div key={r.id} style={{ marginTop: 6, marginLeft: 12, paddingLeft: 10, borderLeft: '2px solid #e2e8f0' }}>
                        <div style={{ fontSize: 12 }}><b>{r.author}</b> <span style={{ color: '#94a3b8', fontSize: 11 }}>{fmtDate(r.publishedAt)}</span></div>
                        <div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{r.text}</div>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                      <Form.Control
                        size="sm" placeholder="Reply…" value={replyText[t.id] || ''}
                        onChange={(e) => setReplyText((s) => ({ ...s, [t.id]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendReply(t.id); } }}
                      />
                      <Button size="sm" variant="primary" onClick={() => sendReply(t.id)} disabled={!(replyText[t.id] || '').trim()}>Reply</Button>
                      <Button size="sm" variant="outline-danger" onClick={() => hideComment(t.id)} title="Hide from video">Hide</Button>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
          {cmNext && (
            <div style={{ marginTop: 10 }}>
              <Button size="sm" variant="outline-secondary" disabled={cmLoading} onClick={() => loadComments(cmVideo.id, cmNext)}>{cmLoading ? 'Loading…' : 'Load more comments'}</Button>
            </div>
          )}
        </Modal.Body>
      </Modal>
    </div>
  );
}
