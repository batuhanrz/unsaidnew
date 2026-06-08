const router = require('express').Router();
const db     = require('../config/db');
const { authMiddleware, adminOnly, optionalAuth } = require('../middleware/auth');
const { sendNewPostAlert } = require('../config/mailer');

// ── Tüm yayınlanmış yazıları getir (public) ──────────────
router.get('/', async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit) || 10, 50);
    const offset = parseInt(req.query.offset) || 0;

    // Admin tüm yazıları görebilir, normal kullanıcılar sadece published
    const isAdmin = req.headers.authorization && (() => {
      try {
        const jwt = require('jsonwebtoken');
        const token = req.headers.authorization.replace('Bearer ', '');
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        return decoded.role === 'admin';
      } catch(e) { return false; }
    })();

    const status = req.query.status || (isAdmin ? 'all' : 'published');
    const countrySlug = req.query.country || null;

    let conditions = [];
    let params = [];
    if (status !== 'all') { conditions.push('p.status = ?'); params.push(status); }
    if (countrySlug)       { conditions.push('co.slug = ?');  params.push(countrySlug); }
    const whereClause = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    params.push(limit, offset);

    const [posts] = await db.query(`
      SELECT
        p.id, p.title, p.slug, p.excerpt, p.content, p.cover_image,
        p.status, p.views, p.published_at, p.created_at,
        p.venue_name, p.category, p.price, p.unsaid_note,
        p.visit_type, p.is_owner, p.report_count,
        u.username, u.full_name,
        co.name  AS country_name,
        co.flag_emoji,
        ci.name  AS city_name,
        COUNT(DISTINCT l.id) AS like_count,
        COUNT(DISTINCT s.id) AS save_count,
        (COUNT(DISTINCT s.id) * 3 + COUNT(DISTINCT l.id) * 1 - p.report_count * 5) AS score
      FROM posts p
      LEFT JOIN users    u  ON u.id  = p.author_id
      LEFT JOIN countries co ON co.id = p.country_id
      LEFT JOIN cities   ci ON ci.id = p.city_id
      LEFT JOIN likes    l  ON l.post_id = p.id
      LEFT JOIN saves    s  ON s.post_id = p.id
      ${whereClause}
      GROUP BY p.id
      ORDER BY score DESC, COALESCE(p.published_at, p.created_at) DESC
      LIMIT ? OFFSET ?
    `, params);

    res.json(posts);
  } catch(err) {
    res.status(500).json({ error: 'Yazılar yüklenemedi.' });
  }
});

// ── Arama (yazı + kullanıcı) ─────────────────────────────
router.get('/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ posts: [], users: [] });

  const like = '%' + q + '%';
  try {
    const [posts] = await db.query(`
      SELECT
        p.id, p.title, p.slug, p.excerpt, p.cover_image, p.category,
        p.published_at, p.created_at, p.views,
        u.username,
        co.name AS country_name, co.flag_emoji,
        ci.name AS city_name,
        COUNT(DISTINCT l.id) AS like_count
      FROM posts p
      LEFT JOIN users     u  ON u.id  = p.author_id
      LEFT JOIN countries co ON co.id = p.country_id
      LEFT JOIN cities    ci ON ci.id = p.city_id
      LEFT JOIN likes     l  ON l.post_id = p.id
      WHERE p.status = 'published'
        AND (p.title LIKE ? OR p.excerpt LIKE ? OR co.name LIKE ? OR ci.name LIKE ?)
      GROUP BY p.id
      ORDER BY p.published_at DESC
      LIMIT 20
    `, [like, like, like, like]);

    const [users] = await db.query(`
      SELECT id, username, full_name, avatar_url, bio, points,
             (SELECT COUNT(*) FROM posts WHERE author_id = users.id AND status = 'published') AS post_count,
             (SELECT COUNT(DISTINCT country_id) FROM posts WHERE author_id = users.id AND status = 'published') AS country_count
      FROM users
      WHERE is_suspended = 0
        AND (username LIKE ? OR full_name LIKE ?)
      ORDER BY points DESC
      LIMIT 10
    `, [like, like]);

    res.json({ posts, users });
  } catch (err) {
    res.status(500).json({ error: 'Arama başarısız.' });
  }
});

