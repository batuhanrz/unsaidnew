const router = require('express').Router();
const db     = require('./config/db');
const { authMiddleware } = require('./middleware/auth');

// ── YAZININ LİNKLERİNİ GETİR ─────────────────────────────
router.get('/posts/:id/links', async (req, res) => {
  try {
    const [links] = await db.query(
      'SELECT * FROM post_links WHERE post_id = ? ORDER BY created_at ASC',
      [parseInt(req.params.id)]
    );
    res.json(links);
  } catch(e) {
    res.status(500).json({ error: 'Linkler yüklenemedi.' });
  }
});

// ── LİNK EKLE (sadece yazar) ─────────────────────────────
router.post('/posts/:id/links', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const { title, url, description, link_type } = req.body;

  if (!title || !title.trim()) return res.status(400).json({ error: 'Başlık zorunlu.' });
  if (!url   || !url.trim())   return res.status(400).json({ error: 'URL zorunlu.' });

  try {
    const [[post]] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
    if (!post) return res.status(404).json({ error: 'Yazı bulunamadı.' });
    if (post.author_id !== req.user.id && req.user.role !== 'admin')
      return res.status(403).json({ error: 'Bu yazıya link ekleyemezsin.' });

    const cleanUrl = url.trim().startsWith('http') ? url.trim() : 'https://' + url.trim();

    const [result] = await db.query(
      'INSERT INTO post_links (post_id, title, url, description, link_type) VALUES (?,?,?,?,?)',
      [postId, title.trim(), cleanUrl, description?.trim() || null, link_type || 'diger']
    );

    const [[link]] = await db.query('SELECT * FROM post_links WHERE id = ?', [result.insertId]);
    res.status(201).json(link);
  } catch(e) {
    res.status(500).json({ error: 'Link eklenemedi: ' + e.message });
  }
});

// ── LİNK SİL ─────────────────────────────────────────────
router.delete('/links/:id', authMiddleware, async (req, res) => {
  try {
    const [[link]] = await db.query(
      'SELECT pl.*, p.author_id FROM post_links pl JOIN posts p ON p.id = pl.post_id WHERE pl.id = ?',
      [req.params.id]
    );
    if (!link) return res.status(404).json({ error: 'Link bulunamadı.' });
    if (link.author_id !== req.user.id && req.user.role !== 'admin')
      return res.status(403).json({ error: 'Yetki yok.' });

    await db.query('DELETE FROM post_links WHERE id = ?', [req.params.id]);
    res.json({ message: 'Link silindi.' });
  } catch(e) {
    res.status(500).json({ error: 'Link silinemedi.' });
  }
});

// ── TIKLANMA KAYDET ───────────────────────────────────────
router.post('/links/:id/click', async (req, res) => {
  try {
    await db.query('UPDATE post_links SET click_count = click_count + 1 WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch(e) {
    res.json({ ok: false });
  }
});

// ── LİNK İSTATİSTİKLERİ (yazar için) ─────────────────────
router.get('/my-link-stats', authMiddleware, async (req, res) => {
  try {
    const [stats] = await db.query(`
      SELECT pl.id, pl.title, pl.link_type, pl.click_count, pl.created_at,
             p.title AS post_title, p.slug AS post_slug
      FROM post_links pl
      JOIN posts p ON p.id = pl.post_id
      WHERE p.author_id = ?
      ORDER BY pl.click_count DESC
    `, [req.user.id]);
    res.json(stats);
  } catch(e) {
    res.status(500).json({ error: 'İstatistikler yüklenemedi.' });
  }
});

module.exports = router;
