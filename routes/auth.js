const router  = require('express').Router();
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const crypto   = require('crypto');
const db       = require('../config/db');
const { authMiddleware } = require('../middleware/auth');
const { sendNewUserAlert, sendVerificationEmail, sendPasswordResetEmail, sendWelcomeEmail } = require('../config/mailer');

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
    const verifyToken = crypto.randomBytes(32).toString('hex');
    const [result] = await db.query(
      'INSERT INTO users (username, name, email, password, email_verified, verification_token) VALUES (?,?,?,?,0,?)',
      [username, full_name || username, email, hashed, verifyToken]
    );

    sendNewUserAlert({ username, email }).catch(() => {});
    sendVerificationEmail({ toEmail: email, username, token: verifyToken }).catch(() => {});

    res.status(201).json({
      message: 'Kayıt başarılı! Email adresine doğrulama linki gönderdik. Lütfen emailini kontrol et.',
      requiresVerification: true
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
    if (user.is_suspended) {
      return res.status(403).json({ error: 'Hesabınız askıya alınmıştır. Detaylı bilgi için mail@batuhanriza.com adresine yazın.' });
    }
    if (!user.email_verified) {
      const newToken = crypto.randomBytes(32).toString('hex');
      await db.query('UPDATE users SET verification_token = ? WHERE id = ?', [newToken, user.id]);
      sendVerificationEmail({ toEmail: user.email, username: user.username, token: newToken }).catch(() => {});
      return res.status(403).json({ error: 'Email adresin doğrulanmamış. Yeni doğrulama linki gönderildi, emailini kontrol et.', requiresVerification: true });
    }
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN }
    );
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
    const ua = req.headers['user-agent'] || null;
    db.query('INSERT INTO login_logs (user_id, ip, user_agent, source) VALUES (?,?,?,?)', [user.id, ip, ua, 'manual']).catch(()=>{});
    res.json({ message: 'Giriş başarılı!', token,
      user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role, avatar_url: user.avatar_url }
    });
  } catch (err) {
    res.status(500).json({ error: 'Sunucu hatası.' });
  }
});

router.get('/verify', async (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).json({ error: 'Token gerekli.' });
  try {
    const [users] = await db.query(
      'SELECT id, username, role, email FROM users WHERE verification_token = ? AND email_verified = 0', [token]
    );
    if (!users.length) return res.status(400).json({ error: 'Geçersiz veya kullanılmış token.' });
    const user = users[0];
    await db.query('UPDATE users SET email_verified = 1, verification_token = NULL WHERE id = ?', [user.id]);
    const jwtToken = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN }
    );
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
    const ua = req.headers['user-agent'] || null;
    db.query('INSERT INTO login_logs (user_id, ip, user_agent, source) VALUES (?,?,?,?)', [user.id, ip, ua, 'email_verify']).catch(()=>{});
    sendWelcomeEmail({ toEmail: user.email, username: user.username }).catch(() => {});
    res.json({ message: 'Email doğrulandı!', token: jwtToken, user: { id: user.id, username: user.username, role: user.role } });
  } catch(err) {
    res.status(500).json({ error: 'Doğrulama sırasında hata oluştu.' });
  }
});

router.post('/resend-verification', async (req, res) => {
  const email = (req.body.email || '').toLowerCase().trim();
  if (!email) return res.status(400).json({ error: 'Email gerekli.' });
  try {
    const [users] = await db.query('SELECT id, username, email_verified FROM users WHERE email = ?', [email]);
    if (!users.length) return res.status(400).json({ error: 'Bu email ile kayıtlı kullanıcı bulunamadı.' });
    if (users[0].email_verified) return res.status(400).json({ error: 'Email zaten doğrulanmış.' });
    const newToken = crypto.randomBytes(32).toString('hex');
    await db.query('UPDATE users SET verification_token = ? WHERE id = ?', [newToken, users[0].id]);
    const { sendVerificationEmail } = require('../config/mailer');
    await sendVerificationEmail({ toEmail: email, username: users[0].username, token: newToken });
    res.json({ message: 'Doğrulama maili tekrar gönderildi.' });
  } catch(e) {
    res.status(500).json({ error: 'Hata oluştu.' });
  }
});


