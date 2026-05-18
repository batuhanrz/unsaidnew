const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, adminOnly } = require('../middleware/auth');

// ── Tüm kullanıcıları listele ─────────────────────────────
router.get('/users', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [users] = await db.query(
      `SELECT id, username, full_name, email, role, avatar_url, is_suspended, is_unsubscribed, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: 'Kullanıcılar yüklenemedi.' });
  }
});

// ── Kullanıcı rolünü değiştir ─────────────────────────────
router.put('/users/:id/role', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  const { role } = req.body;
  if (!['admin', 'user'].includes(role))
    return res.status(400).json({ error: 'Geçersiz rol.' });
  if (id === req.user.id)
    return res.status(400).json({ error: 'Kendi rolünü değiştiremezsin.' });
  const [rows] = await db.query('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
  await db.query('UPDATE users SET role = ? WHERE id = ?', [role, id]);
  res.json({ message: `Kullanıcı rolü "${role}" olarak güncellendi.` });
});

// ── Kullanıcı askıya al / aktifleştir ────────────────────
router.put('/users/:id/suspend', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  if (id === req.user.id)
    return res.status(400).json({ error: 'Kendi hesabını askıya alamazsın.' });
  const { suspend } = req.body;
  const [rows] = await db.query('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
  await db.query('UPDATE users SET is_suspended = ? WHERE id = ?', [suspend ? 1 : 0, id]);
  res.json({ ok: true, suspended: !!suspend });
});

// ── Kullanıcı sil ─────────────────────────────────────────
router.delete('/users/:id', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  if (id === req.user.id)
    return res.status(400).json({ error: 'Kendi hesabını silemezsin.' });
  const [rows] = await db.query('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
  await db.query('DELETE FROM users WHERE id = ?', [id]);
  res.json({ message: 'Kullanıcı silindi.' });
});

// ── Dashboard istatistikleri ──────────────────────────────
router.get('/stats', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [[{ countries }]] = await db.query('SELECT COUNT(*) AS countries FROM countries WHERE is_active = 1');
    const [[{ cities }]]    = await db.query('SELECT COUNT(*) AS cities FROM cities WHERE is_active = 1');
    const [[{ users }]]     = await db.query('SELECT COUNT(*) AS users FROM users');
    const [[{ posts }]]     = await db.query('SELECT COUNT(*) AS posts FROM posts WHERE status = "published"');
    const [[{ pending }]]   = await db.query('SELECT COUNT(*) AS pending FROM posts WHERE status = "pending"');
    const [[{ reported }]]  = await db.query('SELECT COUNT(*) AS reported FROM posts WHERE report_count > 0');
    const [[{ likes }]]     = await db.query('SELECT COUNT(*) AS likes FROM likes');
    const [[{ saves }]]     = await db.query('SELECT COUNT(*) AS saves FROM saves');
    const [topAuthors] = await db.query(`
      SELECT u.id, u.username, u.full_name,
             COUNT(p.id) AS post_count,
             COALESCE(SUM(lk.like_count), 0) AS like_count
      FROM users u
      LEFT JOIN posts p ON p.author_id = u.id AND p.status = 'published'
      LEFT JOIN (SELECT post_id, COUNT(*) AS like_count FROM likes GROUP BY post_id) lk ON lk.post_id = p.id
      GROUP BY u.id
      ORDER BY post_count DESC
      LIMIT 10
    `);
    res.json({ countries, cities, users, posts, pending, reported, likes, saves, topAuthors });
  } catch (err) {
    res.status(500).json({ error: 'İstatistikler yüklenemedi.' });
  }
});

// ── Giriş logları ─────────────────────────────────────────
router.get('/login-logs', authMiddleware, adminOnly, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit) || 50, 500);
    const source = req.query.source || null;
    const params = source ? [source, limit] : [limit];
    const where  = source ? 'WHERE ll.source = ?' : '';
    const [logs] = await db.query(`
      SELECT ll.id, ll.user_id, ll.ip, ll.user_agent, ll.source, ll.email_uid, ll.created_at,
             u.username, u.full_name, u.email,
             eu.username AS email_username
      FROM login_logs ll
      JOIN users u ON u.id = ll.user_id
      LEFT JOIN users eu ON eu.id = ll.email_uid
      ${where}
      ORDER BY ll.created_at DESC
      LIMIT ?
    `, params);
    res.json(logs);
  } catch(e) {
    res.status(500).json({ error: 'Loglar yüklenemedi.' });
  }
});

module.exports = router;
