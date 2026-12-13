'use strict';
/*
 * Verstoppertje met GPS - server
 *
 * - Serveert de app (index.html, naast dit bestand)
 * - Houdt per spelcode een kamer bij (WebSocket)
 * - Verstopte spelers sturen hun locatie naar de server, maar de server geeft
 *   die alleen aan de zoeker door op de momenten dat een update aan de beurt is
 *   (standaard elke 5 minuten). Spelers zien elkaars locatie nooit.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
// 1 = echte minuten. Voor tests: TIME_SCALE=0.05 maakt 5 minuten 15 seconden.
const SCALE = Number(process.env.TIME_SCALE) || 1;
const MIN = 60000 * SCALE;

const MAX_PLAYERS = 20;
const MAX_ROOMS = 200;
const INTERVAL_OPTIONS = [1, 2, 3, 5, 10, 15];
const HIDE_OPTIONS = [1, 2, 3, 5, 10];
const HOST_GRACE_MS = 20000;
const ROOM_IDLE_MS = 30 * 60 * 1000;

const INDEX_FILE = path.join(__dirname, 'index.html');

/* ---------- HTTP: alleen de app zelf (index.html) ---------- */

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  if (urlPath !== '/' && urlPath !== '/index.html') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Niet gevonden');
  }
  fs.readFile(INDEX_FILE, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('index.html ontbreekt naast server.js');
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'geolocation=(self)',
    });
    res.end(data);
  });
});

/* ---------- Spelkamers ---------- */

const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += letters[crypto.randomInt(letters.length)];
    if (!rooms.has(code)) return code;
  }
}

function createRoom() {
  const now = Date.now();
  const room = {
    code: makeCode(),
    players: new Map(),
    hostId: null,
    seekerId: null,
    phase: 'lobby', // lobby | hiding | playing | ended
    cfg: { intervalMin: 5, hideMin: 2 },
    startedAt: 0,
    hideEnd: 0,
    nextReveal: 0,
    revealCount: 0,
    reveal: null, // { n, at, items: [...] } alleen voor de zoeker
    endedAt: 0,
    endReason: null,
    createdAt: now,
    lastActive: now,
  };
  rooms.set(room.code, room);
  return room;
}

function hidersOf(room) {
  return [...room.players.values()].filter((p) => p.id !== room.seekerId);
}

function onlinePlayers(room) {
  return [...room.players.values()].filter((p) => p.ws);
}

function viewFor(room, player) {
  const isSeeker = player.id === room.seekerId;
  return {
    type: 'state',
    now: Date.now(),
    code: room.code,
    you: player.id,
    hostId: room.hostId,
    seekerId: room.seekerId,
    phase: room.phase,
    cfg: room.cfg,
    startedAt: room.startedAt,
    hideEnd: room.hideEnd,
    nextReveal: room.nextReveal,
    endedAt: room.endedAt,
    endReason: room.endReason,
    revealCount: room.revealCount,
    revealAt: room.reveal ? room.reveal.at : 0,
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      online: !!p.ws,
      found: p.found,
      foundAt: p.foundAt,
    })),
    // Alleen de zoeker krijgt locaties te zien.
    reveal: isSeeker && room.reveal ? room.reveal : null,
  };
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players.values()) {
    if (p.ws) send(p.ws, viewFor(room, p));
  }
}

function endGame(room, reason) {
  if (room.phase !== 'hiding' && room.phase !== 'playing') return;
  room.phase = 'ended';
  room.endedAt = Date.now();
  room.endReason = reason;
  // Locaties worden niet langer bewaard zodra de ronde voorbij is.
  for (const p of room.players.values()) p.pos = null;
  room.reveal = null;
}

function checkAllFound(room) {
  if (room.phase !== 'playing') return;
  const hiders = hidersOf(room);
  if (hiders.length > 0 && hiders.every((p) => p.found)) endGame(room, 'all_found');
}

function doReveal(room, now) {
  const items = [];
  for (const p of room.players.values()) {
    if (p.id === room.seekerId || p.found) continue;
    items.push({
      id: p.id,
      name: p.name,
      pos: p.pos ? { lat: p.pos.lat, lng: p.pos.lng, acc: p.pos.acc, t: p.pos.t } : null,
    });
  }
  room.revealCount += 1;
  room.reveal = { n: room.revealCount, at: now, items };
}

