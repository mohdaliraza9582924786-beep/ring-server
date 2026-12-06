const express = require("express");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();

const okRoom = r => typeof r === "string" && r.length >= 6;
const devs = room => db.collection("rooms")
  .doc(crypto.createHash("sha256").update(room).digest("hex"))
  .collection("devices");

const app = express();
app.use(express.json());

app.get("/", (q, s) => s.send("ring server ok"));

app.post("/register", async (q, s) => {
  const { room, id, name, token } = q.body || {};
  if (!okRoom(room) || !id || !token) return s.status(400).send("bad request");
  try {
    await devs(room).doc(id).set({ name: name || "Phone", token, lastSeen: Date.now() });
    s.json({ ok: true });
  } catch (e) {
    console.error("REGISTER ERROR", e.message);
    s.status(500).send("error");
  }
});

app.get("/devices", async (q, s) => {
  const { room, id } = q.query;
  if (!okRoom(room)) return s.status(400).send("bad request");
  try {
    const snap = await devs(room).get();
    s.json(snap.docs.filter(d => d.id !== id).map(d => ({ id: d.id, name: d.data().name, lastSeen: d.data().lastSeen })));
  } catch (e) {
    console.error("DEVICES ERROR", e.message);
    s.status(500).send("error");
  }
});

app.post("/ring", async (q, s) => {
  const { room, toId } = q.body || {};
  if (!okRoom(room) || !toId) return s.status(400).send("bad request");
  try {
    const ref = devs(room).doc(toId);
    const doc = await ref.get();
    if (!doc.exists) return s.status(404).send("device not found");
    try {
      await admin.messaging().send({
        token: doc.data().token,
        data: { type: "ring" },
        android: { priority: "high", ttl: 60000 }
      });
      s.json({ ok: true });
    } catch (e) {
      console.error("SEND ERROR", e.code, e.message);
      if (String(e.code).includes("registration-token-not-registered")) await ref.delete();
      s.status(500).send("send failed: " + e.code);
    }
  } catch (e) {
    console.error("RING ERROR", e.message);
    s.status(500).send("error");
  }
});

app.post("/leave", async (q, s) => {
  const { room, id } = q.body || {};
  if (!okRoom(room) || !id) return s.status(400).send("bad request");
  try {
    await devs(room).doc(id).delete();
    s.json({ ok: true });
  } catch (e) {
    console.error("LEAVE ERROR", e.message);
    s.status(500).send("error");
  }
});

app.listen(process.env.PORT || 3000);
