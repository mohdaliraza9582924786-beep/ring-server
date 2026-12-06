const express = require("express");
const admin = require("firebase-admin");
const fs = require("fs");

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

const FILE = "/tmp/devices.json";
let rooms = {};
try { rooms = JSON.parse(fs.readFileSync(FILE)); } catch {}
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(rooms)); } catch {} };
const okRoom = r => typeof r === "string" && r.length >= 6;

const app = express();
app.use(express.json());

app.get("/", (q, s) => s.send("ring server ok"));

app.post("/register", (q, s) => {
  const { room, id, name, token } = q.body || {};
  if (!okRoom(room) || !id || !token) return s.status(400).send("bad request");
  (rooms[room] ??= {})[id] = { name: name || "Phone", token, lastSeen: Date.now() };
  save();
  s.json({ ok: true });
});

app.get("/devices", (q, s) => {
  const { room, id } = q.query;
  if (!okRoom(room)) return s.status(400).send("bad request");
  const d = rooms[room] || {};
  s.json(Object.entries(d).filter(([k]) => k !== id).map(([k, v]) => ({ id: k, name: v.name, lastSeen: v.lastSeen })));
});

app.post("/ring", async (q, s) => {
  const { room, fromId, toId } = q.body || {};
  if (!okRoom(room)) return s.status(400).send("bad request");
  const d = rooms[room] || {};
  const to = d[toId], from = d[fromId];
  if (!to) return s.status(404).send("device not found");
  try {
    await admin.messaging().send({
      token: to.token,
      data: { type: "ring", sender: from ? from.name : "Someone" },
      android: { priority: "high", ttl: 60000 }
    });
    s.json({ ok: true });
    } catch (e) {
    console.error("SEND ERROR", e.code, e.message);
    if (String(e.code).includes("registration-token-not-registered")) { delete d[toId]; save(); }
    s.status(500).send("send failed: " + e.code);
  }
});

app.listen(process.env.PORT || 3000);
