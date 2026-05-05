const router   = require('express').Router();
const db       = require('./config/db');
const webpush  = require('web-push');
const { authMiddleware } = require('./middleware/auth');

webpush.setVapidDetails(
  'mailto:batuhan@batuhanriza.com',
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

// ── SUBSCRIBE ─────────────────────────────────────────────
router.post('/push/subscribe', authMiddleware, async (req, res) => {
  const { endpoint, keys } = req.body;
  if (!endpoint || !keys || !keys.p256dh || !keys.auth)
    return res.status(400).json({ error: 'Geçersiz subscription.' });

  try {
    // Var olan subscription'ı güncelle veya yeni ekle
    await db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE p256dh = VALUES(p256dh), auth = VALUES(auth)`,
      [req.user.id, endpoint, keys.p256dh, keys.auth]
    );
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── UNSUBSCRIBE ───────────────────────────────────────────
router.delete('/push/subscribe', authMiddleware, async (req, res) => {
  try {
    await db.query('DELETE FROM push_subscriptions WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true });
  } catch(e) {
    res.json({ ok: false });
  }
});

// ── VAPID PUBLIC KEY (frontend için) ─────────────────────
router.get('/push/vapid-key', (req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
});

// ── PUSH GÖNDER (internal helper) ─────────────────────────
async function sendPushToUser(userId, payload) {
  try {
    const [subs] = await db.query(
      'SELECT * FROM push_subscriptions WHERE user_id = ?', [userId]
    );
    for (const sub of subs) {
      const subscription = {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth }
      };
      try {
        await webpush.sendNotification(subscription, JSON.stringify(payload));
      } catch(e) {
        // Subscription geçersizse sil
        if (e.statusCode === 410 || e.statusCode === 404) {
          await db.query('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        }
      }
    }
  } catch(e) {}
}

module.exports = router;
module.exports.sendPushToUser = sendPushToUser;