function removePlayer(room, player) {
  room.players.delete(player.id);
  if (player.ws) {
    send(player.ws, { type: 'left' });
  }
  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) {
    const next = onlinePlayers(room)[0] || room.players.values().next().value;
    room.hostId = next.id;
  }
  if (room.seekerId === player.id) {
    room.seekerId = null;
    if (room.phase === 'hiding' || room.phase === 'playing') endGame(room, 'seeker_left');
  } else {
    checkAllFound(room);
    if ((room.phase === 'hiding' || room.phase === 'playing') && hidersOf(room).length === 0) {
      endGame(room, 'no_hiders');
    }
  }
  broadcast(room);
}

/* ---------- WebSocket ---------- */

const wss = new WebSocketServer({ server, maxPayload: 2048 });

function cleanName(raw) {
  const s = String(raw || '')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '')
    .trim()
    .slice(0, 20);
  return s;
}

function fail(ws, msg, fatal) {
  send(ws, { type: 'error', msg, fatal: !!fatal });
}

function handleJoin(ws, m) {
  const pid = String(m.pid || '');
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(pid)) return fail(ws, 'Ongeldige speler-id.', true);
  const name = cleanName(m.name);
  if (!name) return fail(ws, 'Vul eerst je naam in.', true);

  let room;
  if (m.create) {
    if (rooms.size >= MAX_ROOMS) return fail(ws, 'De server zit vol. Probeer het later opnieuw.', true);
    room = createRoom();
  } else {
    const code = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '');
    room = rooms.get(code);
    if (!room) return fail(ws, 'Dit spel bestaat niet (meer). Controleer de code.', true);
  }

  let player = room.players.get(pid);
  if (player) {
    if (player.ws && player.ws !== ws) {
      const old = player.ws;
      player.ws = null;
      old.ctx = null;
      old.close(4000, 'replaced');
    }
    player.name = name;
  } else {
    if (room.players.size >= MAX_PLAYERS) return fail(ws, 'Dit spel zit vol.', true);
    player = { id: pid, name, ws: null, pos: null, found: false, foundAt: 0 };
    room.players.set(pid, player);
  }
  player.ws = ws;
  ws.ctx = { room, pid };
  if (!room.hostId || !room.players.has(room.hostId)) room.hostId = pid;
  broadcast(room);
}