// ── Tek yazı detayı ──────────────────────────────────────
router.get('/:slug', async (req, res) => {
  try {
    const [posts] = await db.query(`
      SELECT
        p.*,
        u.username, u.full_name, u.avatar_url,
        co.name AS country_name, co.flag_emoji, co.slug AS country_slug,
        ci.name AS city_name,    ci.slug AS city_slug
      FROM posts p
      LEFT JOIN users     u  ON u.id  = p.author_id
      LEFT JOIN countries co ON co.id = p.country_id
      LEFT JOIN cities    ci ON ci.id = p.city_id
      WHERE p.slug = ? AND p.status = 'published'
    `, [req.params.slug]);

    if (!posts.length) return res.status(404).json({ error: 'Yazı bulunamadı.' });

    // Görüntülenme sayısını artır
    await db.query('UPDATE posts SET views = views + 1 WHERE id = ?', [posts[0].id]);

    // Bağlantıları çek
    const [links] = await db.query(
      'SELECT id, title, url, link_type, description FROM post_links WHERE post_id = ? ORDER BY id ASC',
      [posts[0].id]
    );

    res.json({ ...posts[0], links });
  } catch(err) {
    res.status(500).json({ error: 'Yazı yüklenemedi.' });
  }
});

// ── Yazı ekle (giriş yapmış kullanıcı) ──────────────────
router.post('/', authMiddleware, async (req, res) => {
  const {
    title, content, excerpt, cover_image, country_id, city_id,
    free_country, free_city, free_flag,
    venue_name, category, price, unsaid_note, visit_type, is_owner
  } = req.body;

  if (!title || !content)
    return res.status(400).json({ error: 'Başlık ve içerik zorunlu.' });
  if (!unsaid_note || !unsaid_note.trim())
    return res.status(400).json({ error: '"Kimsenin söylemediği şey" alanı zorunlu.' });
  if (!country_id && !free_country)
    return res.status(400).json({ error: 'Ülke seçimi zorunlu.' });

  const slug = title.toLowerCase()
    .replace(/ğ/g,'g').replace(/ü/g,'u').replace(/ş/g,'s')
    .replace(/ı/g,'i').replace(/ö/g,'o').replace(/ç/g,'c')
    .replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'')
    + '-' + Date.now();

  let finalExcerpt = excerpt || null;
  // Konum bilgisini excerpt'e ekleme — ayrı alanlarda (country_name, city_name) gösteriliyor

  const [result] = await db.query(
    `INSERT INTO posts
      (author_id, title, slug, excerpt, content, cover_image, country_id, city_id,
       free_country, free_city, free_flag,
       venue_name, category, price, unsaid_note, visit_type, is_owner, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending')`,
    [
      req.user.id, title, slug, finalExcerpt, content, cover_image||null,
      country_id||null, city_id||null,
      free_country||null, free_city||null, free_flag||null,
      venue_name||null, category||null, price||null,
      unsaid_note.trim(),
      visit_type || 'visitor',
      is_owner ? 1 : 0
    ]
  );

  // Mail bildirimi gönder (hata olsa bile devam et)
  try {
    const [userRows] = await db.query('SELECT username FROM users WHERE id = ?', [req.user.id]);
    const username = userRows[0]?.username || 'Bilinmiyor';
    
    let countryName = free_country || null;
    let cityName    = free_city    || null;
    if (country_id) {
      const [[c]] = await db.query('SELECT name FROM countries WHERE id = ?', [country_id]);
      countryName = c?.name || countryName;
    }
    if (city_id) {
      const [[c]] = await db.query('SELECT name FROM cities WHERE id = ?', [city_id]);
      cityName = c?.name || cityName;
    }
    sendNewPostAlert({ title, excerpt: finalExcerpt, username, country: countryName, city: cityName }).catch(() => {});
  } catch(e) {}

  // Bağlantıları kaydet
  const links = req.body.links;
  if (links && Array.isArray(links) && links.length) {
    const postId = result.insertId;
    for (const link of links) {
      if (!link.url || !link.url.trim()) continue;
      await db.query(
        'INSERT INTO post_links (post_id, title, url, link_type) VALUES (?,?,?,?)',
        [postId, link.title || link.url, link.url.trim(), link.type || 'diger']
      ).catch(() => {});
    }
  }

  res.status(201).json({ id: result.insertId, message: 'Yazı gönderildi, onay bekliyor.' });
});

