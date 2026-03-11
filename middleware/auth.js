const jwt = require('jsonwebtoken');

// Giriş yapmış kullanıcı kontrolü
const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Giriş yapman gerekiyor.' });

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Oturum süresi dolmuş, tekrar giriş yap.' });
  }
};

// Admin kontrolü
const adminOnly = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekiyor.' });
  }
  next();
};

// Opsiyonel auth (giriş yapmamış da görebilir)
const optionalAuth = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    try { req.user = jwt.verify(token, process.env.JWT_SECRET); } catch {}
  }
  next();
};

module.exports = { authMiddleware, adminOnly, optionalAuth };