// ── Şifremi Unuttum ──────────────────────────────────────
router.post('/forgot-password', async (req, res) => {
  const email = (req.body.email || '').toLowerCase().trim();
  if (!email) return res.status(400).json({ error: 'Email gerekli.' });
  try {
    const [users] = await db.query('SELECT id, username FROM users WHERE email = ?', [email]);
    // Güvenlik: kullanıcı yoksa da aynı mesajı döndür
    if (users.length) {
      const resetToken = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 3600000); // 1 saat
      await db.query('UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?', [resetToken, expiresAt, users[0].id]);
      sendPasswordResetEmail({ toEmail: email, username: users[0].username, token: resetToken }).catch(() => {});
    }
    res.json({ message: 'Eğer bu email kayıtlıysa şifre sıfırlama linki gönderildi.' });
  } catch(e) {
    res.status(500).json({ error: 'Hata oluştu.' });
  }
});

// ── Şifre Sıfırla ─────────────────────────────────────────
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ error: 'Token ve şifre gerekli.' });
  if (password.length < 6) return res.status(400).json({ error: 'Şifre en az 6 karakter olmalı.' });
  try {
    const [users] = await db.query(
      'SELECT id FROM users WHERE reset_token = ? AND reset_token_expires > NOW()',
      [token]
    );
    if (!users.length) return res.status(400).json({ error: 'Geçersiz veya süresi dolmuş link.' });
    const hashed = await bcrypt.hash(password, 12);
    await db.query('UPDATE users SET password = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?', [hashed, users[0].id]);
    res.json({ message: 'Şifren başarıyla güncellendi! Giriş yapabilirsin.' });
  } catch(e) {
    res.status(500).json({ error: 'Hata oluştu.' });
  }
});

// ── Şifre Değiştir (giriş yapmış kullanıcı) ──────────────
router.post('/change-password', authMiddleware, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Mevcut ve yeni şifre gerekli.' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'Yeni şifre en az 6 karakter olmalı.' });
  try {
    const [users] = await db.query('SELECT password FROM users WHERE id = ?', [req.user.id]);
    if (!users.length) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    const valid = await bcrypt.compare(currentPassword, users[0].password);
    if (!valid) return res.status(401).json({ error: 'Mevcut şifre yanlış.' });
    const hashed = await bcrypt.hash(newPassword, 12);
    await db.query('UPDATE users SET password = ? WHERE id = ?', [hashed, req.user.id]);
    res.json({ message: 'Şifren başarıyla değiştirildi.' });
  } catch(e) {
    res.status(500).json({ error: 'Hata oluştu.' });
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
  const full_name = sanitize(req.body.full_name);
  const bio       = sanitize(req.body.bio);
  await db.query('UPDATE users SET full_name=?, bio=? WHERE id=?', [full_name, bio, req.user.id]);
  res.json({ message: 'Profil güncellendi.' });
});


// ── Oturum Logu (email linkinden gelenler) ───────────────
router.post('/log-session', authMiddleware, async (req, res) => {
  try {
    const ip     = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
    const ua     = req.headers['user-agent'] || null;
    const source = req.body.source || 'email_link';
    // Aynı kullanıcıdan son 5 dk içinde aynı source'dan log varsa tekrar ekleme
    const [recent] = await db.query(
      'SELECT id FROM login_logs WHERE user_id = ? AND source = ? AND created_at > DATE_SUB(NOW(), INTERVAL 5 MINUTE)',
      [req.user.id, source]
    );
    if (!recent.length) {
      await db.query(
        'INSERT INTO login_logs (user_id, ip, user_agent, source, email_uid) VALUES (?,?,?,?,?)',
        [req.user.id, ip, ua, source, req.body.email_uid || null]
      );
    }
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: 'Log hatası.' });
  }
});

module.exports = router;
