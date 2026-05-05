const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, optionalAuth } = require('../middleware/auth');

// Bildirim helper
async function createNotif(userId, fromUserId, type, postId, message) {
  if (!userId || userId === fromUserId) return;
  try {
    await db.query(
      'INSERT INTO notifications (user_id, from_user_id, type, post_id, message) VALUES (?,?,?,?,?)',
      [userId, fromUserId, type, postId || null, message || null]
    );
  } catch(e) {}
}

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  BEÄENÄ° SÄ°STEMÄ°
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// YazÄ±yÄ± beÄŸen / beÄŸeniyi geri al
router.post('/posts/:id/like', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  const [existing] = await db.query(
    'SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId]
  );

  if (existing.length > 0) {
    // BeÄŸeniyi geri al
    await db.query('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    return res.json({ liked: false, count });
  } else {
    // BeÄŸen
    // Kendi yazÄ±sÄ±nÄ± beÄŸenemesin
    const [[postCheck]] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
    if (postCheck && postCheck.author_id === userId)
      return res.status(400).json({ error: 'Kendi yazÄ±nÄ± beÄŸenemezsin.' });

    await db.query('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    // Bildirim: yazÄ± sahibine
    try {
      const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
      const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [userId]);
      if (post && from) {
        const fromName = from.full_name || from.username;
        await createNotif(post.author_id, userId, 'like', postId, fromName + ' yazÄ±nÄ± beÄŸendi: ' + post.title);
      }
    } catch(e) {}
    return res.json({ liked: true, count });
  }
});

