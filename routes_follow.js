const router = require('express').Router();
const db     = require('./config/db');
const { authMiddleware } = require('./middleware/auth');
const { sendFollowAlert } = require('./mailer');

// Bildirim oluştur (internal helper)
async function createNotif(userId, fromUserId, type, postId, message) {
  if (userId === fromUserId) return; // Kendi aksiyonuna bildirim gitmesin
  try {
    await db.query(
      'INSERT INTO notifications (user_id, from_user_id, type, post_id, message) VALUES (?,?,?,?,?)',
      [userId, fromUserId, type, postId || null, message || null]
    );
  } catch(e) {}
}
module.exports.createNotif = createNotif;

// ── TAKİP ET / BIRAК ─────────────────────────────────────
router.post('/users/:id/follow', authMiddleware, async (req, res) => {
  const followingId = parseInt(req.params.id);
  const followerId  = req.user.id;

  if (followerId === followingId)
    return res.status(400).json({ error: 'Kendini takip edemezsin.' });

  const [existing] = await db.query(
    'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  if (existing.length) {
    // Takibi bırak
    await db.query('DELETE FROM follows WHERE follower_id = ? AND following_id = ?', [followerId, followingId]);
    return res.json({ following: false, message: 'Takip bırakıldı.' });
  }

  // Takip et
  await db.query('INSERT INTO follows (follower_id, following_id) VALUES (?,?)', [followerId, followingId]);
  // Takip edilene +1 puan
  await db.query('UPDATE users SET points = COALESCE(points, 0) + 1 WHERE id = ?', [followingId]).catch(()=>{});

  // Bildirim gönder
  const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [followerId]);
  const fromName = from ? (from.full_name || from.username) : 'Biri';
  await createNotif(followingId, followerId, 'follow', null, `${fromName} seni takip etmeye başladı.`);

  // Mail bildirimi
  try {
    const [[toUser]] = await db.query('SELECT email, full_name, username FROM users WHERE id = ?', [followingId]);
    if (toUser) {
      sendFollowAlert({
        toEmail: toUser.email,
        toName:  toUser.full_name || toUser.username,
        fromName
      }).catch(() => {});
    }
  } catch(e) {}

  res.json({ following: true, message: 'Takip edildi.' });
});

// ── TAKİP DURUMU ─────────────────────────────────────────
router.get('/users/:id/follow-status', authMiddleware, async (req, res) => {
  const followingId = parseInt(req.params.id);
  const followerId  = req.user.id;
  const [rows] = await db.query(
    'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );
  res.json({ following: rows.length > 0 });
});

// ── TAKİPÇİLER / TAKİP EDİLENLER ─────────────────────────
router.get('/users/:id/followers', async (req, res) => {
  const [rows] = await db.query(`
    SELECT u.id, u.username, u.full_name, u.avatar_url
    FROM follows f JOIN users u ON u.id = f.follower_id
    WHERE f.following_id = ? ORDER BY f.created_at DESC
  `, [req.params.id]);
  res.json(rows);
});

router.get('/users/:id/following', async (req, res) => {
  const [rows] = await db.query(`
    SELECT u.id, u.username, u.full_name, u.avatar_url
    FROM follows f JOIN users u ON u.id = f.following_id
    WHERE f.follower_id = ? ORDER BY f.created_at DESC
  `, [req.params.id]);
  res.json(rows);
});

// ── BİLDİRİMLER ──────────────────────────────────────────
router.get('/notifications', authMiddleware, async (req, res) => {
  try {
    const [notifs] = await db.query(`
      SELECT n.id, n.type, n.message, n.is_read, n.created_at,
             n.post_id, p.title AS post_title, p.slug AS post_slug,
             u.username AS from_username, u.full_name AS from_name
      FROM notifications n
      LEFT JOIN users u ON u.id = n.from_user_id
      LEFT JOIN posts p ON p.id = n.post_id
      WHERE n.user_id = ?
      ORDER BY n.created_at DESC
      LIMIT 30
    `, [req.user.id]);
    res.json(notifs);
  } catch(e) {
    res.status(500).json({ error: 'Bildirimler yüklenemedi.' });
  }
});

// ── OKUNMAMIS BILDIRIM SAYISI ─────────────────────────────
router.get('/notifications/unread-count', authMiddleware, async (req, res) => {
  try {
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0',
      [req.user.id]
    );
    res.json({ count });
  } catch(e) {
    res.json({ count: 0 });
  }
});

// ── TÜMÜNÜ OKUNDU İŞARETLE ───────────────────────────────
router.put('/notifications/read-all', authMiddleware, async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
  res.json({ message: 'Tümü okundu.' });
});

// ── TEKİL BİLDİRİM OKUNDU ────────────────────────────────
router.put('/notifications/:id/read', authMiddleware, async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ message: 'Okundu.' });
});

module.exports = router;
