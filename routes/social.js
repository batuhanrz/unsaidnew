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
    // Kendi yazısını beğenemesin
    const [[postCheck]] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
    if (postCheck && postCheck.author_id === userId)
      return res.status(400).json({ error: 'Kendi yazını beğenemezsin.' });

    await db.query('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    // Bildirim: yazı sahibine
    try {
      const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
      const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [userId]);
      if (post && from) {
        const fromName = from.full_name || from.username;
        await createNotif(post.author_id, userId, 'like', postId, fromName + ' yazını beğendi: ' + post.title);
      }
    } catch(e) {}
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
  if (!content) return res.status(400).json({ error: 'Yorum boş olamaz.' });
  if (content.length > 1000) return res.status(400).json({ error: 'Yorum çok uzun.' });

  const [result] = await db.query(
    "INSERT INTO comments (post_id, user_id, content, status) VALUES (?, ?, ?, 'approved')",
    [postId, req.user.id, content]
  );
  // Bildirim: yazı sahibine (kendi yazısına yorum yapınca gitmesin)
  try {
    const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
    const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
    if (post && from && post.author_id !== req.user.id) {
      const fromName = from.full_name || from.username;
      await createNotif(post.author_id, req.user.id, 'comment', postId, fromName + ' yazına yorum yaptı: ' + content.substring(0,50));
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

  const [users] = await db.query(
    'SELECT id, username, full_name, avatar_url FROM users WHERE username LIKE ? OR full_name LIKE ? LIMIT 5',
    [like, like]
  );
  res.json({ countries, cities, posts, users });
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

// Public profil (username ile)

// ── PROFİL FOTOĞRAFLARI ──────────────────────────────────

// Fotoğrafları getir (herkese açık)
router.get('/users/:username/photos', async (req, res) => {
  try {
    const [user] = await db.query('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!user.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const userId = user[0].id;
    const viewerId = null; // public endpoint

    const [photos] = await db.query(`
      SELECT up.*, 
        COUNT(DISTINCT upl.id) AS like_count,
        0 AS liked_by_me
      FROM user_photos up
      LEFT JOIN user_photo_likes upl ON upl.photo_id = up.id
      WHERE up.user_id = ?
      GROUP BY up.id
      ORDER BY up.created_at DESC
      LIMIT 3
    `, [userId]);
    res.json(photos);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Fotoğrafları getir (giriş yapmış kullanıcı için beğeni durumu)
router.get('/profile/photos', authMiddleware, async (req, res) => {
  const { username } = req.query;
  try {
    const [user] = await db.query('SELECT id FROM users WHERE username = ?', [username]);
    if (!user.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const profileId = user[0].id;

    const [photos] = await db.query(`
      SELECT up.*, 
        COUNT(DISTINCT upl.id) AS like_count,
        SUM(CASE WHEN upl.user_id = ? THEN 1 ELSE 0 END) AS liked_by_me
      FROM user_photos up
      LEFT JOIN user_photo_likes upl ON upl.photo_id = up.id
      WHERE up.user_id = ?
      GROUP BY up.id
      ORDER BY up.created_at DESC
      LIMIT 3
    `, [req.user.id, profileId]);
    res.json(photos);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Fotoğraf ekle (max 3)
router.post('/profile/photos', authMiddleware, async (req, res) => {
  const { url, public_id } = req.body;
  if (!url) return res.status(400).json({ error: 'URL gerekli.' });
  try {
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM user_photos WHERE user_id = ?', [req.user.id]);
    if (count >= 3) return res.status(400).json({ error: 'En fazla 3 fotoğraf ekleyebilirsin.' });
    const [result] = await db.query(
      'INSERT INTO user_photos (user_id, url, public_id) VALUES (?,?,?)',
      [req.user.id, url, public_id || null]
    );
    res.status(201).json({ id: result.insertId, url, public_id });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Fotoğraf sil
router.delete('/profile/photos/:id', authMiddleware, async (req, res) => {
  try {
    await db.query('DELETE FROM user_photos WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Fotoğraf beğen / beğeniyi geri al
router.post('/profile/photos/:id/like', authMiddleware, async (req, res) => {
  const photoId = parseInt(req.params.id);
  try {
    const [[photo]] = await db.query('SELECT user_id FROM user_photos WHERE id = ?', [photoId]);
    if (!photo) return res.status(404).json({ error: 'Fotoğraf bulunamadı.' });
    if (photo.user_id === req.user.id) return res.status(400).json({ error: 'Kendi fotoğrafını beğenemezsin.' });

    const [existing] = await db.query('SELECT id FROM user_photo_likes WHERE photo_id = ? AND user_id = ?', [photoId, req.user.id]);
    if (existing.length) {
      await db.query('DELETE FROM user_photo_likes WHERE photo_id = ? AND user_id = ?', [photoId, req.user.id]);
      res.json({ liked: false });
    } else {
      await db.query('INSERT INTO user_photo_likes (photo_id, user_id) VALUES (?,?)', [photoId, req.user.id]);
      // Bildirim gönder
      const [me] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
      const fromName = me.length ? (me[0].full_name || me[0].username) : 'Biri';
      await db.query(
        'INSERT INTO notifications (user_id, from_user_id, type, message) VALUES (?,?,?,?)',
        [photo.user_id, req.user.id, 'like', fromName + ' profiline eklediğin fotoğrafı beğendi']
      ).catch(() => {});
      // Push notification
      try {
        const { sendPushToUser } = require('./routes_push');
        if (sendPushToUser) {
          sendPushToUser(photo.user_id, {
            title: '❤️ Fotoğrafın beğenildi!',
            body: fromName + ' profiline eklediğin fotoğrafı beğendi.',
            icon: '/apple-touch-icon.png',
            url: '/profil.html'
          });
        }
      } catch(e2) {}
      res.json({ liked: true });
    }
  } catch(e) { res.status(500).json({ error: e.message }); }
});


router.get('/profile/:username', async (req, res) => {
  try {
    const [users] = await db.query(
      'SELECT id, username, full_name, bio, avatar_url, created_at, points FROM users WHERE username = ?',
      [req.params.username]
    );
    if (!users.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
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

    // Puan — users tablosundaki points kolonundan al
    const totalPoints = u.points || 0;

    // Gezilen ülke ve şehir sayısı
    const visitedCountries = new Set(posts.filter(p => p.country_name).map(p => p.country_name)).size;
    const visitedCities    = new Set(posts.filter(p => p.city_name).map(p => p.city_name)).size;

    res.json({ ...u, posts, likeCount, followerCount, followingCount, totalPoints, visitedCountries, visitedCities });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Profil yüklenemedi.' });
  }
});

// Profil güncelle
router.put('/profile', authMiddleware, async (req, res) => {
  const full_name  = (req.body.full_name  || '').trim().substring(0, 100);
  const bio        = (req.body.bio        || '').trim().substring(0, 500);
  const avatar_url = req.body.avatar_url  || null;

  if (avatar_url) {
    await db.query('UPDATE users SET full_name = ?, bio = ?, avatar_url = ? WHERE id = ?',
      [full_name, bio, avatar_url, req.user.id]);
  } else {
    await db.query('UPDATE users SET full_name = ?, bio = ? WHERE id = ?',
      [full_name, bio, req.user.id]);
  }

  const [[updatedUser]] = await db.query(
    'SELECT id, username, full_name, bio, avatar_url FROM users WHERE id = ?', [req.user.id]
  );
  res.json({ message: 'Profil güncellendi.', user: updatedUser });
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
    // Kendi yazısını kaydedemezsin
    const [[savePostCheck]] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
    if (savePostCheck && savePostCheck.author_id === userId)
      return res.status(400).json({ error: 'Kendi yazını kaydedemezsin.' });

    await db.query('INSERT INTO saves (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM saves WHERE post_id = ?', [postId]);
    try {
      const [[post]] = await db.query('SELECT author_id, title FROM posts WHERE id = ?', [postId]);
      const [[from]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [userId]);
      if (post && from) {
        const fromName = from.full_name || from.username;
        await createNotif(post.author_id, userId, 'save', postId, fromName + ' yazını kaydetti: ' + post.title);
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


// ═══════════════════════════════════════
//  FOTOĞRAF SİSTEMİ
// ═══════════════════════════════════════

// Yazıya fotoğraf ekle
router.post('/posts/:id/photos', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const { photos } = req.body; // [{url, public_id, caption}]

  if (!photos || !photos.length)
    return res.status(400).json({ error: 'Fotoğraf bulunamadı.' });

  // Yazı sahibi mi kontrol et
  const [posts] = await db.query('SELECT author_id FROM posts WHERE id = ?', [postId]);
  if (!posts.length) return res.status(404).json({ error: 'Yazı bulunamadı.' });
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

// Yazının fotoğraflarını getir
router.get('/posts/:id/photos', async (req, res) => {
  const postId = parseInt(req.params.id);
  const [photos] = await db.query(
    'SELECT * FROM post_photos WHERE post_id = ? ORDER BY created_at ASC',
    [postId]
  );

  // Kullanıcının beğendiği fotoğrafları da getir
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

// Fotoğraf beğen / beğeniyi geri al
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

// Fotoğraf sil
router.delete('/photos/:id', authMiddleware, async (req, res) => {
  const [photos] = await db.query(
    'SELECT pp.*, p.author_id FROM post_photos pp JOIN posts p ON p.id = pp.post_id WHERE pp.id = ?',
    [req.params.id]
  );
  if (!photos.length) return res.status(404).json({ error: 'Fotoğraf bulunamadı.' });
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
  res.json({ message: 'Fotoğraf silindi.' });
});


// ── Takipçi listesi ───────────────────────────────────────
router.get('/users/:username/followers', async (req, res) => {
  try {
    const [user] = await db.query('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!user.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const [followers] = await db.query(`
      SELECT u.id, u.username, u.full_name, u.avatar_url
      FROM follows f
      JOIN users u ON u.id = f.follower_id
      WHERE f.following_id = ?
      ORDER BY f.created_at DESC
    `, [user[0].id]);
    res.json(followers);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Takip edilenler listesi ───────────────────────────────
router.get('/users/:username/following', async (req, res) => {
  try {
    const [user] = await db.query('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!user.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const [following] = await db.query(`
      SELECT u.id, u.username, u.full_name, u.avatar_url
      FROM follows f
      JOIN users u ON u.id = f.following_id
      WHERE f.follower_id = ?
      ORDER BY f.created_at DESC
    `, [user[0].id]);
    res.json(following);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── BUCKET LIST ──────────────────────────────────────────

// Ekle / Çıkar (toggle)
router.post('/bucket-list', authMiddleware, async (req, res) => {
  const { country_name, city_name, flag_emoji } = req.body;
  if (!country_name) return res.status(400).json({ error: 'Ülke zorunlu.' });
  try {
    const [existing] = await db.query(
      'SELECT id FROM bucket_list WHERE user_id = ? AND country_name = ? AND (city_name <=> ?)',
      [req.user.id, country_name, city_name || null]
    );
    if (existing.length) {
      await db.query('DELETE FROM bucket_list WHERE id = ?', [existing[0].id]);
      return res.json({ added: false, message: 'Listeden çıkarıldı.' });
    }
    await db.query(
      'INSERT INTO bucket_list (user_id, country_name, city_name, flag_emoji) VALUES (?,?,?,?)',
      [req.user.id, country_name, city_name || null, flag_emoji || null]
    );
    res.json({ added: true, message: 'Listeye eklendi!' });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Listemi getir
router.get('/bucket-list', authMiddleware, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT * FROM bucket_list WHERE user_id = ? ORDER BY created_at DESC',
      [req.user.id]
    );
    res.json(rows);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Başka kullanıcının listesi (profil sayfası için)
router.get('/bucket-list/:username', async (req, res) => {
  try {
    const [[u]] = await db.query('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!u) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const [rows] = await db.query(
      'SELECT * FROM bucket_list WHERE user_id = ? ORDER BY created_at DESC',
      [u.id]
    );
    res.json(rows);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Durum sorgula (buton aktif mi?)
router.get('/bucket-list/check', authMiddleware, async (req, res) => {
  const { country_name, city_name } = req.query;
  try {
    const [rows] = await db.query(
      'SELECT id FROM bucket_list WHERE user_id = ? AND country_name = ? AND (city_name <=> ?)',
      [req.user.id, country_name, city_name || null]
    );
    res.json({ inList: rows.length > 0 });
  } catch(e) {
    res.json({ inList: false });
  }
});

// Sil
router.delete('/bucket-list/:id', authMiddleware, async (req, res) => {
  try {
    await db.query('DELETE FROM bucket_list WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ message: 'Silindi.' });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── TAKİP EDİLENLERİN AKTİVİTE FEED'İ ──────────────────
router.get('/feed', authMiddleware, async (req, res) => {
  try {
    const [following] = await db.query(
      'SELECT following_id FROM follows WHERE follower_id = ?',
      [req.user.id]
    );
    if (!following.length) return res.json([]);

    const ids = following.map(f => f.following_id);
    const placeholders = ids.map(() => '?').join(',');

    // Yazılar
    const [posts] = await db.query(`
      SELECT 'post' AS type, p.id, p.title, p.slug, p.cover_image,
             p.published_at AS created_at, p.excerpt,
             u.id AS user_id, u.username, u.full_name, u.avatar_url,
             co.name AS country_name, co.flag_emoji,
             COUNT(DISTINCT l.id) AS like_count,
             p.views
      FROM posts p
      JOIN users u ON u.id = p.author_id
      LEFT JOIN countries co ON co.id = p.country_id
      LEFT JOIN likes l ON l.post_id = p.id
      WHERE p.author_id IN (${placeholders}) AND p.status = 'published'
      GROUP BY p.id
      ORDER BY p.published_at DESC
      LIMIT 20
    `, ids);

    // Fotoğraflar
    const [photos] = await db.query(`
      SELECT 'photo' AS type, ph.id, NULL AS title, NULL AS slug,
             ph.url AS cover_image, ph.created_at,
             NULL AS excerpt,
             u.id AS user_id, u.username, u.full_name, u.avatar_url,
             NULL AS country_name, NULL AS flag_emoji
      FROM user_photos ph
      JOIN users u ON u.id = ph.user_id
      WHERE ph.user_id IN (${placeholders})
      ORDER BY ph.created_at DESC
      LIMIT 20
    `, ids);

    // Seyahat planları
    const [plans] = await db.query(`
      SELECT 'plan' AS type, tp.id, tp.country_name AS title, NULL AS slug,
             NULL AS cover_image, tp.created_at,
             tp.city_name AS excerpt,
             u.id AS user_id, u.username, u.full_name, u.avatar_url,
             tp.country_name, NULL AS flag_emoji
      FROM travel_plans tp
      JOIN users u ON u.id = tp.user_id
      WHERE tp.user_id IN (${placeholders})
      ORDER BY tp.created_at DESC
      LIMIT 20
    `, ids);

    // Hepsini birleştir ve tarihe göre sırala
    const feed = [...posts, ...photos, ...plans]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 30);

    res.json(feed);
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Feed yüklenemedi.' });
  }
});

// ── SEYAHAT DNA'SI ───────────────────────────────────────
router.get('/travel-dna/:username', async (req, res) => {
  try {
    const [[u]] = await db.query('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!u) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });

    // Kategori dağılımı
    const [cats] = await db.query(`
      SELECT category, COUNT(*) AS cnt
      FROM posts WHERE author_id = ? AND status = 'published'
      GROUP BY category ORDER BY cnt DESC
    `, [u.id]);

    // Fotoğraf sayısı
    const [[photoRow]] = await db.query('SELECT COUNT(*) AS cnt FROM user_photos WHERE user_id = ?', [u.id]);

    // Plan sayısı
    const [[planRow]] = await db.query('SELECT COUNT(*) AS cnt FROM travel_plans WHERE user_id = ?', [u.id]);

    // Toplam yazı
    const totalPosts = cats.reduce((s, c) => s + c.cnt, 0);
    const topCat     = cats[0]?.category || null;
    const photos     = photoRow.cnt || 0;
    const plans      = planRow.cnt  || 0;

    // DNA tipi belirle
    let dna = null;

    if (topCat === 'yemek')                             dna = { key: 'gastronot',  label: 'Gastronot',          emoji: '🍜', desc: 'Gittiğin yerleri damak zevkinle keşfediyorsun.' };
    else if (topCat === 'doga')                         dna = { key: 'doga',       label: 'Doğa Kaşifi',        emoji: '🌿', desc: 'Şehir gürültüsünden uzak, doğanın sesini arıyorsun.' };
    else if (topCat === 'gece-hayati')                  dna = { key: 'gece',       label: 'Gece Hayatı Uzmanı', emoji: '🌙', desc: 'Şehirlerin gece ruhunu en iyi sen biliyorsun.' };
    else if (topCat === 'gizli-yer')                    dna = { key: 'kesif',      label: 'Gizli Köşe Avcısı',  emoji: '🗝️', desc: 'Turistlerin uğramadığı yerleri buluyorsun.' };
    else if (topCat === 'kultur' || topCat === 'tarih') dna = { key: 'kultur',     label: 'Kültür Gezgini',     emoji: '🏛️', desc: 'Her şehrin tarihini ve ruhunu anlıyorsun.' };
    else if (topCat === 'konaklama')                    dna = { key: 'konfor',     label: 'Konfor Uzmanı',      emoji: '🏨', desc: 'Nerede kalınacağını en iyi sen biliyorsun.' };
    else if (topCat === 'ulasim')                       dna = { key: 'gezgin',     label: 'Planlı Gezgin',      emoji: '🚆', desc: 'Ulaşım ve lojistikte uzmansın.' };
    else if (photos >= 5 && photos > totalPosts)        dna = { key: 'gorsel',     label: 'Görsel Anlatıcı',    emoji: '📸', desc: 'Seyahatini fotoğraflarla anlatıyorsun.' };
    else if (plans >= 3)                                dna = { key: 'planlayici', label: 'Seri Planlayıcı',    emoji: '🗺️', desc: 'Her zaman bir sonraki seyahatin planında.' };
    else if (totalPosts >= 5)                           dna = { key: 'yazar',      label: 'Seyahat Yazarı',     emoji: '✍️', desc: 'Deneyimlerini yazıya dökmek senin tutkun.' };

    res.json({ dna, stats: { totalPosts, photos, plans, topCat } });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;

// ── BİLDİRİMLER ──────────────────────────────────────────

router.get('/notifications', authMiddleware, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT n.*, u.username AS from_username
       FROM notifications n
       LEFT JOIN users u ON u.id = n.from_user_id
       WHERE n.user_id = ?
       ORDER BY n.created_at DESC LIMIT 30`,
      [req.user.id]
    );
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/notifications/unread-count', authMiddleware, async (req, res) => {
  try {
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0',
      [req.user.id]
    );
    res.json({ count });
  } catch(e) { res.json({ count: 0 }); }
});

router.post('/notifications/:id/read', authMiddleware, async (req, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/notifications/read-all', authMiddleware, async (req, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// Karşılıklı takip kontrolü
router.get('/users/:id/mutual-follow', authMiddleware, async (req, res) => {
  try {
    const targetId = parseInt(req.params.id);
    const myId = req.user.id;
    
    // Ben onu takip ediyor muyum?
    const [f1] = await db.query(
      'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
      [myId, targetId]
    );
    // O beni takip ediyor mu?
    const [f2] = await db.query(
      'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
      [targetId, myId]
    );
    
    res.json({
      i_follow: f1.length > 0,
      they_follow: f2.length > 0,
      mutual: f1.length > 0 && f2.length > 0
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

 