// ── Yazı durumunu güncelle (admin) ───────────────────────
router.put('/:id/status', authMiddleware, adminOnly, async (req, res) => {
  const { status } = req.body;
  if (!['published','rejected','pending'].includes(status))
    return res.status(400).json({ error: 'Geçersiz durum.' });

  // Yayınlanırken ülke/şehir otomatik DB'ye ekle
  if (status === 'published') {
    // Yazı sahibine +10 puan (ilk yayınlanmada)
    const [[pInfo]] = await db.query('SELECT author_id, status FROM posts WHERE id = ?', [req.params.id]);
    if (pInfo && pInfo.status !== 'published') {
      await db.query('UPDATE users SET points = COALESCE(points, 0) + 10 WHERE id = ?', [pInfo.author_id]).catch(()=>{});
    }
    const [postRows] = await db.query(
      'SELECT id, title, country_id, city_id, excerpt, free_country, free_city, free_flag FROM posts WHERE id = ?',
      [req.params.id]
    );
    const post = postRows[0];

    if (post) {
      // free_country / free_city kolonlarından veya excerpt'ten çıkar
      let freeCountry = post.free_country || null;
      let freeCity    = post.free_city    || null;
      let free_flag   = post.free_flag    || null;
      if (!freeCountry && post.excerpt) {
        const m = post.excerpt.match(/\[([^\]]+)\]/);
        if (m) {
          const parts = m[1].split(' · ');
          freeCountry = freeCountry || parts[0] || null;
          freeCity    = freeCity    || parts[1] || null;
        }
      }

      let finalCountryId = post.country_id;
      let finalCityId    = post.city_id;

      // Mevcut ülkenin kapak fotoğrafı yoksa Unsplash'ten çek
      if (finalCountryId && process.env.UNSPLASH_ACCESS_KEY) {
        try {
          const [[country]] = await db.query('SELECT name, cover_image FROM countries WHERE id = ?', [finalCountryId]);
          if (country && !country.cover_image) {
            const trToEn = {
        'Hollanda':'Netherlands','Almanya':'Germany','Fransa':'France','İspanya':'Spain',
        'İtalya':'Italy','Portekiz':'Portugal','Yunanistan':'Greece','Türkiye':'Turkey',
        'Japonya':'Japan','Çin':'China','Hindistan':'India','Brezilya':'Brazil',
        'Meksika':'Mexico','Kanada':'Canada','Avustralya':'Australia','Rusya':'Russia',
        'Polonya':'Poland','Macaristan':'Hungary','Romanya':'Romania','Bulgaristan':'Bulgaria',
        'Hırvatistan':'Croatia','İsviçre':'Switzerland','İsveç':'Sweden','Norveç':'Norway',
        'Danimarka':'Denmark','Finlandiya':'Finland','Belçika':'Belgium','Avusturya':'Austria',
        'Mısır':'Egypt','Fas':'Morocco','Tayland':'Thailand','Vietnam':'Vietnam',
        'Endonezya':'Indonesia','Singapur':'Singapore','İsrail':'Israel',
        'Birleşik Arap Emirlikleri':'United Arab Emirates','Güney Kore':'South Korea',
        'Yeni Zelanda':'New Zealand','Arjantin':'Argentina','Kolombiya':'Colombia',
        'Kosova':'Kosovo','Sırbistan':'Serbia','Ukrayna':'Ukraine',
      };
            const _searchName2 = trToEn[country.name] || country.name;
            const uRes = await fetch(
              `https://api.unsplash.com/search/photos?query=${encodeURIComponent(_searchName2 + ' travel landscape')}&per_page=1&orientation=landscape`,
              { headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` } }
            );
            const uData = await uRes.json();
            if (uData.results && uData.results[0]) {
              await db.query('UPDATE countries SET cover_image = ? WHERE id = ?',
                [uData.results[0].urls.regular, finalCountryId]);
            }
          }
        } catch(e) {}
      }

      // Ülke yoksa ekle
      if (!finalCountryId && freeCountry) {
        const slug = freeCountry.toLowerCase()
          .replace(/ğ/g,'g').replace(/ü/g,'u').replace(/ş/g,'s')
          .replace(/ı/g,'i').replace(/ö/g,'o').replace(/ç/g,'c')
          .replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'');
        const [existing] = await db.query('SELECT id FROM countries WHERE slug = ?', [slug]);
        if (existing.length) {
          finalCountryId = existing[0].id;
        } else {
          // Unsplash'ten kapak fotoğrafı çek
          let coverImage = null;
          if (process.env.UNSPLASH_ACCESS_KEY) {
            try {
              const trToEn = {
        'Hollanda':'Netherlands','Almanya':'Germany','Fransa':'France','İspanya':'Spain',
        'İtalya':'Italy','Portekiz':'Portugal','Yunanistan':'Greece','Türkiye':'Turkey',
        'Japonya':'Japan','Çin':'China','Hindistan':'India','Brezilya':'Brazil',
        'Meksika':'Mexico','Kanada':'Canada','Avustralya':'Australia','Rusya':'Russia',
        'Polonya':'Poland','Macaristan':'Hungary','Romanya':'Romania','Bulgaristan':'Bulgaria',
        'Hırvatistan':'Croatia','İsviçre':'Switzerland','İsveç':'Sweden','Norveç':'Norway',
        'Danimarka':'Denmark','Finlandiya':'Finland','Belçika':'Belgium','Avusturya':'Austria',
        'Mısır':'Egypt','Fas':'Morocco','Tayland':'Thailand','Vietnam':'Vietnam',
        'Endonezya':'Indonesia','Singapur':'Singapore','İsrail':'Israel',
        'Birleşik Arap Emirlikleri':'United Arab Emirates','Güney Kore':'South Korea',
        'Yeni Zelanda':'New Zealand','Arjantin':'Argentina','Kolombiya':'Colombia',
        'Kosova':'Kosovo','Sırbistan':'Serbia','Ukrayna':'Ukraine',
      };
              const _searchName1 = trToEn[freeCountry] || freeCountry;
              const uRes = await fetch(
                `https://api.unsplash.com/search/photos?query=${encodeURIComponent(_searchName1 + ' travel landscape')}&per_page=1&orientation=landscape`,
                { headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` } }
              );
              const uData = await uRes.json();
              if (uData.results && uData.results[0]) coverImage = uData.results[0].urls.regular;
            } catch(e) {}
          }
          const [r] = await db.query(
            'INSERT INTO countries (name, slug, flag_emoji, cover_image, is_active) VALUES (?, ?, ?, ?, 1)',
            [freeCountry, slug, free_flag||null, coverImage]
          );
          finalCountryId = r.insertId;
        }
      }

      // Şehir yoksa ekle
      if (!finalCityId && freeCity && finalCountryId) {
        const slug = freeCity.toLowerCase()
          .replace(/ğ/g,'g').replace(/ü/g,'u').replace(/ş/g,'s')
          .replace(/ı/g,'i').replace(/ö/g,'o').replace(/ç/g,'c')
          .replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'')
          + '-' + finalCountryId;
        const [existing] = await db.query('SELECT id FROM cities WHERE slug = ?', [slug]);
        if (existing.length) {
          finalCityId = existing[0].id;
          // Şehrin kapak fotoğrafı yoksa Unsplash'ten çek
          if (!existing[0].cover_image && process.env.UNSPLASH_ACCESS_KEY) {
            try {
              const trToEn = {'İstanbul':'Istanbul','Ankara':'Ankara','İzmir':'Izmir','Bursa':'Bursa','Antalya':'Antalya','Hollanda':'Netherlands','Almanya':'Germany'};
              const q = encodeURIComponent((trToEn[freeCity] || freeCity) + ' city travel');
              const uRes = await fetch(`https://api.unsplash.com/search/photos?query=${q}&per_page=1&orientation=landscape`, {
                headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` }
              });
              const uData = await uRes.json();
              if (uData.results && uData.results[0]) {
                await db.query('UPDATE cities SET cover_image = ? WHERE id = ?', [uData.results[0].urls.regular, existing[0].id]);
              }
            } catch(e) {}
          }
        } else {
          // Yeni şehir — Unsplash'ten kapak çek
          let cityCover = null;
          if (process.env.UNSPLASH_ACCESS_KEY) {
            try {
              const trToEn = {'İstanbul':'Istanbul','Ankara':'Ankara','İzmir':'Izmir','Bursa':'Bursa','Antalya':'Antalya'};
              const q = encodeURIComponent((trToEn[freeCity] || freeCity) + ' city travel');
              const uRes = await fetch(`https://api.unsplash.com/search/photos?query=${q}&per_page=1&orientation=landscape`, {
                headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` }
              });
              const uData = await uRes.json();
              if (uData.results && uData.results[0]) cityCover = uData.results[0].urls.regular;
            } catch(e) {}
          }
          const [r] = await db.query(
            'INSERT INTO cities (country_id, name, slug, cover_image, is_active) VALUES (?, ?, ?, ?, 1)',
            [finalCountryId, freeCity, slug, cityCover]
          );
          finalCityId = r.insertId;
        }
      }

      // Yazıyı güncelle
      await db.query(
        'UPDATE posts SET status=?, published_at=COALESCE(published_at, NOW()), country_id=?, city_id=? WHERE id=?',
        [status, finalCountryId || post.country_id, finalCityId || post.city_id, req.params.id]
      );
    } else {
      await db.query(
        'UPDATE posts SET status=?, published_at=COALESCE(published_at, NOW()) WHERE id=?',
        [status, req.params.id]
      );
    }
  } else {
    await db.query('UPDATE posts SET status=? WHERE id=?', [status, req.params.id]);
  }

  res.json({ message: 'Yazı durumu güncellendi.' });

  // Yayınlandıysa bucket list sahiplerine bildirim gönder
  if (status === 'published') {
    try {
      const [[pub]] = await db.query(
        'SELECT p.id, p.title, p.slug, p.author_id, p.free_country, p.free_city, u.username, u.full_name FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?',
        [req.params.id]
      );
      if (pub && pub.free_country) {
        const authorName = pub.full_name || pub.username;
        const dest = pub.free_city ? `${pub.free_country} · ${pub.free_city}` : pub.free_country;
        const msg  = `${authorName}, gitmek istediğin ${dest} hakkında yeni bir yazı yazdı! ✈️`;
        const [bucketUsers] = await db.query(
          `SELECT DISTINCT user_id FROM bucket_list
           WHERE country_name = ? AND user_id != ?`,
          [pub.free_country, pub.author_id]
        );
        for (const bu of bucketUsers) {
          await db.query(
            'INSERT INTO notifications (user_id, from_user_id, type, post_id, message) VALUES (?,?,?,?,?)',
            [bu.user_id, pub.author_id, 'bucket_post', pub.id, msg]
          ).catch(() => {});
        }
      }
    } catch(e) { /* sessizce geç */ }
  }
});

// ── Yazı sil (admin) ─────────────────────────────────────
router.delete('/:id', authMiddleware, async (req, res) => {
  const [posts] = await db.query('SELECT author_id FROM posts WHERE id = ?', [req.params.id]);
  if (!posts.length) return res.status(404).json({ error: 'Yazı bulunamadı.' });
  if (posts[0].author_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Bu yazıyı silme yetkiniz yok.' });
  await db.query('DELETE FROM posts WHERE id=?', [req.params.id]);
  res.json({ message: 'Yazı silindi.' });
});

// ── Yazı düzenle (yazar veya admin) ─────────────────────
router.put('/:id', authMiddleware, async (req, res) => {
  const [posts] = await db.query('SELECT author_id, status FROM posts WHERE id = ?', [req.params.id]);
  if (!posts.length) return res.status(404).json({ error: 'Yazı bulunamadı.' });
  if (posts[0].author_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).json({ error: 'Bu yazıyı düzenleme yetkiniz yok.' });

  const { title, content, excerpt, venue_name, category, price, unsaid_note, visit_type, is_owner, cover_image } = req.body;
  if (!title || !content) return res.status(400).json({ error: 'Başlık ve içerik zorunlu.' });
  if (!unsaid_note || !unsaid_note.trim()) return res.status(400).json({ error: '"Kimsenin söylemediği şey" zorunlu.' });

  // Admin değilse düzenleme sonrası tekrar onaya gönder
  const newStatus = req.user.role === 'admin' ? posts[0].status : 'pending';

  await db.query(
    `UPDATE posts SET title=?, content=?, excerpt=?, venue_name=?, category=?, price=?,
     unsaid_note=?, visit_type=?, is_owner=?, cover_image=?, status=? WHERE id=?`,
    [title, content, excerpt||null, venue_name||null, category||null, price||null,
     unsaid_note.trim(), visit_type||'visitor', is_owner?1:0, cover_image||null, newStatus, req.params.id]
  );
  res.json({ message: newStatus === 'pending' ? 'Yazı güncellendi, tekrar onay bekliyor.' : 'Yazı güncellendi.' });
});


// ── Yazı bildir (report) ────────────────────────────────
router.post('/:id/report', authMiddleware, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  // Aynı kullanıcı birden fazla report yapamaz
  const [existing] = await db.query(
    'SELECT id FROM post_reports WHERE user_id = ? AND post_id = ?', [userId, postId]
  );
  if (existing.length) return res.status(400).json({ error: 'Bu yazıyı zaten bildirdiniz.' });

  const { reason } = req.body;
  await db.query(
    'INSERT INTO post_reports (user_id, post_id, reason) VALUES (?, ?, ?)',
    [userId, postId, reason || 'other']
  );
  await db.query('UPDATE posts SET report_count = report_count + 1 WHERE id = ?', [postId]);

  res.json({ message: 'Yazı bildirildi. Teşekkürler.' });
});

// ── Arama (yazı + kullanıcı) ─────────────────────────────
module.exports = router;
