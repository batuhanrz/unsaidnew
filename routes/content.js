const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, adminOnly } = require('../middleware/auth');

// ═══════════════════════════════════════
//  İPUÇLARI
// ═══════════════════════════════════════

router.get('/tips', async (req, res) => {
  const { city, country, category } = req.query;
  let where = "t.status = 'approved'";
  const params = [];

  if (city)     { where += ' AND ci.slug = ?'; params.push(city); }
  if (country)  { where += ' AND co.slug = ?'; params.push(country); }
  if (category) { where += ' AND t.category = ?'; params.push(category); }

  const [rows] = await db.query(`
    SELECT t.*, u.username, u.avatar_url,
           ci.name AS city_name, ci.slug AS city_slug,
           co.name AS country_name, co.flag_emoji
    FROM tips t
    JOIN users u ON u.id = t.author_id
    LEFT JOIN cities ci ON ci.id = t.city_id
    LEFT JOIN countries co ON co.id = t.country_id
    WHERE ${where}
    ORDER BY t.upvote_count DESC, t.created_at DESC
  `, params);

  res.json(rows);
});

// İpucu ekle (giriş yapan herkes)
router.post('/tips', authMiddleware, async (req, res) => {
  const { city_id, country_id, title, content, category, is_free, is_hidden_gem } = req.body;
  if (!title || !content) return res.status(400).json({ error: 'Başlık ve içerik zorunlu.' });

  // Admin ise direkt onaylı, değilse onay bekliyor
  const status = req.user.role === 'admin' ? 'approved' : 'pending';

  const [result] = await db.query(
    `INSERT INTO tips (author_id, city_id, country_id, title, content, category, is_free, is_hidden_gem, status)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [req.user.id, city_id||null, country_id||null, title, content, category||'diger', is_free?1:0, is_hidden_gem?1:0, status]
  );

  res.status(201).json({
    id: result.insertId, status,
    message: status === 'approved' ? 'İpucu yayınlandı!' : 'İpucun incelemeye alındı, onaylanınca yayınlanacak.'
  });
});

// İpucu oyla
router.post('/tips/:id/vote', authMiddleware, async (req, res) => {
  try {
    await db.query(
      "INSERT INTO likes (user_id, target_type, target_id) VALUES (?, 'tip', ?)",
      [req.user.id, req.params.id]
    );
    await db.query('UPDATE tips SET upvote_count = upvote_count + 1 WHERE id = ?', [req.params.id]);
    res.json({ message: 'Oylandı!' });
  } catch {
    res.status(409).json({ error: 'Zaten oyladın.' });
  }
});

// ═══════════════════════════════════════
//  YERLİ SIRLAR
// ═══════════════════════════════════════

router.get('/secrets', async (req, res) => {
  const { city } = req.query;
  let where = "s.status = 'approved'";
  const params = [];

  if (city) { where += ' AND ci.slug = ?'; params.push(city); }

  const [rows] = await db.query(`
    SELECT s.*, u.username, ci.name AS city_name, ci.slug AS city_slug
    FROM secrets s
    JOIN users u ON u.id = s.author_id
    LEFT JOIN cities ci ON ci.id = s.city_id
    WHERE ${where}
    ORDER BY s.is_verified DESC, s.upvote_count DESC
  `, params);

  res.json(rows);
});

// Sır ekle
router.post('/secrets', authMiddleware, async (req, res) => {
  const { city_id, title, description, category, address, latitude, longitude, entry_fee, best_time } = req.body;
  if (!title || !description) return res.status(400).json({ error: 'Başlık ve açıklama zorunlu.' });

  const status = req.user.role === 'admin' ? 'approved' : 'pending';

  const [result] = await db.query(
    `INSERT INTO secrets (author_id, city_id, title, description, category, address, latitude, longitude, entry_fee, best_time, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [req.user.id, city_id||null, title, description, category||'gizli', address, latitude, longitude, entry_fee, best_time, status]
  );

  res.status(201).json({ id: result.insertId, status, message: 'Sır eklendi!' });
});

// ═══════════════════════════════════════
//  ADMIN — ONAY BEKLEYENLER
// ═══════════════════════════════════════

router.get('/admin/pending', authMiddleware, adminOnly, async (req, res) => {
  const [tips] = await db.query(
    "SELECT t.*, u.username FROM tips t JOIN users u ON u.id = t.author_id WHERE t.status = 'pending'"
  );
  const [secrets] = await db.query(
    "SELECT s.*, u.username FROM secrets s JOIN users u ON u.id = s.author_id WHERE s.status = 'pending'"
  );
  res.json({ tips, secrets });
});

router.put('/admin/tips/:id', authMiddleware, adminOnly, async (req, res) => {
  const { status } = req.body; // 'approved' veya 'rejected'
  await db.query('UPDATE tips SET status = ? WHERE id = ?', [status, req.params.id]);
  res.json({ message: `İpucu ${status === 'approved' ? 'onaylandı' : 'reddedildi'}.` });
});

router.put('/admin/secrets/:id', authMiddleware, adminOnly, async (req, res) => {
  const { status } = req.body;
  await db.query('UPDATE secrets SET status = ?, is_verified = ? WHERE id = ?',
    [status, status === 'approved' ? 1 : 0, req.params.id]);
  res.json({ message: `Sır ${status === 'approved' ? 'onaylandı' : 'reddedildi'}.` });
});

module.exports = router;
