// Autobot > WhatsApp AI Agent (owner, 15 Dec 2026) — the AI that talks to
// customers on the shared WhatsApp number, PM Matrimony's AI agent ported.
// The page itself is AiAgentPanel.jsx (shared with the Pondy Property and
// Pondy Job admins); Rent Pondy's admin runs the agent's server, so it sees
// all three businesses and the settings they share.

import React from 'react';
import AiAgentPanel from './AiAgentPanel';
import { sgRequest } from './sgApi';

const call = (method, path, opts) => sgRequest(method, '/ai' + path, opts);
const BRANDS = [
  { key: 'rent', label: 'Rent Pondy' },
  { key: 'pp', label: 'Pondy Property' },
  { key: 'job', label: 'Pondy Job' },
];

export default function SgAiAgent() {
  return <AiAgentPanel call={call} brands={BRANDS} />;
}
