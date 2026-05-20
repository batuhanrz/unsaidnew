require('dotenv').config();
const express     = require('express');
const cors        = require('cors');
const path        = require('path');
const http        = require('http');
const { WebSocketServer } = require('ws');
const jwt         = require('jsonwebtoken');
const helmet      = require('helmet');
const rateLimit   = require('express-rate-limit');

const app    = express();
const server = http.createServer(app);
app.set('trust proxy', 1);

// ─── WEBSOCKET ────────────────────────────────
const wss = new WebSocketServer({ server });
const wsClients = new Map();

wss.on('connection', (ws, req) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    if (!token) return ws.close();
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    ws.userId = decoded.id;
    wsClients.set(decoded.id, ws);
    ws.on('close', () => wsClients.delete(decoded.id));
    ws.on('error', () => wsClients.delete(decoded.id));
  } catch(e) { ws.close(); }
});

function wsSendToUser(userId, data) {
  const ws = wsClients.get(userId);
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));
}
module.exports.wsSendToUser = wsSendToUser;

// ─── CORS ────────────────────────────────────
app.use(cors({
  origin: '*',
  methods: ['GET','POST','PUT','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization'],
  optionsSuccessStatus: 200
}));
app.options('*', cors());

// ─── GÜVENLİK ────────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: false,   // Cloudinary görselleri için gerekli
  contentSecurityPolicy: false        // Frontend inline script için gerekli
}));

// Rate limiting — login
const loginLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,  // 5 dakika
  max: 10,                   // max 10 deneme
  message: { error: 'Çok fazla deneme yaptınız. 5 dakika bekleyin.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate limiting — genel API
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,  // 1 dakika
  max: 120,                  // max 120 istek/dk
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/forgot-password', loginLimiter);
app.use('/api', apiLimiter);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─── DOSYA YÜKLEME (multer) ───────────────────
const multer = require('multer');
const fs     = require('fs');
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext  = path.extname(file.originalname).toLowerCase();
    const name = Date.now() + '-' + Math.round(Math.random() * 1e6) + ext;
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const mime = file.mimetype.toLowerCase();
    if (mime.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Sadece görsel dosyaları yükleyebilirsin.'));
    }
  }
});

// Genel resim yükleme endpoint'i (Cloudinary)
const cloudinary = require('./cloudinary');
app.post('/api/upload', upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Dosya bulunamadı.' });
  try {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: 'unsaid',
      transformation: [{ width: 1200, crop: 'limit', quality: 'auto', fetch_format: 'auto' }]
    });
    // Geçici dosyayı sil
    const fs = require('fs');
    fs.unlink(req.file.path, () => {});
    res.json({ url: result.secure_url, public_id: result.public_id });
  } catch(e) {
    res.status(500).json({ error: 'Yükleme başarısız: ' + e.message });
  }
});

// Çoklu fotoğraf yükleme (yazı fotoğrafları)
app.post('/api/upload/multiple', upload.array('images', 10), async (req, res) => {
  if (!req.files || !req.files.length) return res.status(400).json({ error: 'Dosya bulunamadı.' });
  try {
    const cloudinary = require('./cloudinary');
    const fs = require('fs');
    const urls = [];
    for (const file of req.files) {
      const result = await cloudinary.uploader.upload(file.path, {
        folder: 'unsaid/posts',
        transformation: [{ width: 1200, crop: 'limit', quality: 'auto', fetch_format: 'auto' }]
      });
      fs.unlink(file.path, () => {});
      urls.push({ url: result.secure_url, public_id: result.public_id });
    }
    res.json({ urls });
  } catch(e) {
    res.status(500).json({ error: 'Yükleme başarısız: ' + e.message });
  }
});

// ─── STATİK DOSYALAR (HTML, CSS, görseller) ────
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ─── API ROTLARI ────────────────────────────────



