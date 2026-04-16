const router = require('express').Router();
const db = require('../config/db');
const { authMiddleware, adminOnly } = require('../middleware/auth');

// ═══════════════════════════════════════
//  ÜLKELER
// ═══════════════════════════════════════

// Tüm ülkeleri getir (şehir sayısıyla birlikte)
router.get('/countries', async (req, res) => {
  const [rows] = await db.query(`
    SELECT c.*, 
           COUNT(DISTINCT ci.id) AS city_count,
           COUNT(DISTINCT CASE WHEN p.city_id IS NOT NULL THEN p.city_id ELSE NULL END) AS written_city_count,
           COUNT(DISTINCT p.id) AS post_count
    FROM countries c
    LEFT JOIN cities ci ON ci.country_id = c.id AND ci.is_active = 1
    LEFT JOIN posts p ON p.country_id = c.id AND p.status = 'published'
    WHERE c.is_active = 1
    GROUP BY c.id
    ORDER BY c.sort_order, c.name
  `);
  res.json(rows);
});

// Tek ülke + şehirleri
router.get('/countries/:slug', async (req, res) => {
  const [countries] = await db.query(
    'SELECT * FROM countries WHERE slug = ? AND is_active = 1', [req.params.slug]
  );
  if (!countries.length) return res.status(404).json({ error: 'Ülke bulunamadı.' });

  const country = countries[0];
  const [cities] = await db.query(`
    SELECT ci.*,
           COUNT(p.id) AS post_count
    FROM cities ci
    LEFT JOIN posts p ON p.city_id = ci.id AND p.status = 'published'
    WHERE ci.country_id = ? AND ci.is_active = 1
    GROUP BY ci.id
    ORDER BY ci.sort_order, ci.name
  `, [country.id]);

  // Ziyaret sayısını artır
  await db.query('UPDATE countries SET visit_count = visit_count + 1 WHERE id = ?', [country.id]);

  res.json({ ...country, cities });
});

