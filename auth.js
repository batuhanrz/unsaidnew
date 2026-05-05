const router  = require('express').Router();
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const db       = require('../config/db');
const { authMiddleware } = require('../middleware/auth');
const { sendNewUserAlert } = require('../mailer');

function sanitize(str) {
  if (!str) return '';
  return String(str).trim().replace(/<[^>]*>/g, '').substring(0, 255);
}

router.post('/register', async (req, res) => {
  const username  = sanitize(req.body.username);
  const email     = sanitize(req.body.email).toLowerCase();
  const password  = req.body.password;
  const full_name = sanitize(req.body.full_name);

  if (!username || !email || !password)
    return res.status(400).json({ error: 'Kullanıcı adı, email ve şifre zorunlu.' });
  if (password.length < 6)
    return res.status(400).json({ error: 'Şifre en az 6 karakter olmalı.' });
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username))
    return res.status(400).json({ error: 'Kullanıcı adı sadece harf, rakam ve alt çizgi içerebilir.' });

  try {
    const [existing] = await db.query(
      'SELECT id FROM users WHERE email = ? OR username = ?', [email, username]
    );
    if (existing.length > 0)
      return res.status(409).json({ error: 'Bu email veya kullanıcı adı zaten kullanılıyor.' });

    const hashed = await bcrypt.hash(password, 12);
    const [result] = await db.query(
      'INSERT INTO users (username, name, email, password) VALUES (?,?,?,?)',
      [username, full_name || username, email, hashed]
    );

    sendNewUserAlert({ username, email }).catch(() => {});

    const token = jwt.sign(
      { id: result.insertId, username, role: 'user' },
      process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.status(201).json({
      message: 'Kayıt başarılı!', token,
      user: { id: result.insertId, username, full_name: full_name||username, role: 'user' }
    });
  } catch (err) {
    console.error('REGISTER HATA:', err.message, err.code);
    res.status(500).json({ error: 'Kayıt sırasında hata oluştu.', detail: err.message });
  }
});

router.post('/login', async (req, res) => {
  const email    = sanitize(req.body.email).toLowerCase();
  const password = req.body.password;
  if (!email || !password)
    return res.status(400).json({ error: 'Email ve şifre zorunlu.' });
  try {
    const [users] = await db.query(
      'SELECT * FROM users WHERE email = ?', [email]
    );
    const dummyHash = '$2a$12$dummyhashtopreventtimingattacksxxxxx';
    const valid = users.length > 0
      ? await bcrypt.compare(password, users[0].password)
      : await bcrypt.compare(password, dummyHash).then(() => false);
    if (!valid || users.length === 0)
      return res.status(401).json({ error: 'Email veya şifre hatalı.' });
    const user = users[0];
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN }
    );
    res.json({ message: 'Giriş başarılı!', token,
      user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role, avatar_url: user.avatar_url }
    });
  } catch (err) {
    res.status(500).json({ error: 'Sunucu hatası.' });
  }
});

router.get('/me', authMiddleware, async (req, res) => {
  const [rows] = await db.query(
    'SELECT id, username, full_name, avatar_url, bio, role, created_at FROM users WHERE id = ?',
    [req.user.id]
  );
  res.json(rows[0]);
});

router.put('/me', authMiddleware, async (req, res) => {
  const full_name  = sanitize(req.body.full_name);
  const bio        = sanitize(req.body.bio);
  const avatar_url = req.body.avatar_url || null;

  if (avatar_url) {
    await db.query('UPDATE users SET full_name=?, bio=?, avatar_url=? WHERE id=?',
      [full_name, bio, avatar_url, req.user.id]);
  } else {
    await db.query('UPDATE users SET full_name=?, bio=? WHERE id=?',
      [full_name, bio, req.user.id]);
  }

  const [[user]] = await db.query(
    'SELECT id, username, full_name, bio, avatar_url FROM users WHERE id = ?', [req.user.id]
  );
  res.json({ message: 'Profil güncellendi.', user });
});

module.exports = router;
