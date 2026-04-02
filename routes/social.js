const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, optionalAuth } = require('../middleware/auth');

// ═══════════════════════════════════════
//  BEĞENİ SİSTEMİ
// ═══════════════════════════════════════

// Yazıyı beğen / beğeniyi geri al
router.post('/posts/:id/like', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  const [existing] = await db.query(
    'SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId]
  );

  if (existing.length > 0) {
    // Beğeniyi geri al
    await db.query('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    return res.json({ liked: false, count });
  } else {
    // Beğen
    await db.query('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    return res.json({ liked: true, count });
  }
});

// Yazının beğeni sayısını ve kullanıcının beğenip beğenmediğini getir
router.get('/posts/:id/likes', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);

  let liked = false;
  if (req.headers.authorization) {
    try {
      const jwt = require('jsonwebtoken');
      const token = req.headers.authorization.replace('Bearer ', '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const [rows] = await db.query('SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [decoded.id, postId]);
      liked = rows.length > 0;
    } catch(e) {}
  }

  res.json({ count, liked });
});

// ═══════════════════════════════════════
//  YORUM SİSTEMİ
// ═══════════════════════════════════════

// Yazının yorumlarını getir
router.get('/posts/:id/comments', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [comments] = await db.query(`
    SELECT c.id, c.content, c.created_at,
           u.username, u.full_name, u.avatar_url
    FROM comments c
    LEFT JOIN users u ON u.id = c.user_id
    WHERE c.post_id = ? AND c.status = 'approved'
    ORDER BY c.created_at ASC
  `, [postId]);
  res.json(comments);
});

// Yorum ekle
router.post('/posts/:id/comments', authMiddleware, async (req, res) => {
  const postId  = parseInt(req.params.id);
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Yorum boş olamaz.' });
  if (content.length > 1000) return res.status(400).json({ error: 'Yorum çok uzun.' });

  const [result] = await db.query(
    "INSERT INTO comments (post_id, user_id, content, status) VALUES (?, ?, ?, 'approved')",
    [postId, req.user.id, content]
  );

  const [rows] = await db.query(`
    SELECT c.id, c.content, c.created_at, u.username, u.full_name
    FROM comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.id = ?
  `, [result.insertId]);

  res.status(201).json(rows[0]);
});

// Yorum sil (kendi yorumu veya admin)
router.delete('/comments/:id', authMiddleware, async (req, res) => {
  const [rows] = await db.query('SELECT user_id FROM comments WHERE id = ?', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Yorum bulunamadı.' });
  if (rows[0].user_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Yetki yok.' });

  await db.query('DELETE FROM comments WHERE id = ?', [req.params.id]);
  res.json({ message: 'Yorum silindi.' });
});

// ═══════════════════════════════════════
//  ARAMA
// ═══════════════════════════════════════

router.get('/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ countries: [], cities: [], posts: [] });

  const like = '%' + q + '%';

  const [countries] = await db.query(`
    SELECT id, name, slug, flag_emoji, description, city_count
    FROM (
      SELECT c.id, c.name, c.slug, c.flag_emoji, c.description,
             COUNT(ci.id) AS city_count
      FROM countries c
      LEFT JOIN cities ci ON ci.country_id = c.id AND ci.is_active = 1
      WHERE c.is_active = 1 AND (c.name LIKE ? OR c.description LIKE ?)
      GROUP BY c.id
    ) t
    LIMIT 5
  `, [like, like]);

  const [cities] = await db.query(`
    SELECT ci.id, ci.name, ci.slug, ci.description,
           co.name AS country_name, co.flag_emoji, co.slug AS country_slug
    FROM cities ci
    JOIN countries co ON co.id = ci.country_id
    WHERE ci.is_active = 1 AND (ci.name LIKE ? OR ci.description LIKE ?)
    LIMIT 5
  `, [like, like]);

  const [posts] = await db.query(`
    SELECT p.id, p.title, p.slug, p.excerpt, p.published_at,
           u.username, u.full_name,
           co.name AS country_name, co.flag_emoji,
           ci.name AS city_name
    FROM posts p
    LEFT JOIN users u ON u.id = p.author_id
    LEFT JOIN countries co ON co.id = p.country_id
    LEFT JOIN cities ci ON ci.id = p.city_id
    WHERE p.status = 'published' AND (p.title LIKE ? OR p.content LIKE ? OR p.excerpt LIKE ?)
    ORDER BY p.published_at DESC
    LIMIT 8
  `, [like, like, like]);

  res.json({ countries, cities, posts });
});

// ═══════════════════════════════════════
//  PROFİL
// ═══════════════════════════════════════

// Kullanıcının kendi profil sayfası
router.get('/profile', authMiddleware, async (req, res) => {
  const [users] = await db.query(
    'SELECT id, username, full_name, bio, avatar_url, created_at FROM users WHERE id = ?',
    [req.user.id]
  );
  if (!users.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });

  const [posts] = await db.query(`
    SELECT p.id, p.title, p.slug, p.excerpt, p.status, p.published_at, p.created_at,
           co.name AS country_name, co.flag_emoji, ci.name AS city_name
    FROM posts p
    LEFT JOIN countries co ON co.id = p.country_id
    LEFT JOIN cities ci ON ci.id = p.city_id
    WHERE p.author_id = ?
    ORDER BY p.created_at DESC
  `, [req.user.id]);

  const [[{ likeCount }]] = await db.query(`
    SELECT COUNT(*) AS likeCount FROM likes l
    JOIN posts p ON p.id = l.post_id
    WHERE p.author_id = ?
  `, [req.user.id]);

  res.json({ ...users[0], posts, likeCount });
});

