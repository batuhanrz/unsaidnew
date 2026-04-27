const router = require('express').Router();
const db     = require('./config/db');
const { authMiddleware } = require('./middleware/auth');

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin yetkisi gerekli.' });
  next();
}

// ── İPUÇLARINI GETİR (public) ────────────────────────────
router.get('/tips', async (req, res) => {
  try {
    const category = req.query.category || null;
    const country  = req.query.country  || null;
    const limit    = Math.min(parseInt(req.query.limit) || 12, 50);
    const offset   = parseInt(req.query.offset) || 0;

    let conditions = ["t.status = 'approved'"];
    let params     = [];

    if (category) { conditions.push('t.category = ?'); params.push(category); }
    if (country)  { conditions.push('t.country_name = ?'); params.push(country); }

    const where = 'WHERE ' + conditions.join(' AND ');
    params.push(limit, offset);

    const [tips] = await db.query(`
      SELECT t.*, u.username, u.full_name,
             COUNT(tl.id) AS like_count
      FROM tips t
      LEFT JOIN users u ON u.id = t.author_id
      LEFT JOIN tip_likes tl ON tl.tip_id = t.id
      ${where}
      GROUP BY t.id
      ORDER BY like_count DESC, t.created_at DESC
      LIMIT ? OFFSET ?
    `, params);

    res.json(tips);
  } catch(e) {
    res.status(500).json({ error: 'İpuçları yüklenemedi.' });
  }
});

// ── TEKİL İPUCU ──────────────────────────────────────────
router.get('/tips/:id', async (req, res) => {
  try {
    const [[tip]] = await db.query(`
      SELECT t.*, u.username, u.full_name, COUNT(tl.id) AS like_count
      FROM tips t
      LEFT JOIN users u ON u.id = t.author_id
      LEFT JOIN tip_likes tl ON tl.tip_id = t.id
      WHERE t.id = ?
      GROUP BY t.id
    `, [req.params.id]);
    if (!tip) return res.status(404).json({ error: 'Bulunamadı.' });
    res.json(tip);
  } catch(e) {
    res.status(500).json({ error: 'İpucu yüklenemedi.' });
  }
});

// ── İPUCU EKLE ───────────────────────────────────────────
router.post('/tips', authMiddleware, async (req, res) => {
  const { title, content, category, country_name, city_name, emoji } = req.body;
  if (!title || !title.trim())   return res.status(400).json({ error: 'Başlık zorunlu.' });
  if (!content || !content.trim()) return res.status(400).json({ error: 'İçerik zorunlu.' });
  if (!category) return res.status(400).json({ error: 'Kategori zorunlu.' });

  try {
    const [result] = await db.query(
      `INSERT INTO tips (author_id, title, content, category, country_name, city_name, emoji, status)
       VALUES (?,?,?,?,?,?,?,'pending')`,
      [req.user.id, title.trim(), content.trim(), category, country_name?.trim()||null, city_name?.trim()||null, emoji||null]
    );
    res.status(201).json({ id: result.insertId, message: 'İpucu gönderildi, admin onayı bekleniyor.' });
  } catch(e) {
    res.status(500).json({ error: 'İpucu eklenemedi.' });
  }
});

// ── İPUCU SİL ────────────────────────────────────────────
router.delete('/tips/:id', authMiddleware, async (req, res) => {
  try {
    const [[tip]] = await db.query('SELECT author_id FROM tips WHERE id = ?', [req.params.id]);
    if (!tip) return res.status(404).json({ error: 'Bulunamadı.' });
    if (tip.author_id !== req.user.id && req.user.role !== 'admin')
      return res.status(403).json({ error: 'Yetki yok.' });
    await db.query('DELETE FROM tips WHERE id = ?', [req.params.id]);
    res.json({ message: 'İpucu silindi.' });
  } catch(e) {
    res.status(500).json({ error: 'Silinemedi.' });
  }
});

// ── BEĞEN / BEĞENİYİ GERİ AL ────────────────────────────
router.post('/tips/:id/like', authMiddleware, async (req, res) => {
  const tipId = parseInt(req.params.id);
  const userId = req.user.id;
  try {
    const [existing] = await db.query('SELECT id FROM tip_likes WHERE user_id = ? AND tip_id = ?', [userId, tipId]);
    if (existing.length) {
      await db.query('DELETE FROM tip_likes WHERE user_id = ? AND tip_id = ?', [userId, tipId]);
      const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM tip_likes WHERE tip_id = ?', [tipId]);
      return res.json({ liked: false, count });
    }
    await db.query('INSERT INTO tip_likes (user_id, tip_id) VALUES (?,?)', [userId, tipId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM tip_likes WHERE tip_id = ?', [tipId]);
    res.json({ liked: true, count });
  } catch(e) {
    res.status(500).json({ error: 'Beğeni işlemi başarısız.' });
  }
});

// ── ADMIN: TÜM İPUÇLARI ─────────────────────────────────
router.get('/admin/tips', authMiddleware, adminOnly, async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    let where = status === 'all' ? '' : 'WHERE t.status = ?';
    let params = status === 'all' ? [] : [status];

    const [tips] = await db.query(`
      SELECT t.*, u.username, u.full_name, COUNT(tl.id) AS like_count
      FROM tips t
      LEFT JOIN users u ON u.id = t.author_id
      LEFT JOIN tip_likes tl ON tl.tip_id = t.id
      ${where}
      GROUP BY t.id
      ORDER BY t.created_at DESC
    `, params);
    res.json(tips);
  } catch(e) {
    res.status(500).json({ error: 'İpuçları yüklenemedi.' });
  }
});

// ── ADMIN: ONAYLA / REDDET ───────────────────────────────
router.put('/admin/tips/:id/status', authMiddleware, adminOnly, async (req, res) => {
  const { status } = req.body;
  if (!['approved','rejected','pending'].includes(status))
    return res.status(400).json({ error: 'Geçersiz durum.' });
  try {
    await db.query('UPDATE tips SET status = ? WHERE id = ?', [status, req.params.id]);
    res.json({ message: 'Durum güncellendi.' });
  } catch(e) {
    res.status(500).json({ error: 'Güncellenemedi.' });
  }
});

module.exports = router;
