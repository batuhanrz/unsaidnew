const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, adminOnly } = require('../middleware/auth');

// ── Tüm kullanıcıları listele (sadece admin) ──────────────
router.get('/users', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [users] = await db.query(
      `SELECT id, username, full_name, email, role, avatar_url, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: 'Kullanıcılar yüklenemedi.' });
  }
});

// ── Kullanıcı rolünü değiştir (admin ↔ user) ─────────────
router.put('/users/:id/role', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  const { role } = req.body;

  if (!['admin', 'user'].includes(role))
    return res.status(400).json({ error: 'Geçersiz rol. "admin" veya "user" olmalı.' });

  if (id === req.user.id)
    return res.status(400).json({ error: 'Kendi rolünü değiştiremezsin.' });

  const [rows] = await db.query('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });

  await db.query('UPDATE users SET role = ? WHERE id = ?', [role, id]);
  res.json({ message: `Kullanıcı rolü "${role}" olarak güncellendi.` });
});

// ── Kullanıcı sil ────────────────────────────────────────
router.delete('/users/:id', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);

  if (id === req.user.id)
    return res.status(400).json({ error: 'Kendi hesabını silemezsin.' });

  const [rows] = await db.query('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });

  await db.query('DELETE FROM users WHERE id = ?', [id]);
  res.json({ message: 'Kullanıcı silindi.' });
});

// ── Dashboard istatistikleri ─────────────────────────────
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

    // En aktif yazarlar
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

module.exports = router;


// ── Giriş logları ────────────────────────────────────────
router.get('/login-logs', authMiddleware, adminOnly, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const [logs] = await db.query(`
      SELECT ll.id, ll.ip, ll.user_agent, ll.created_at,
             u.username, u.full_name
      FROM login_logs ll
      JOIN users u ON u.id = ll.user_id
      ORDER BY ll.created_at DESC
      LIMIT ?
    `, [limit]);
    res.json(logs);
  } catch(e) {
    res.status(500).json({ error: 'Loglar yüklenemedi.' });
  }
});
