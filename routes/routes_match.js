const router = require('express').Router();
const db     = require('../config/db');
const { authMiddleware } = require('../middleware/auth');

// ── SEYAHAT PLANI EKLE ───────────────────────────────────
router.post('/travel-plans', authMiddleware, async (req, res) => {
  const { country_name, city_name, date_from, date_to, description, travel_style, vehicle_type, vehicle_subtype, companion_slots, departure_name } = req.body;
  if (!country_name) return res.status(400).json({ error: 'Ülke zorunlu.' });
  if (!date_from)    return res.status(400).json({ error: 'Gidiş tarihi zorunlu.' });

  try {
    // Aynı planı tekrar eklemesin
    await db.query(
      'DELETE FROM travel_plans WHERE user_id = ? AND country_name = ? AND date_from = ?',
      [req.user.id, country_name, date_from]
    );

    const [result] = await db.query(
      `INSERT INTO travel_plans (user_id, country_name, city_name, date_from, date_to, description, travel_style, vehicle_type, vehicle_subtype, companion_slots, departure_name)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [req.user.id, country_name, city_name||null, date_from, date_to||null,
       description?.trim()||null, travel_style||'genel', vehicle_type||null, vehicle_subtype||null, companion_slots||0, departure_name||null]
    );

    // Aynı ülkeye/şehre gidecek diğer kullanıcılara bildirim gönder
    try {
      const cityCondition = city_name ? 'AND tp.city_name = ?' : '';
      const cityParams = city_name ? [req.user.id, country_name, city_name] : [req.user.id, country_name];
      const [matchingUsers] = await db.query(`
        SELECT DISTINCT tp.user_id, u.username
        FROM travel_plans tp
        JOIN users u ON u.id = tp.user_id
        WHERE tp.user_id != ?
          AND tp.country_name = ?
          ${cityCondition}
          AND (tp.date_to >= CURDATE() OR (tp.date_to IS NULL AND tp.date_from >= CURDATE()))
      `, cityParams);

      if (matchingUsers.length > 0) {
        const [[me]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
        const myName = me ? (me.full_name || me.username) : 'Biri';
        const dest = city_name ? `${country_name} · ${city_name}` : country_name;
        const message = `${myName} senin gittiğin ${dest} rotasına seyahat planı ekledi! 🗺️`;

        for (const u of matchingUsers) {
          await db.query(
            'INSERT INTO notifications (user_id, from_user_id, type, message) VALUES (?,?,?,?)',
            [u.user_id, req.user.id, 'match', message]
          ).catch(() => {});
        }
      }
    } catch(e) { /* bildirim hatası sessizce geç */ }

    res.status(201).json({ id: result.insertId, message: 'Plan eklendi!' });

    // Bucket list sahiplerine bildirim gönder
    try {
      const [[me]] = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
      const myName = me ? (me.full_name || me.username) : 'Biri';
      const dest   = city_name ? `${country_name} · ${city_name}` : country_name;
      const msg    = `${myName}, gitmek istediğin ${dest} için seyahat planı oluşturdu! 🗺️`;
      const [bucketUsers] = await db.query(
        'SELECT DISTINCT user_id FROM bucket_list WHERE country_name = ? AND user_id != ?',
        [country_name, req.user.id]
      );
      for (const bu of bucketUsers) {
        await db.query(
          'INSERT INTO notifications (user_id, from_user_id, type, message) VALUES (?,?,?,?)',
          [bu.user_id, req.user.id, 'bucket_plan', msg]
        ).catch(() => {});
      }
    } catch(e) { /* sessizce geç */ }
  } catch(e) {
    res.status(500).json({ error: 'Plan eklenemedi: ' + e.message });
  }
});

// ── KENDİ PLANLARINI GETİR ───────────────────────────────
router.get('/travel-plans/mine', authMiddleware, async (req, res) => {
  try {
    const [plans] = await db.query(
      `SELECT * FROM travel_plans WHERE user_id = ? AND (date_to IS NULL OR date_to >= CURDATE())
       ORDER BY date_from ASC`,
      [req.user.id]
    );
    res.json(plans);
  } catch(e) {
    res.status(500).json({ error: 'Planlar yüklenemedi.' });
  }
});

// ── PLAN SİL ─────────────────────────────────────────────
router.delete('/travel-plans/:id', authMiddleware, async (req, res) => {
  try {
    await db.query('DELETE FROM travel_plans WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ message: 'Plan silindi.' });
  } catch(e) {
    res.status(500).json({ error: 'Silinemedi.' });
  }
});

// ── EŞLEŞEN GEZGİNLERİ BUL ───────────────────────────────
router.get('/travel-plans/matches', authMiddleware, async (req, res) => {
  const { country_name, date_from, date_to } = req.query;

  try {
    // Önce kullanıcının kendi planlarını al, sonra eşleşenleri bul
    let conditions = ['tp.user_id != ?', "tp.date_from >= CURDATE()"];
    let params     = [req.user.id];

    if (country_name) { conditions.push('tp.country_name = ?'); params.push(country_name); }
    if (date_from && date_to) {
      conditions.push('tp.date_from <= ? AND (tp.date_to >= ? OR tp.date_to IS NULL)');
      params.push(date_to, date_from);
    } else if (date_from) {
      conditions.push('tp.date_from BETWEEN ? AND DATE_ADD(?, INTERVAL 30 DAY)');
      params.push(date_from, date_from);
    }

    const [matches] = await db.query(`
      SELECT tp.*, u.username, u.full_name, u.avatar_url,
             COUNT(p.id) AS post_count
      FROM travel_plans tp
      JOIN users u ON u.id = tp.user_id
      LEFT JOIN posts p ON p.author_id = tp.user_id AND p.status = 'published'
      WHERE ${conditions.join(' AND ')}
      GROUP BY tp.id
      ORDER BY tp.date_from ASC
      LIMIT 30
    `, params);

    res.json(matches);
  } catch(e) {
    res.status(500).json({ error: 'Eşleşmeler yüklenemedi.' });
  }
});

// ── TÜM AÇIK PLANLAR (explore) ───────────────────────────
router.get('/travel-plans', async (req, res) => {
  const country   = req.query.country   || null;
  const dateFrom  = req.query.date_from || null;
  const dateTo    = req.query.date_to   || null;
  const myUserId  = req.query.my_user_id ? parseInt(req.query.my_user_id) : null;
  const limit     = Math.min(parseInt(req.query.limit)||20, 50);

  try {
    let where  = "(tp.date_to >= CURDATE() OR (tp.date_to IS NULL AND tp.date_from >= CURDATE()))";
    let params = [];
    if (country) { where += ' AND tp.country_name = ?'; params.push(country); }
    if (myUserId) { where += ' AND tp.user_id != ?'; params.push(myUserId); }

    // Tarih aralığı overlap filtresi — en az 1 gün kesişim
    if (dateFrom && dateTo) {
      where += ' AND tp.date_from <= ? AND (tp.date_to >= ? OR tp.date_to IS NULL)';
      params.push(dateTo, dateFrom);
    } else if (dateFrom) {
      where += ' AND (tp.date_to >= ? OR tp.date_to IS NULL)';
      params.push(dateFrom);
    }

    params.push(limit);

    const [plans] = await db.query(`
      SELECT tp.*, u.username, u.full_name, u.avatar_url,
             COUNT(DISTINCT p.id) AS post_count
      FROM travel_plans tp
      JOIN users u ON u.id = tp.user_id
      LEFT JOIN posts p ON p.author_id = tp.user_id AND p.status = 'published'
      WHERE ${where}
      GROUP BY tp.id
      ORDER BY tp.date_from ASC
      LIMIT ?
    `, params);

    res.json(plans);
  } catch(e) {
    res.status(500).json({ error: 'Planlar yüklenemedi: ' + e.message });
  }
});


// ── Koltuk dolu/boş güncelle ─────────────────────────────
router.put('/travel-plans/:id/companion-filled', authMiddleware, async (req, res) => {
  const id = parseInt(req.params.id);
  const { filled } = req.body;
  try {
    // Sadece kendi planı güncellenebilsin
    const [plans] = await db.query('SELECT user_id, companion_slots FROM travel_plans WHERE id = ?', [id]);
    if (!plans.length) return res.status(404).json({ error: 'Plan bulunamadı.' });
    if (plans[0].user_id !== req.user.id) return res.status(403).json({ error: 'Yetkisiz.' });
    const maxSlots = plans[0].companion_slots;
    const newFilled = Math.max(0, Math.min(parseInt(filled) || 0, maxSlots));
    await db.query('UPDATE travel_plans SET companion_filled = ? WHERE id = ?', [newFilled, id]);
    res.json({ ok: true, companion_filled: newFilled, companion_slots: maxSlots });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