function handleMessage(ws, m) {
  if (m.type === 'join') return handleJoin(ws, m);
  const ctx = ws.ctx;
  if (!ctx) return;
  const room = ctx.room;
  const player = room.players.get(ctx.pid);
  if (!player || !rooms.has(room.code)) return;
  const isHost = room.hostId === player.id;

  switch (m.type) {
    case 'pos': {
      const lat = Number(m.lat);
      const lng = Number(m.lng);
      if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return;
      const acc = Math.min(99999, Math.max(0, Number(m.acc) || 0));
      const age = Math.min(10 * 60 * 1000, Math.max(0, Number(m.age) || 0));
      if (room.phase !== 'hiding' && room.phase !== 'playing' && room.phase !== 'lobby') return;
      player.pos = { lat, lng, acc: Math.round(acc), t: Date.now() - age };
      return; // geen broadcast: locaties gaan alleen mee bij een reveal
    }
    case 'config': {
      if (!isHost || room.phase !== 'lobby') return;
      const i = Number(m.intervalMin);
      const h = Number(m.hideMin);
      if (INTERVAL_OPTIONS.includes(i)) room.cfg.intervalMin = i;
      if (HIDE_OPTIONS.includes(h)) room.cfg.hideMin = h;
      return broadcast(room);
    }
    case 'seeker': {
      if (!isHost || room.phase !== 'lobby') return;
      const id = String(m.id || '');
      if (!room.players.has(id)) return;
      room.seekerId = id;
      return broadcast(room);
    }
    case 'start': {
      if (!isHost || room.phase !== 'lobby') return;
      const online = onlinePlayers(room);
      if (online.length < 2) return fail(ws, 'Je hebt minstens 2 spelers nodig.');
      if (!room.seekerId || !room.players.has(room.seekerId)) {
        room.seekerId = online[crypto.randomInt(online.length)].id;
      }
      const now = Date.now();
      for (const p of room.players.values()) {
        p.found = false;
        p.foundAt = 0;
      }
      room.phase = 'hiding';
      room.startedAt = now;
      room.hideEnd = now + room.cfg.hideMin * MIN;
      room.nextReveal = room.hideEnd + room.cfg.intervalMin * MIN;
      room.revealCount = 0;
      room.reveal = null;
      room.endedAt = 0;
      room.endReason = null;
      return broadcast(room);
    }
    case 'found': {
      if (room.phase !== 'playing') return;
      let target = null;
      if (player.id === room.seekerId) {
        target = room.players.get(String(m.id || ''));
      } else {
        target = player; // een verstopte speler meldt zichzelf gevonden
      }
      if (!target || target.id === room.seekerId || target.found) return;
      target.found = true;
      target.foundAt = Date.now();
      checkAllFound(room);
      return broadcast(room);
    }
    case 'end': {
      if (!isHost) return;
      endGame(room, 'host');
      return broadcast(room);
    }
    case 'again': {
      if (!isHost || room.phase !== 'ended') return;
      room.phase = 'lobby';
      room.seekerId = null;
      room.reveal = null;
      room.revealCount = 0;
      room.startedAt = room.hideEnd = room.nextReveal = room.endedAt = 0;
      room.endReason = null;
      for (const p of room.players.values()) {
        p.found = false;
        p.foundAt = 0;
        p.pos = null;
      }
      return broadcast(room);
    }
    case 'leave': {
      send(ws, { type: 'left' });
      ws.ctx = null;
      player.ws = null;
      removePlayer(room, player);
      return;
    }
    default:
      return;
  }
}

wss.on('connection', (ws, req) => {
  // Alleen verbindingen vanaf dezelfde site toestaan.
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return ws.close(1008, 'origin');
    } catch {
      return ws.close(1008, 'origin');
    }
  }

  ws.isAlive = true;
  ws.ctx = null;
  ws.msgCount = 0;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (data) => {
    ws.msgCount += 1;
    let m;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    try {
      handleMessage(ws, m);
    } catch (err) {
      console.error('Fout bij bericht', m.type, err);
    }
  });

  ws.on('close', () => {
    const ctx = ws.ctx;
    if (!ctx) return;
    const { room, pid } = ctx;
    const player = room.players.get(pid);
    if (player && player.ws === ws) {
      player.ws = null;
      player.lastSeen = Date.now();
      if (rooms.has(room.code)) broadcast(room);
    }
  });

  ws.on('error', () => {});
});

/* ---------- Timers ---------- */

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    let changed = false;

    if (room.phase === 'hiding' && now >= room.hideEnd) {
      room.phase = 'playing';
      changed = true;
    }
    if (room.phase === 'playing' && now >= room.nextReveal) {
      doReveal(room, now);
      const step = room.cfg.intervalMin * MIN;
      while (room.nextReveal <= now) room.nextReveal += step;
      changed = true;
    }

    // Host weg? Geef de rol na een korte pauze door aan iemand die online is.
    const host = room.players.get(room.hostId);
    if (host && !host.ws && host.lastSeen && now - host.lastSeen > HOST_GRACE_MS) {
      const next = onlinePlayers(room)[0];
      if (next) {
        room.hostId = next.id;
        changed = true;
      }
    }

    if (changed) broadcast(room);

    if (onlinePlayers(room).length === 0 && now - room.lastActive > ROOM_IDLE_MS) {
      rooms.delete(room.code);
    }
  }
}, 500);

// Verbroken verbindingen opruimen
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, 25000);

// Eenvoudige rem tegen spam: te veel berichten per seconde = verbinding weg.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.msgCount > 40) ws.terminate();
    ws.msgCount = 0;
  }
}, 1000);

server.listen(PORT, () => {
  console.log(`Verstoppertje draait op poort ${PORT}` + (SCALE !== 1 ? ` (TIME_SCALE=${SCALE})` : ''));
});