// Ülke ekle (sadece admin)
router.post('/countries', authMiddleware, adminOnly, async (req, res) => {
  const { name, slug, flag_emoji, description, continent, currency, language, best_season, cover_image } = req.body;
  if (!name || !slug) return res.status(400).json({ error: 'Ad ve slug zorunlu.' });
  const [result] = await db.query(
    `INSERT INTO countries (name, slug, flag_emoji, description, continent, currency, language, best_season, cover_image, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [name, slug, flag_emoji||null, description||null, continent||null, currency||null, language||null, best_season||null, cover_image||null, req.user.id]
  );
  res.status(201).json({ id: result.insertId, message: 'Ülke eklendi.' });
});

// Ülke güncelle (admin) — kapak fotoğrafı dahil
router.put('/countries/:id', authMiddleware, adminOnly, async (req, res) => {
  const { name, flag_emoji, description, continent, currency, language, best_season, cover_image } = req.body;
  const id = parseInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz ID.' });
  await db.query(
    `UPDATE countries SET name=?, flag_emoji=?, description=?, continent=?, currency=?, language=?, best_season=?, cover_image=? WHERE id=?`,
    [name, flag_emoji||null, description||null, continent||null, currency||null, language||null, best_season||null, cover_image||null, id]
  );
  res.json({ message: 'Ülke güncellendi.' });
});

// ═══════════════════════════════════════
//  ŞEHİRLER
// ═══════════════════════════════════════

// Tek şehir detayı (ipuçları + sırlar + yazılar dahil)
router.get('/cities/:slug', async (req, res) => {
  const [cities] = await db.query(
    `SELECT ci.*, co.name AS country_name, co.slug AS country_slug, co.flag_emoji
     FROM cities ci
     JOIN countries co ON co.id = ci.country_id
     WHERE ci.slug = ? AND ci.is_active = 1`,
    [req.params.slug]
  );
  if (!cities.length) return res.status(404).json({ error: 'Şehir bulunamadı.' });

  const city = cities[0];

  // İpuçları
  const [tips] = await db.query(
    `SELECT t.*, u.username, u.avatar_url FROM tips t
     JOIN users u ON u.id = t.author_id
     WHERE t.city_id = ? AND t.status = 'approved'
     ORDER BY t.upvote_count DESC`,
    [city.id]
  );

  // Gizli noktalar
  const [secrets] = await db.query(
    `SELECT s.*, u.username FROM secrets s
     JOIN users u ON u.id = s.author_id
     WHERE s.city_id = ? AND s.status = 'approved'
     ORDER BY s.upvote_count DESC`,
    [city.id]
  );

  // Blog yazıları
  const [posts] = await db.query(
    `SELECT p.id, p.title, p.slug, p.excerpt, p.cover_image, p.published_at,
            p.venue_name, p.category, p.unsaid_note, p.visit_type,
            u.username, u.full_name,
            co.flag_emoji, co.name AS country_name,
            ci2.name AS city_name
     FROM posts p
     LEFT JOIN users u ON u.id = p.author_id
     LEFT JOIN countries co ON co.id = p.country_id
     LEFT JOIN cities ci2 ON ci2.id = p.city_id
     WHERE p.city_id = ? AND p.status = 'published'
     ORDER BY p.published_at DESC LIMIT 20`,
    [city.id]
  );

  res.json({ ...city, tips, secrets, posts });
});

// Şehir ekle (admin)
router.post('/cities', authMiddleware, adminOnly, async (req, res) => {
  const { country_id, name, slug, description, recommended_days, daily_budget, best_season } = req.body;
  const [result] = await db.query(
    `INSERT INTO cities (country_id, name, slug, description, recommended_days, daily_budget, best_season, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [country_id, name, slug, description, recommended_days, daily_budget, best_season, req.user.id]
  );
  res.status(201).json({ id: result.insertId, message: 'Şehir eklendi.' });
});


// Ülke için Unsplash'ten kapak fotoğrafı çek (admin)
router.post('/countries/:id/fetch-photo', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  const [[country]] = await db.query('SELECT name FROM countries WHERE id = ?', [id]);
  if (!country) return res.status(404).json({ error: 'Ülke bulunamadı.' });

  if (!process.env.UNSPLASH_ACCESS_KEY)
    return res.status(500).json({ error: 'Unsplash API key yok.' });

  try {
    // TR->EN çeviri haritası
    const trToEn = {
      'Hollanda':'Netherlands','Almanya':'Germany','Fransa':'France','İspanya':'Spain',
      'İtalya':'Italy','Portekiz':'Portugal','Yunanistan':'Greece','Türkiye':'Turkey',
      'Japonya':'Japan','Çin':'China','Hindistan':'India','Brezilya':'Brazil',
      'Arjantin':'Argentina','Meksika':'Mexico','Kanada':'Canada','Avustralya':'Australia',
      'Rusya':'Russia','Polonya':'Poland','Çek Cumhuriyeti':'Czech Republic',
      'Macaristan':'Hungary','Romanya':'Romania','Bulgaristan':'Bulgaria',
      'Hırvatistan':'Croatia','İsviçre':'Switzerland','İsveç':'Sweden',
      'Norveç':'Norway','Danimarka':'Denmark','Finlandiya':'Finland',
      'Belçika':'Belgium','Avusturya':'Austria','İrlanda':'Ireland',
      'Mısır':'Egypt','Fas':'Morocco','Güney Afrika':'South Africa',
      'Tayland':'Thailand','Vietnam':'Vietnam','Endonezya':'Indonesia',
      'Malezya':'Malaysia','Singapur':'Singapore','Filipinler':'Philippines',
      'İsrail':'Israel','Ürdün':'Jordan','Birleşik Arap Emirlikleri':'United Arab Emirates',
      'Suudi Arabistan':'Saudi Arabia','Kosova':'Kosovo','Sırbistan':'Serbia',
      'Bosna Hersek':'Bosnia and Herzegovina','Karadağ':'Montenegro',
      'Kuzey Makedonya':'North Macedonia','Arnavutluk':'Albania',
      'Ukrayna':'Ukraine','Beyaz Rusya':'Belarus','Azerbaycan':'Azerbaijan',
      'Gürcistan':'Georgia','Ermenistan':'Armenia','Kazakistan':'Kazakhstan',
      'Peru':'Peru','Kolombiya':'Colombia','Şili':'Chile','Küba':'Cuba',
      'Yeni Zelanda':'New Zealand','Güney Kore':'South Korea','Tayvan':'Taiwan',
    };
    const searchName = trToEn[country.name] || country.name;
    const query = encodeURIComponent(searchName + ' travel landscape');
    const uRes = await fetch(
      `https://api.unsplash.com/search/photos?query=${query}&per_page=1&orientation=landscape`,
      { headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` } }
    );
    const uData = await uRes.json();
    if (!uData.results || !uData.results[0])
      return res.status(404).json({ error: 'Fotoğraf bulunamadı.' });

    const photoUrl = uData.results[0].urls.regular;
    await db.query('UPDATE countries SET cover_image = ? WHERE id = ?', [photoUrl, id]);
    res.json({ url: photoUrl, message: 'Fotoğraf güncellendi.' });
  } catch(e) {
    res.status(500).json({ error: 'Unsplash hatası: ' + e.message });
  }
});


// Tüm ülkelerin bayraklarını güncelle (admin - tek seferlik)
router.post('/countries/fix-flags', authMiddleware, adminOnly, async (req, res) => {
  const { flags } = req.body; // [{name, flag_emoji}]
  if (!flags || !flags.length) return res.status(400).json({ error: 'flags gerekli.' });
  
  let updated = 0;
  for (const f of flags) {
    if (!f.name || !f.flag_emoji) continue;
    const [r] = await db.query(
      'UPDATE countries SET flag_emoji = ? WHERE name = ?',
      [f.flag_emoji, f.name]
    );
    if (r.affectedRows > 0) updated++;
  }
  res.json({ message: `${updated} ülkenin bayrağı güncellendi.` });
});


// Şehir fotoğrafı çek (admin)
router.post('/cities/:id/fetch-photo', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  const [[city]] = await db.query('SELECT id, name FROM cities WHERE id = ?', [id]);
  if (!city) return res.status(404).json({ error: 'Şehir bulunamadı.' });

  if (!process.env.UNSPLASH_ACCESS_KEY)
    return res.status(500).json({ error: 'Unsplash API key yok.' });

  try {
    const q = encodeURIComponent(city.name + ' city travel landscape');
    const uRes = await fetch(
      `https://api.unsplash.com/search/photos?query=${q}&per_page=1&orientation=landscape`,
      { headers: { 'Authorization': `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` } }
    );
    const uData = await uRes.json();
    if (!uData.results || !uData.results[0])
      return res.status(404).json({ error: 'Fotoğraf bulunamadı.' });

    const url = uData.results[0].urls.regular;
    await db.query('UPDATE cities SET cover_image = ? WHERE id = ?', [url, id]);
    res.json({ url, message: 'Fotoğraf güncellendi.' });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;

// Ülke sil (admin)
router.delete('/countries/:id', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz ID.' });

  const [rows] = await db.query('SELECT id FROM countries WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Ülke bulunamadı.' });

  await db.query('DELETE FROM countries WHERE id = ?', [id]);
  res.json({ message: 'Ülke silindi.' });
});

// Şehir sil (admin)
router.delete('/cities/:id', authMiddleware, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz ID.' });

  const [rows] = await db.query('SELECT id FROM cities WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Şehir bulunamadı.' });

  await db.query('DELETE FROM cities WHERE id = ?', [id]);
  res.json({ message: 'Şehir silindi.' });
});