app.get('/api/stats', async (req, res) => {
  try {
    const [[{ countries }]] = await db.query('SELECT COUNT(*) AS countries FROM countries');
    const [[{ cities }]]    = await db.query('SELECT COUNT(*) AS cities FROM cities');
    const [[{ posts }]]     = await db.query("SELECT COUNT(*) AS posts FROM posts WHERE status = 'published'");
    const [[{ users }]]     = await db.query('SELECT COUNT(*) AS users FROM users WHERE email_verified = 1');
    const [[{ matches }]]   = await db.query('SELECT COUNT(*) AS matches FROM travel_plans');
    res.json({ countries, cities, posts, users, matches });
  } catch(e) {
    res.json({ countries: 0, cities: 0, posts: 0, users: 0, matches: 0 });
  }
});

// Top gezginler
app.get('/api/top-travelers', async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT 
        u.id, u.username, u.full_name, u.avatar_url,
        COUNT(DISTINCT p.id) AS post_count,
        COALESCE(SUM(p.likes_count), 0) AS total_likes,
        COUNT(DISTINCT tp.id) AS plan_count,
        (COUNT(DISTINCT p.id) * 10 + COALESCE(SUM(p.likes_count), 0) * 2 + COUNT(DISTINCT tp.id) * 5) AS score
      FROM users u
      LEFT JOIN posts p ON p.user_id = u.id AND p.status = 'published'
      LEFT JOIN travel_plans tp ON tp.user_id = u.id
      WHERE u.email_verified = 1 AND u.role != 'admin'
      GROUP BY u.id
      HAVING post_count > 0 OR plan_count > 0
      ORDER BY score DESC
      LIMIT 5
    `);
    res.json(rows);
  } catch(e) {
    res.json([]);
  }
});

// Live activity with avatars
app.get('/api/matches/activity', async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT 
        tp.country_name AS country,
        tp.city_name    AS city,
        tp.vehicle_type,
        tp.companion_slots,
        tp.companion_filled,
        tp.created_at,
        u.username,
        u.avatar_url,
        u.full_name
      FROM travel_plans tp
      JOIN users u ON u.id = tp.user_id
      WHERE tp.date_to >= CURDATE() OR (tp.date_to IS NULL AND tp.date_from >= CURDATE())
      ORDER BY tp.created_at DESC
    `);

    // JS'de grupla
    const groups = {};
    rows.forEach(r => {
      const key = (r.country || '') + '||' + (r.city || '');
      if (!groups[key]) {
        groups[key] = {
          country: r.country,
          city: r.city,
          last_activity: r.created_at,
          vehicle_type: r.vehicle_type,
          companion_slots: r.companion_slots || 0,
          companion_filled: r.companion_filled || 0,
          travelers: []
        };
      }
      if (groups[key].travelers.length < 3) {
        groups[key].travelers.push({ username: r.username, avatar_url: r.avatar_url, full_name: r.full_name });
      }
      // Yol arkadaşı arayan planı öne çıkar
      if (r.companion_slots > 0) {
        groups[key].vehicle_type    = r.vehicle_type;
        groups[key].companion_slots = r.companion_slots;
        groups[key].companion_filled = r.companion_filled || 0;
      }
    });

    const result = Object.values(groups)
      .map(g => ({ ...g, traveler_count: g.travelers.length }))
      .sort((a, b) => b.traveler_count - a.traveler_count || new Date(b.last_activity) - new Date(a.last_activity))
      .slice(0, 6);

    res.json(result);
  } catch(e) {
    console.error('matches/activity hata:', e.message);
    res.json([]);
  }
});