// Profil güncelle
router.put('/profile', authMiddleware, async (req, res) => {
  const full_name = (req.body.full_name || '').trim().substring(0, 100);
  const bio       = (req.body.bio || '').trim().substring(0, 500);
  await db.query('UPDATE users SET full_name = ?, bio = ? WHERE id = ?', [full_name, bio, req.user.id]);
  res.json({ message: 'Profil güncellendi.' });
});


// ═══════════════════════════════════════
//  KAYDET SİSTEMİ
// ═══════════════════════════════════════

// Kaydet / kayıttan çıkar (toggle)
router.post('/posts/:id/save', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  const [existing] = await db.query(
    'SELECT id FROM saves WHERE user_id = ? AND post_id = ?', [userId, postId]
  );

  if (existing.length > 0) {
    await db.query('DELETE FROM saves WHERE user_id = ? AND post_id = ?', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM saves WHERE post_id = ?', [postId]);
    return res.json({ saved: false, count });
  } else {
    await db.query('INSERT INTO saves (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM saves WHERE post_id = ?', [postId]);
    return res.json({ saved: true, count });
  }
});

// Kaydet durumunu getir
router.get('/posts/:id/saves', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM saves WHERE post_id = ?', [postId]);

  let saved = false;
  if (req.headers.authorization) {
    try {
      const jwt = require('jsonwebtoken');
      const token = req.headers.authorization.replace('Bearer ', '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const [rows] = await db.query('SELECT id FROM saves WHERE user_id = ? AND post_id = ?', [decoded.id, postId]);
      saved = rows.length > 0;
    } catch(e) {}
  }

  res.json({ count, saved });
});

// Kullanıcının kaydettikleri
router.get('/profile/saved', authMiddleware, async (req, res) => {
  const [posts] = await db.query(`
    SELECT p.id, p.title, p.slug, p.excerpt, p.published_at,
           u.username, u.full_name,
           co.name AS country_name, co.flag_emoji, ci.name AS city_name,
           s.created_at AS saved_at
    FROM saves s
    JOIN posts p ON p.id = s.post_id
    LEFT JOIN users u ON u.id = p.author_id
    LEFT JOIN countries co ON co.id = p.country_id
    LEFT JOIN cities ci ON ci.id = p.city_id
    WHERE s.user_id = ? AND p.status = 'published'
    ORDER BY s.created_at DESC
  `, [req.user.id]);
  res.json(posts);
});

// ═══════════════════════════════════════
//  FAYDALI / FAYDASIZ SİSTEMİ
// ═══════════════════════════════════════

router.post('/posts/:id/helpful', authMiddleware, async (req, res) => {
  const postId  = parseInt(req.params.id);
  const userId  = req.user.id;
  const { vote } = req.body; // 'helpful' | 'unhelpful'

  if (!['helpful','unhelpful'].includes(vote))
    return res.status(400).json({ error: 'Geçersiz oy.' });

  const [existing] = await db.query(
    'SELECT id, vote FROM helpful_votes WHERE user_id = ? AND post_id = ?', [userId, postId]
  );

  if (existing.length > 0) {
    if (existing[0].vote === vote) {
      // Aynı oya tekrar basınca geri al
      await db.query('DELETE FROM helpful_votes WHERE user_id = ? AND post_id = ?', [userId, postId]);
    } else {
      // Oyu değiştir
      await db.query('UPDATE helpful_votes SET vote = ? WHERE user_id = ? AND post_id = ?', [vote, userId, postId]);
    }
  } else {
    await db.query('INSERT INTO helpful_votes (user_id, post_id, vote) VALUES (?, ?, ?)', [userId, postId, vote]);
  }

  const [[h]] = await db.query("SELECT COUNT(*) AS c FROM helpful_votes WHERE post_id = ? AND vote = 'helpful'",   [postId]);
  const [[u]] = await db.query("SELECT COUNT(*) AS c FROM helpful_votes WHERE post_id = ? AND vote = 'unhelpful'", [postId]);
  const [myVote] = await db.query('SELECT vote FROM helpful_votes WHERE user_id = ? AND post_id = ?', [userId, postId]);

  res.json({ helpful: h.c, unhelpful: u.c, myVote: myVote[0]?.vote || null });
});

router.get('/posts/:id/helpful', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [[h]] = await db.query("SELECT COUNT(*) AS c FROM helpful_votes WHERE post_id = ? AND vote = 'helpful'",   [postId]);
  const [[u]] = await db.query("SELECT COUNT(*) AS c FROM helpful_votes WHERE post_id = ? AND vote = 'unhelpful'", [postId]);

  let myVote = null;
  if (req.headers.authorization) {
    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.verify(req.headers.authorization.replace('Bearer ', ''), process.env.JWT_SECRET);
      const [rows] = await db.query('SELECT vote FROM helpful_votes WHERE user_id = ? AND post_id = ?', [decoded.id, postId]);
      myVote = rows[0]?.vote || null;
    } catch(e) {}
  }

  res.json({ helpful: h.c, unhelpful: u.c, myVote });
});

module.exports = router;