// YazÄ±nÄ±n beÄŸeni sayÄ±sÄ±nÄ± ve kullanÄ±cÄ±nÄ±n beÄŸenip beÄŸenmediÄŸini getir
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

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  YORUM SÄ°STEMÄ°
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// YazÄ±nÄ±n yorumlarÄ±nÄ± getir
router.get('/posts/:id/comments', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [comments] = await db.query(`
    SELECT c.id, c.content, c.created_at, c.user_id,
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
  if (!content) return res.status(400).json({ error: 'Yorum boÅŸ olamaz.' });
  if (content.length > 1000) return res.status(400).json({ error: 'Yorum Ã§ok uzun.' });

  const [result] = await db.query(
    "INSERT INTO comments (post_id, user_id, content, status) VALUES (?, ?, ?, 'approved')",
    [postId, req.user.id, content]
  );
  // Bildirim: yazÄ± sahibine (kendi yazÄ±sÄ±na yorum yapÄ±nca gitmesin)
  try {
    const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
    const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
    if (post && from && post.author_id !== req.user.id) {
      const fromName = from.full_name || from.username;
      await createNotif(post.author_id, req.user.id, 'comment', postId, fromName + ' yazÄ±na yorum yaptÄ±: ' + content.substring(0,50));
    }
  } catch(e) {}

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
  if (!rows.length) return res.status(404).json({ error: 'Yorum bulunamadÄ±.' });
  if (rows[0].user_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Yetki yok.' });

  await db.query('DELETE FROM comments WHERE id = ?', [req.params.id]);
  res.json({ message: 'Yorum silindi.' });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  ARAMA
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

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

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  PROFÄ°L
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// KullanÄ±cÄ±nÄ±n kendi profil sayfasÄ±
router.get('/profile', authMiddleware, async (req, res) => {
  const [users] = await db.query(
    'SELECT id, username, full_name, bio, avatar_url, created_at FROM users WHERE id = ?',
    [req.user.id]
  );
  if (!users.length) return res.status(404).json({ error: 'KullanÄ±cÄ± bulunamadÄ±.' });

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

// Public profil (username ile)
router.get('/profile/:username', async (req, res) => {
  try {
    const [users] = await db.query(
      'SELECT id, username, full_name, bio, avatar_url, created_at FROM users WHERE username = ?',
      [req.params.username]
    );
    if (!users.length) return res.status(404).json({ error: 'KullanÄ±cÄ± bulunamadÄ±.' });
    const u = users[0];

    const [posts] = await db.query(`
      SELECT p.id, p.title, p.slug, p.excerpt, p.published_at, p.views,
             co.name AS country_name, co.flag_emoji, ci.name AS city_name,
             COUNT(DISTINCT l.id) AS like_count, COUNT(DISTINCT s.id) AS save_count
      FROM posts p
      LEFT JOIN countries co ON co.id = p.country_id
      LEFT JOIN cities ci ON ci.id = p.city_id
      LEFT JOIN likes l ON l.post_id = p.id
      LEFT JOIN saves s ON s.post_id = p.id
      WHERE p.author_id = ? AND p.status = 'published'
      GROUP BY p.id
      ORDER BY p.published_at DESC
    `, [u.id]);

    const [[{ likeCount }]] = await db.query(
      'SELECT COUNT(*) AS likeCount FROM likes l JOIN posts p ON p.id = l.post_id WHERE p.author_id = ?',
      [u.id]
    );
    const [[{ followerCount }]] = await db.query(
      'SELECT COUNT(*) AS followerCount FROM follows WHERE following_id = ?', [u.id]
    );
    const [[{ followingCount }]] = await db.query(
      'SELECT COUNT(*) AS followingCount FROM follows WHERE follower_id = ?', [u.id]
    );

    // Puan hesapla
    const [[{ totalPoints }]] = await db.query(`
      SELECT COALESCE(
        COUNT(DISTINCT p.id) * 2 +
        SUM(sc.sc) * 10 +
        SUM(lc.lc) * 3 +
        SUM(cc.cc) * 5, 0
      ) AS totalPoints
      FROM posts p
      LEFT JOIN (SELECT post_id, COUNT(*) AS sc FROM saves GROUP BY post_id) sc ON sc.post_id = p.id
      LEFT JOIN (SELECT post_id, COUNT(*) AS lc FROM likes GROUP BY post_id) lc ON lc.post_id = p.id
      LEFT JOIN (SELECT post_id, COUNT(*) AS cc FROM comments WHERE status='approved' GROUP BY post_id) cc ON cc.post_id = p.id
      WHERE p.author_id = ? AND p.status = 'published'
    `, [u.id]);

    res.json({ ...u, posts, likeCount, followerCount, followingCount, totalPoints });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Profil yÃ¼klenemedi.' });
  }
});

// Profil gÃ¼ncelle
router.put('/profile', authMiddleware, async (req, res) => {
  const full_name = (req.body.full_name || '').trim().substring(0, 100);
  const bio       = (req.body.bio || '').trim().substring(0, 500);
  const avatar_url = req.body.avatar_url || null;
  if (avatar_url) {
    await db.query('UPDATE users SET full_name = ?, bio = ?, avatar_url = ? WHERE id = ?', [full_name, bio, avatar_url, req.user.id]);
  } else {
    await db.query('UPDATE users SET full_name = ?, bio = ? WHERE id = ?', [full_name, bio, req.user.id]);
  }
  res.json({ message: 'Profil gÃ¼ncellendi.' });
});


// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  KAYDET SÄ°STEMÄ°
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// Kaydet / kayÄ±ttan Ã§Ä±kar (toggle)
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
    // Kendi yazÄ±sÄ±nÄ± kaydedemezsin
    const [[savePostCheck]] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
    if (savePostCheck && savePostCheck.author_id === userId)
      return res.status(400).json({ error: 'Kendi yazÄ±nÄ± kaydedemezsin.' });

    await db.query('INSERT INTO saves (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM saves WHERE post_id = ?', [postId]);
    try {
      const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
      const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [userId]);
      if (post && from) {
        const fromName = from.full_name || from.username;
        await createNotif(post.author_id, userId, 'save', postId, fromName + ' yazÄ±nÄ± kaydetti: ' + post.title);
      }
    } catch(e) {}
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

// KullanÄ±cÄ±nÄ±n kaydettikleri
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

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  FAYDALI / FAYDASIZ SÄ°STEMÄ°
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

router.post('/posts/:id/helpful', authMiddleware, async (req, res) => {
  const postId  = parseInt(req.params.id);
  const userId  = req.user.id;
  const { vote } = req.body; // 'helpful' | 'unhelpful'

  if (!['helpful','unhelpful'].includes(vote))
    return res.status(400).json({ error: 'GeÃ§ersiz oy.' });

  const [existing] = await db.query(
    'SELECT id, vote FROM helpful_votes WHERE user_id = ? AND post_id = ?', [userId, postId]
  );

  if (existing.length > 0) {
    if (existing[0].vote === vote) {
      // AynÄ± oya tekrar basÄ±nca geri al
      await db.query('DELETE FROM helpful_votes WHERE user_id = ? AND post_id = ?', [userId, postId]);
    } else {
      // Oyu deÄŸiÅŸtir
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


// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
//  FOTOÄRAF SÄ°STEMÄ°
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// YazÄ±ya fotoÄŸraf ekle
router.post('/posts/:id/photos', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const { photos } = req.body; // [{url, public_id, caption}]

  if (!photos || !photos.length)
    return res.status(400).json({ error: 'FotoÄŸraf bulunamadÄ±.' });

  // YazÄ± sahibi mi kontrol et
  const [posts] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
  if (!posts.length) return res.status(404).json({ error: 'YazÄ± bulunamadÄ±.' });
  if (posts[0].author_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Yetki yok.' });

  const inserted = [];
  for (const p of photos) {
    const [r] = await db.query(
      'INSERT INTO post_photos (post_id, url, public_id, caption) VALUES (?,?,?,?)',
      [postId, p.url, p.public_id || null, p.caption || null]
    );
    inserted.push({ id: r.insertId, url: p.url, caption: p.caption || null, like_count: 0 });
  }

  res.status(201).json(inserted);
});

// YazÄ±nÄ±n fotoÄŸraflarÄ±nÄ± getir
router.get('/posts/:id/photos', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [photos] = await db.query(
    'SELECT * FROM post_photos WHERE post_id = ? ORDER BY created_at ASC',
    [postId]
  );

  // KullanÄ±cÄ±nÄ±n beÄŸendiÄŸi fotoÄŸraflarÄ± da getir
  let likedIds = [];
  if (req.headers.authorization) {
    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.verify(req.headers.authorization.replace('Bearer ', ''), process.env.JWT_SECRET);
      const [likes] = await db.query(
        'SELECT photo_id FROM photo_likes WHERE user_id = ?', [decoded.id]
      );
      likedIds = likes.map(l => l.photo_id);
    } catch(e) {}
  }

  res.json(photos.map(p => ({ ...p, liked: likedIds.includes(p.id) })));
});

// FotoÄŸraf beÄŸen / beÄŸeniyi geri al
router.post('/photos/:id/like', authMiddleware, async (req, res) => {
  const photoId = parseInt(req.params.id);
  const userId  = req.user.id;

  const [existing] = await db.query(
    'SELECT id FROM photo_likes WHERE user_id = ? AND photo_id = ?', [userId, photoId]
  );

  if (existing.length) {
    await db.query('DELETE FROM photo_likes WHERE user_id = ? AND photo_id = ?', [userId, photoId]);
    await db.query('UPDATE post_photos SET like_count = GREATEST(0, like_count - 1) WHERE id = ?', [photoId]);
    const [[p]] = await db.query('SELECT like_count FROM post_photos WHERE id = ?', [photoId]);
    return res.json({ liked: false, like_count: p.like_count });
  } else {
    await db.query('INSERT INTO photo_likes (user_id, photo_id) VALUES (?,?)', [userId, photoId]);
    await db.query('UPDATE post_photos SET like_count = like_count + 1 WHERE id = ?', [photoId]);
    const [[p]] = await db.query('SELECT like_count FROM post_photos WHERE id = ?', [photoId]);
    return res.json({ liked: true, like_count: p.like_count });
  }
});

// FotoÄŸraf sil
router.delete('/photos/:id', authMiddleware, async (req, res) => {
  const [photos] = await db.query(
    'SELECT pp.*, p.author_id FROM post_photos pp JOIN posts p ON p.id = pp.post_id WHERE pp.id = ?',
    [req.params.id]
  );
  if (!photos.length) return res.status(404).json({ error: 'FotoÄŸraf bulunamadÄ±.' });
  if (photos[0].author_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Yetki yok.' });

  // Cloudinary'den sil
  if (photos[0].public_id) {
    try {
      const cloudinary = require('./cloudinary');
      await cloudinary.uploader.destroy(photos[0].public_id);
    } catch(e) {}
  }

  await db.query('DELETE FROM post_photos WHERE id = ?', [req.params.id]);
  res.json({ message: 'FotoÄŸraf silindi.' });
});

module.exports = router;