app.use('/api/auth',    require('./routes/auth'));
app.use('/api',         require('./routes/admin'));
app.use('/api',         require('./routes/destinations'));
app.use('/api/posts',   require('./routes/posts'));
app.use('/api',         require('./routes/social'));
app.use('/api',         require('./routes/content'));
app.use('/api',         require('./routes_leaderboard'));
app.use('/api',         require('./routes_follow'));
app.use('/api',         require('./routes_ai'));
app.use('/api',         require('./routes_links'));
// ── RESEND AUDIENCE ID ───────────────────────────────────
app.get('/api/admin/audience-id', async (req, res) => {
  try {
    const r = await fetch('https://api.resend.com/audiences', {
      headers: { 'Authorization': 'Bearer ' + process.env.RESEND_API_KEY }
    });
    const data = await r.json();
    res.json(data);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── RESEND AUDIENCE SYNC ─────────────────────────────────
app.post('/api/admin/sync-audience', async (req, res) => {
  // JWT admin kontrolü
  try {
    const authHeader = req.headers['authorization'] || '';
    const tok = authHeader.replace('Bearer ', '');
    if (!tok) return res.status(403).json({ error: 'Token gerekli.' });
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(tok, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin yetkisi gerekli.' });
  } catch(e) {
    return res.status(403).json({ error: 'Geçersiz token.' });
  }
  try {
    const [users] = await db.query(
      "SELECT id, email, username, full_name FROM users WHERE email IS NOT NULL AND email != '' AND is_unsubscribed = 0"
    );
    const RESEND_API_KEY = process.env.RESEND_API_KEY;
    const AUDIENCE_ID   = process.env.RESEND_AUDIENCE_ID;

    if (!AUDIENCE_ID) return res.status(400).json({ error: 'RESEND_AUDIENCE_ID env eksik.' });

    let added = 0;
    for (const u of users) {
      try {
        const r = await fetch('https://api.resend.com/audiences/' + AUDIENCE_ID + '/contacts', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email:      u.email,
            first_name: u.full_name || u.username || '',
            unsubscribed: false
          })
        });
        if (r.ok) added++;
      } catch(e) {}
    }
    res.json({ total: users.length, added });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── BROADCAST MAİL ──────────────────────────────────────


// ── KULLANICI LİSTESİ (Mail seçimi için) ─────────────────
app.get('/api/admin/users-list', async (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Yetkisiz.' });
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin gerekli.' });
    const [users] = await db.query(
      `SELECT id, username, full_name, email, avatar_url, email_verified, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    res.json(users);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── BROADCAST TEST MAİLİ (sadece admin'e) ───────────────
app.post('/api/admin/test-broadcast', async (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Yetkisiz.' });
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin gerekli.' });
  } catch(e) { return res.status(401).json({ error: 'Geçersiz token.' }); }

  const { subject, html } = req.body;
  if (!subject || !html) return res.status(400).json({ error: 'Konu ve içerik zorunlu.' });

  const SITE_URL = process.env.SITE_URL || 'https://batuhanriza.com';
  const adminEmail = process.env.ADMIN_EMAIL || 'batuhan@batuhanriza.com';

  // Admin hesabını DB'den çek
  try {
    const [admins] = await db.query(
      "SELECT id, email, username, full_name FROM users WHERE role = 'admin' LIMIT 1"
    );
    const u = admins[0] || { id: 0, email: adminEmail, username: 'batuhan_rz', full_name: 'Batuhan' };

    const trackingParam = `ref=email&uid=${u.id}`;
    const crypto = require('crypto');
    const API_HOST = process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
      : 'https://patient-vision-production.up.railway.app';
    const unsubToken = crypto.createHmac('sha256', process.env.JWT_SECRET || 'secret')
      .update(String(u.id)).digest('hex').substring(0, 16);
    const unsubUrl = `${API_HOST}/api/unsubscribe?uid=${u.id}&token=${unsubToken}`;
    const personalHtml = html
      .replace(/href="https:\/\/batuhanriza\.com"/g,        `href="${SITE_URL}?${trackingParam}"`)
      .replace(/href="https:\/\/batuhanriza\.com\?([^"]*)"/g, `href="${SITE_URL}?$1&uid=${u.id}"`)
      .replace(/href="(https:\/\/batuhanriza\.com\/[^"?]*)"/g, `href="$1?${trackingParam}"`)
      .replace(/mailto:(?:mail|batuhan)@batuhanriza\.com\?subject=Abonelikten%20Cik/g, unsubUrl);

    const finalHtml = personalHtml
      .replace(/\{\{username\}\}/g, u.username || u.full_name || 'Gezgin')
      .replace(/Merhaba,/g, `Merhaba ${u.username || u.full_name || 'Gezgin'},`);

    // [TEST] prefix ekle konu başlığına
    const testSubject = '[TEST] ' + subject;

    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'UnsaidAtlas <noreply@batuhanriza.com>',
        to: [adminEmail],
        subject: testSubject,
        html: finalHtml,
        text: finalHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
      })
    });

    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data.message || JSON.stringify(data) });
    res.json({ ok: true, sentTo: adminEmail, subject: testSubject });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/send-broadcast', async (req, res) => {
  // Admin kontrolü
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Yetkisiz.' });
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin gerekli.' });
  } catch(e) { return res.status(401).json({ error: 'Geçersiz token.' }); }

  const { subject, html } = req.body;
  if (!subject || !html) return res.status(400).json({ error: 'Konu ve içerik zorunlu.' });

  const SITE_URL = process.env.SITE_URL || 'https://batuhanriza.com';

  try {
    // Seçili veya tüm doğrulanmış kullanıcıları çek
    const { userIds } = req.body;
    let users;
    if (userIds && userIds.length) {
      const placeholders = userIds.map(() => '?').join(',');
      [users] = await db.query(
        `SELECT id, email, username, full_name FROM users WHERE id IN (${placeholders})`,
        userIds
      );
    } else {
      [users] = await db.query(
        "SELECT id, email, username, full_name FROM users WHERE email IS NOT NULL AND email != '' AND is_unsubscribed = 0"
      );
    }

    let sent = 0, failed = 0, errors = [];

    for (const u of users) {
      // Her kullanıcıya özel izleme linki — tüm linkleri kişiselleştir
      const trackingParam = `ref=email&uid=${u.id}`;
      const crypto = require('crypto');
      const unsubToken = crypto.createHmac('sha256', process.env.JWT_SECRET || 'secret')
        .update(String(u.id)).digest('hex').substring(0, 16);
      const API_HOST = process.env.RAILWAY_PUBLIC_DOMAIN
        ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
        : 'https://patient-vision-production.up.railway.app';
      const unsubUrl = `${API_HOST}/api/unsubscribe?uid=${u.id}&token=${unsubToken}`;
      const personalHtml = html
        .replace(/href="https:\/\/batuhanriza\.com"/g,       `href="${SITE_URL}?${trackingParam}"`)
        .replace(/href="https:\/\/batuhanriza\.com\?([^"]*)"/g, `href="${SITE_URL}?$1&uid=${u.id}"`)
        .replace(/href="(https:\/\/batuhanriza\.com\/[^"?]*)"/g, `href="$1?${trackingParam}"`)
        .replace(/mailto:(?:mail|batuhan)@batuhanriza\.com\?subject=Abonelikten%20Cik/g, unsubUrl);

      // Kişisel selamlama — mail içinde {{username}} varsa değiştir
      const finalHtml = personalHtml
        .replace(/\{\{username\}\}/g, u.username || u.full_name || 'Gezgin')
        .replace(/Merhaba,/g, `Merhaba ${u.username || u.full_name || 'Gezgin'},`);

      try {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: 'UnsaidAtlas <noreply@batuhanriza.com>',
            to: [u.email],
            subject,
            html: finalHtml,
            text: finalHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
          })
        });
        if (r.ok) { sent++; }
        else {
          const errData = await r.json();
          failed++;
          errors.push({ email: u.email, error: errData.message || JSON.stringify(errData) });
        }
      } catch(e) {
        failed++;
        errors.push({ email: u.email, error: e.message });
      }

      // Rate limit: 2 mail/sn (Resend limiti aşmamak için)
      await new Promise(r => setTimeout(r, 500));
    }

    res.json({
      total: users.length,
      sent,
      failed,
      errors: errors.length ? errors : undefined
    });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── ARAMA ────────────────────────────────────────────────
app.get('/api/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ countries:[], cities:[], posts:[], users:[] });
  const like = '%' + q + '%';
  try {
    const [countries] = await db.query(
      `SELECT c.id, c.name, c.slug, c.flag_emoji,
              COUNT(DISTINCT ci.id) AS city_count
       FROM countries c
       LEFT JOIN cities ci ON ci.country_id = c.id AND ci.is_active = 1
       WHERE c.name LIKE ? AND c.is_active = 1
       GROUP BY c.id LIMIT 5`, [like]
    );
    const [cities] = await db.query(
      `SELECT ci.id, ci.name, ci.slug, co.name AS country_name, co.flag_emoji
       FROM cities ci
       JOIN countries co ON co.id = ci.country_id
       WHERE ci.name LIKE ? AND ci.is_active = 1
       LIMIT 5`, [like]
    );
    const [posts] = await db.query(
      `SELECT p.id, p.title, p.slug, p.country_name, p.city_name
       FROM posts p
       WHERE p.status = 'published' AND (p.title LIKE ? OR p.content LIKE ?)
       LIMIT 5`, [like, like]
    );
    const [users] = await db.query(
      `SELECT id, username, full_name, avatar_url
       FROM users
       WHERE username LIKE ? OR full_name LIKE ?
       LIMIT 5`, [like, like]
    );
    res.json({ countries, cities, posts, users });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.use('/api',         require('./routes_tips'));
app.use('/api',         require('./routes_push'));
app.use('/api',         require('./routes_messages'));
app.use('/api',         require('./routes/routes_match'));


// ─── GİRİŞ LOGLARI (Admin) ──────────────────────
app.get('/api/login-logs', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Token gerekli.' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin yetkisi gerekli.' });

    const limit  = Math.min(parseInt(req.query.limit) || 50, 500);
    const source = req.query.source || null;
    const params = source ? [source, limit] : [limit];
    const where  = source ? 'WHERE ll.source = ?' : '';

    const [logs] = await db.query(
      `SELECT ll.id, ll.user_id, ll.ip, ll.user_agent, ll.source, ll.email_uid, ll.created_at,
              u.username, u.full_name, u.email,
              eu.username AS email_username
       FROM login_logs ll
       JOIN users u ON u.id = ll.user_id
       LEFT JOIN users eu ON eu.id = ll.email_uid
       ${where}
       ORDER BY ll.created_at DESC
       LIMIT ?`, params
    );
    res.json(logs);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});


// ── ABONELİKTEN ÇIKMA ────────────────────────────────────
app.get('/api/unsubscribe', async (req, res) => {
  const { uid, token } = req.query;
  if (!uid) return res.redirect('https://batuhanriza.com/unsubscribe.html?error=invalid');
  try {
    const crypto = require('crypto');
    const expected = crypto.createHmac('sha256', process.env.JWT_SECRET || 'secret')
      .update(String(uid)).digest('hex').substring(0, 16);
    if (token !== expected) return res.redirect('https://batuhanriza.com/unsubscribe.html?error=invalid');
    await db.query('UPDATE users SET is_unsubscribed = 1 WHERE id = ?', [uid]);
    res.redirect('https://batuhanriza.com/unsubscribe.html?success=1');
  } catch(e) {
    res.redirect('https://batuhanriza.com/unsubscribe.html?error=server');
  }
});

// ─── SAĞLIK KONTROLÜ ───────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', site: 'batuhanriza.com', time: new Date() });
});

// ─── TÜM DİĞER ROTLAR → index.html (SPA) ───────
// catch-all kaldırıldı — frontend Hostinger'da

// ─── VERİTABANI TABLOLARINI OTO OLUŞTUR ────────
const db = require('./config/db');
async function initDB() {
  const queries = [
    `CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100),
      username VARCHAR(50) UNIQUE,
      email VARCHAR(150) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      role ENUM('admin','user') DEFAULT 'user',
      avatar VARCHAR(255),
      bio TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS countries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      slug VARCHAR(100) UNIQUE NOT NULL,
      flag_emoji VARCHAR(10),
      description TEXT,
      continent VARCHAR(50),
      currency VARCHAR(50),
      language VARCHAR(100),
      best_season VARCHAR(100),
      cover_image VARCHAR(255),
      visit_count INT DEFAULT 0,
      sort_order INT DEFAULT 0,
      is_active TINYINT(1) DEFAULT 1,
      created_by INT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS cities (
      id INT AUTO_INCREMENT PRIMARY KEY,
      country_id INT NOT NULL,
      name VARCHAR(100) NOT NULL,
      slug VARCHAR(100) NOT NULL,
      description TEXT,
      cover_image VARCHAR(255),
      recommended_days INT,
      daily_budget VARCHAR(50),
      best_season VARCHAR(100),
      sort_order INT DEFAULT 0,
      is_active TINYINT(1) DEFAULT 1,
      created_by INT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (country_id) REFERENCES countries(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS posts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      author_id INT,
      country_id INT,
      city_id INT,
      title VARCHAR(255) NOT NULL,
      slug VARCHAR(255) UNIQUE NOT NULL,
      excerpt TEXT,
      content LONGTEXT NOT NULL,
      cover_image VARCHAR(255),
      status ENUM('pending','published','rejected') DEFAULT 'pending',
      views INT DEFAULT 0,
      published_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS tips (
      id INT AUTO_INCREMENT PRIMARY KEY,
      author_id INT,
      city_id INT,
      content TEXT NOT NULL,
      category VARCHAR(50),
      upvote_count INT DEFAULT 0,
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS secrets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      author_id INT,
      city_id INT,
      title VARCHAR(255),
      content TEXT NOT NULL,
      location VARCHAR(255),
      upvote_count INT DEFAULT 0,
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS comments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      post_id INT NOT NULL,
      user_id INT,
      content TEXT NOT NULL,
      status ENUM('approved','pending','rejected') DEFAULT 'approved',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS likes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      post_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_like (user_id, post_id)
    )`
  ];
  try {
    for (const q of queries) await db.query(q);
    // Admin kullanıcı oluştur (yoksa)
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash('Admin123!', 12);
    await db.query(`INSERT IGNORE INTO users (name, email, password, role) VALUES (?, ?, ?, 'admin')`,
      ['Batuhan', 'batuhan@batuhanriza.com', hash]);
    console.log('✅ Veritabanı tabloları hazır');

    // ── Mevcut DB'ye eksik sütunları güvenle ekle (zaten varsa hata vermez) ──
    const safeAlter = async (sql) => { try { await db.query(sql); } catch(e) {} };

    // users
    await safeAlter(`ALTER TABLE users ADD COLUMN username VARCHAR(50) UNIQUE`);
    await safeAlter(`ALTER TABLE users ADD COLUMN full_name VARCHAR(100)`);
    await safeAlter(`ALTER TABLE users ADD COLUMN avatar_url VARCHAR(255)`);
    await safeAlter(`ALTER TABLE users ADD COLUMN email_verified TINYINT(1) DEFAULT 0`);

    // Profil fotoğrafları
    await db.query(`CREATE TABLE IF NOT EXISTS message_requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      from_user_id INT NOT NULL,
      to_user_id INT NOT NULL,
      status ENUM('pending','accepted','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_request (from_user_id, to_user_id),
      FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    await db.query(`CREATE TABLE IF NOT EXISTS user_photos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      url VARCHAR(500) NOT NULL,
      public_id VARCHAR(200),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    await db.query(`CREATE TABLE IF NOT EXISTS user_photo_likes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      photo_id INT NOT NULL,
      user_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_like (photo_id, user_id),
      FOREIGN KEY (photo_id) REFERENCES user_photos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
    await safeAlter(`ALTER TABLE users ADD COLUMN reset_token VARCHAR(64)`);
    await safeAlter(`ALTER TABLE users ADD COLUMN reset_token_expires DATETIME`);
    await safeAlter(`ALTER TABLE users ADD COLUMN verification_token VARCHAR(64)`);
    await safeAlter(`ALTER TABLE users ADD COLUMN is_suspended TINYINT(1) DEFAULT 0`);
    await safeAlter(`ALTER TABLE users ADD COLUMN is_unsubscribed TINYINT(1) DEFAULT 0`);
    await safeAlter(`ALTER TABLE travel_plans ADD COLUMN vehicle_type ENUM('ucak','otobus','araba','motor','tren','diger') DEFAULT NULL`);
    await safeAlter(`ALTER TABLE travel_plans ADD COLUMN vehicle_subtype VARCHAR(20) DEFAULT NULL`);
    await safeAlter(`ALTER TABLE travel_plans ADD COLUMN departure_name VARCHAR(100) DEFAULT NULL`);
    await safeAlter(`ALTER TABLE travel_plans ADD COLUMN companion_slots TINYINT DEFAULT 0`);
    await safeAlter(`ALTER TABLE travel_plans ADD COLUMN companion_filled TINYINT DEFAULT 0`);
    await safeAlter(`UPDATE users SET email_verified = 1 WHERE role = 'admin'`);
    await safeAlter(`DELETE ps1 FROM push_subscriptions ps1 INNER JOIN push_subscriptions ps2 WHERE ps1.id > ps2.id AND ps1.endpoint = ps2.endpoint`);
    await safeAlter(`ALTER TABLE push_subscriptions ADD UNIQUE KEY unique_endpoint (endpoint(500))`);

    // countries
    await safeAlter(`ALTER TABLE countries ADD COLUMN flag_emoji VARCHAR(10)`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN continent VARCHAR(50)`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN currency VARCHAR(50)`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN language VARCHAR(100)`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN best_season VARCHAR(100)`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN sort_order INT DEFAULT 0`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN is_active TINYINT(1) DEFAULT 1`);
    await safeAlter(`UPDATE countries SET is_active = 1 WHERE is_active IS NULL`);
    await safeAlter(`ALTER TABLE countries ADD COLUMN created_by INT`);

    // cities
    await safeAlter(`ALTER TABLE cities ADD COLUMN recommended_days INT`);
    await safeAlter(`ALTER TABLE cities ADD COLUMN daily_budget VARCHAR(50)`);
    await safeAlter(`ALTER TABLE cities ADD COLUMN best_season VARCHAR(100)`);
    await safeAlter(`ALTER TABLE cities ADD COLUMN sort_order INT DEFAULT 0`);
    await safeAlter(`ALTER TABLE cities ADD COLUMN is_active TINYINT(1) DEFAULT 1`);
    await safeAlter(`UPDATE cities SET is_active = 1 WHERE is_active IS NULL`);
    await safeAlter(`ALTER TABLE cities ADD COLUMN created_by INT`);

    // posts
    await safeAlter(`ALTER TABLE posts ADD COLUMN author_id INT`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN excerpt TEXT`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN published_at TIMESTAMP NULL`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN venue_name VARCHAR(255)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN category VARCHAR(50)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN price VARCHAR(100)`);
    await safeAlter(`ALTER TABLE posts MODIFY COLUMN price VARCHAR(255)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN free_country VARCHAR(100)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN free_city VARCHAR(100)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN free_flag VARCHAR(10)`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN unsaid_note TEXT`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN visit_type ENUM('visitor','local') DEFAULT 'visitor'`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN is_owner TINYINT(1) DEFAULT 0`);
    await safeAlter(`ALTER TABLE posts ADD COLUMN report_count INT DEFAULT 0`);

    // post_reports
    await db.query(`CREATE TABLE IF NOT EXISTS post_reports (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      post_id INT NOT NULL,
      reason VARCHAR(100) DEFAULT 'other',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_report (user_id, post_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    // post_photos
    await db.query(`CREATE TABLE IF NOT EXISTS post_photos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      post_id INT NOT NULL,
      url VARCHAR(500) NOT NULL,
      public_id VARCHAR(255),
      caption TEXT,
      like_count INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    await db.query(`CREATE TABLE IF NOT EXISTS photo_likes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      photo_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_photo_like (user_id, photo_id)
    )`);

    // helpful_votes
    await db.query(`CREATE TABLE IF NOT EXISTS helpful_votes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      post_id INT NOT NULL,
      vote ENUM('helpful','unhelpful') NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_vote (user_id, post_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    // saves
    await db.query(`CREATE TABLE IF NOT EXISTS saves (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      post_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_save (user_id, post_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    // push_subscriptions
    await db.query(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // travel_plans
    await db.query(`CREATE TABLE IF NOT EXISTS travel_plans (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      country_name VARCHAR(100) NOT NULL,
      city_name VARCHAR(100),
      date_from DATE NOT NULL,
      date_to DATE,
      description VARCHAR(500),
      travel_style ENUM('solo','cift','aile','grup','genel') DEFAULT 'genel',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // conversations
    await db.query(`CREATE TABLE IF NOT EXISTS conversations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user1_id INT NOT NULL,
      user2_id INT NOT NULL,
      last_message_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_conv (user1_id, user2_id),
      FOREIGN KEY (user1_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (user2_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    await db.query(`CREATE TABLE IF NOT EXISTS messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      conversation_id INT NOT NULL,
      sender_id INT NOT NULL,
      content TEXT,
      image_url VARCHAR(500) DEFAULT NULL,
      is_read TINYINT(1) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
    await safeAlter('ALTER TABLE messages ADD COLUMN image_url VARCHAR(500) DEFAULT NULL');

    // tips & secrets
    await safeAlter(`ALTER TABLE tips ADD COLUMN author_id INT`);
    await safeAlter(`ALTER TABLE tips ADD COLUMN upvote_count INT DEFAULT 0`);
    await safeAlter(`ALTER TABLE secrets ADD COLUMN author_id INT`);
    await safeAlter(`ALTER TABLE secrets ADD COLUMN upvote_count INT DEFAULT 0`);


    // follows
    await db.query(`CREATE TABLE IF NOT EXISTS follows (
      id INT AUTO_INCREMENT PRIMARY KEY,
      follower_id INT NOT NULL,
      following_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_follow (follower_id, following_id),
      FOREIGN KEY (follower_id)  REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // notifications
    await db.query(`CREATE TABLE IF NOT EXISTS notifications (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id     INT NOT NULL,
      from_user_id INT,
      type        ENUM('like','comment','save','follow') NOT NULL,
      post_id     INT DEFAULT NULL,
      message     VARCHAR(255),
      is_read     TINYINT(1) DEFAULT 0,
      created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id)      REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (post_id)      REFERENCES posts(id) ON DELETE CASCADE
    )`);


    // tips
    await db.query(`CREATE TABLE IF NOT EXISTS tips (
      id INT AUTO_INCREMENT PRIMARY KEY,
      author_id INT NOT NULL,
      title VARCHAR(255) NOT NULL,
      content TEXT NOT NULL,
      category ENUM('ulasim','yemek','konaklama','guzergah','para','guvenlik','kultur','teknoloji','genel') DEFAULT 'genel',
      country_name VARCHAR(100),
      city_name VARCHAR(100),
      emoji VARCHAR(10),
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    await db.query(`CREATE TABLE IF NOT EXISTS tip_likes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      tip_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_tip_like (user_id, tip_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (tip_id) REFERENCES tips(id) ON DELETE CASCADE
    )`);

    // post_links
    await db.query(`CREATE TABLE IF NOT EXISTS post_links (
      id INT AUTO_INCREMENT PRIMARY KEY,
      post_id INT NOT NULL,
      title VARCHAR(255) NOT NULL,
      url VARCHAR(500) NOT NULL,
      description VARCHAR(255),
      link_type ENUM('konaklama','restoran','aktivite','ulasim','alisveris','diger') DEFAULT 'diger',
      click_count INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    // login_logs
    await db.query(`CREATE TABLE IF NOT EXISTS login_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      ip VARCHAR(64),
      user_agent VARCHAR(500),
      source VARCHAR(50) DEFAULT 'manual',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
    await safeAlter(`ALTER TABLE login_logs ADD COLUMN source VARCHAR(50) DEFAULT 'manual'`);
    await safeAlter(`ALTER TABLE login_logs ADD COLUMN email_uid INT DEFAULT NULL`);

    console.log('✅ Schema güncellemeleri tamamlandı');
  } catch(e) {
    console.error('❌ DB init hatası:', e.message);
  }
}
initDB();

// ─── SUNUCUYU BAŞLAT ───────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`
  ✈️  Unsaid — batuhanriza.com
  🚀  Sunucu çalışıyor: http://localhost:${PORT}
  🗄️  Veritabanı: ${process.env.DB_NAME}
  🌍  Ortam: ${process.env.NODE_ENV}
  `);
});
