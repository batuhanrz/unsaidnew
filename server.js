require('dotenv').config();
const express = require('express');
const cors    = require('express').Router;
const rateLimit = require('express-rate-limit');
const path    = require('path');

const app = express();

// ─── CORS — Hem TR hem yurt dışından erişim ────
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─── RATE LIMIT — Spam/saldırı koruması ────────
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000, // 15 dakika
  max: 20,
  message: { error: 'Çok fazla istek, 15 dakika sonra tekrar dene.' }
}));

// ─── STATİK DOSYALAR (HTML, CSS, görseller) ────
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ─── API ROTLARI ────────────────────────────────
app.use('/api/auth',    require('./routes/auth'));
app.use('/api',         require('./routes/destinations'));
app.use('/api/posts',   require('./routes/posts'));
app.use('/api',         require('./routes/content'));

// ─── SAĞLIK KONTROLÜ ───────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', site: 'batuhanriza.com', time: new Date() });
});

// ─── TÜM DİĞER ROTLAR → index.html (SPA) ───────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─── VERİTABANI TABLOLARINI OTO OLUŞTUR ────────
const db = require('./config/db');
async function initDB() {
  const queries = [
    `CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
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
      description TEXT,
      cover_image VARCHAR(255),
      visit_count INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS cities (
      id INT AUTO_INCREMENT PRIMARY KEY,
      country_id INT NOT NULL,
      name VARCHAR(100) NOT NULL,
      slug VARCHAR(100) NOT NULL,
      description TEXT,
      cover_image VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (country_id) REFERENCES countries(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS posts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      country_id INT,
      city_id INT,
      title VARCHAR(255) NOT NULL,
      slug VARCHAR(255) UNIQUE NOT NULL,
      content LONGTEXT NOT NULL,
      cover_image VARCHAR(255),
      status ENUM('pending','published','rejected') DEFAULT 'pending',
      views INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS tips (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      city_id INT,
      content TEXT NOT NULL,
      category VARCHAR(50),
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS secrets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      city_id INT,
      title VARCHAR(255),
      content TEXT NOT NULL,
      location VARCHAR(255),
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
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
  } catch(e) {
    console.error('❌ DB init hatası:', e.message);
  }
}
initDB();

// ─── SUNUCUYU BAŞLAT ───────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`
  ✈️  Unsaid — batuhanriza.com
  🚀  Sunucu çalışıyor: http://localhost:${PORT}
  🗄️  Veritabanı: ${process.env.DB_NAME}
  🌍  Ortam: ${process.env.NODE_ENV}
  `);
});
