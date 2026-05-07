const router   = require('express').Router();
const db       = require('./config/db');
const { authMiddleware } = require('./middleware/auth');
let sendPushToUser;
try { sendPushToUser = require('./routes_push').sendPushToUser; } catch(e) {}
let wsSendToUser;
try { wsSendToUser = require('./server').wsSendToUser; } catch(e) {}

// ── KONUŞMA BAŞLAT VEYA VAR OLANLA DEVam ─────────────────
router.post('/conversations', authMiddleware, async (req, res) => {
  const myId     = req.user.id;
  const { userId } = req.body;

  if (!userId) return res.status(400).json({ error: 'Kullanıcı ID gerekli.' });
  if (parseInt(userId) === myId) return res.status(400).json({ error: 'Kendinle mesajlaşamazsın.' });

  try {
    // Mevcut konuşma var mı?
    const [existing] = await db.query(`
      SELECT id FROM conversations
      WHERE (user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)
      LIMIT 1
    `, [myId, userId, userId, myId]);

    if (existing.length) return res.json({ id: existing[0].id });

    const [result] = await db.query(
      'INSERT INTO conversations (user1_id, user2_id) VALUES (?,?)',
      [myId, userId]
    );
    res.status(201).json({ id: result.insertId });
  } catch(e) {
    res.status(500).json({ error: 'Konuşma başlatılamadı.' });
  }
});

// ── KENDİ KONUŞMALARINI GETİR ─────────────────────────────
router.get('/conversations', authMiddleware, async (req, res) => {
  try {
    const [convs] = await db.query(`
      SELECT c.id, c.last_message_at,
             CASE WHEN c.user1_id = ? THEN c.user2_id ELSE c.user1_id END AS other_user_id,
             u.username AS other_username, u.full_name AS other_name,
             (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message,
             (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id AND sender_id != ? AND is_read = 0) AS unread_count
      FROM conversations c
      JOIN users u ON u.id = CASE WHEN c.user1_id = ? THEN c.user2_id ELSE c.user1_id END
      WHERE c.user1_id = ? OR c.user2_id = ?
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
    `, [req.user.id, req.user.id, req.user.id, req.user.id, req.user.id]);
    res.json(convs);
  } catch(e) {
    res.status(500).json({ error: 'Konuşmalar yüklenemedi.' });
  }
});

// ── TEKİL KONUŞMA + MESAJLAR ──────────────────────────────
router.get('/conversations/:id/messages', authMiddleware, async (req, res) => {
  const convId = parseInt(req.params.id);
  try {
    // Yetki kontrolü
    const [[conv]] = await db.query(
      'SELECT * FROM conversations WHERE id = ?', [convId]
    );
    if (!conv) return res.status(404).json({ error: 'Konuşma bulunamadı.' });
    if (conv.user1_id !== req.user.id && conv.user2_id !== req.user.id)
      return res.status(403).json({ error: 'Bu konuşmaya erişim yetkin yok.' });

    // Mesajları getir
    const [messages] = await db.query(`
      SELECT m.*, u.username, u.full_name
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = ?
      ORDER BY m.created_at ASC
      LIMIT 100
    `, [convId]);

    // Okunmamışları okundu yap
    await db.query(
      'UPDATE messages SET is_read = 1 WHERE conversation_id = ? AND sender_id != ?',
      [convId, req.user.id]
    );

    // Diğer kullanıcı bilgisi
    const otherId = conv.user1_id === req.user.id ? conv.user2_id : conv.user1_id;
    const [[other]] = await db.query(
      'SELECT id, username, full_name FROM users WHERE id = ?', [otherId]
    );

    res.json({ messages, other, conv });
  } catch(e) {
    res.status(500).json({ error: 'Mesajlar yüklenemedi.' });
  }
});

// ── MESAJ GÖNDER ─────────────────────────────────────────
router.post('/conversations/:id/messages', authMiddleware, async (req, res) => {
  const convId  = parseInt(req.params.id);
  const { content, image_url } = req.body;

  if (!content?.trim() && !image_url) return res.status(400).json({ error: 'Mesaj veya görsel zorunlu.' });
  if (content && content.trim().length > 2000) return res.status(400).json({ error: 'Mesaj çok uzun.' });

  try {
    const [[conv]] = await db.query('SELECT * FROM conversations WHERE id = ?', [convId]);
    if (!conv) return res.status(404).json({ error: 'Konuşma bulunamadı.' });
    if (conv.user1_id !== req.user.id && conv.user2_id !== req.user.id)
      return res.status(403).json({ error: 'Yetki yok.' });

    const [result] = await db.query(
      'INSERT INTO messages (conversation_id, sender_id, content, image_url) VALUES (?,?,?,?)',
      [convId, req.user.id, content?.trim()||null, image_url||null]
    );

    // Son mesaj zamanını güncelle
    await db.query('UPDATE conversations SET last_message_at = NOW() WHERE id = ?', [convId]);

    // Bildirim gönder
    try {
      const otherId = conv.user1_id === req.user.id ? conv.user2_id : conv.user1_id;
      const [[me]]  = await db.query('SELECT username, full_name FROM users WHERE id = ?', [req.user.id]);
      const fromName = me ? (me.full_name || me.username) : 'Biri';
      await db.query(
        'INSERT INTO notifications (user_id, from_user_id, type, message) VALUES (?,?,?,?)',
        [otherId, req.user.id, 'comment', fromName + ' sana mesaj gönderdi: ' + content.trim().substring(0,50)]
      );
      // Push notification
      if (sendPushToUser) {
        sendPushToUser(otherId, {
          title: fromName + ' sana mesaj gönderdi',
          body: content.trim().substring(0, 100),
          icon: '/apple-touch-icon.png',
          badge: '/favicon-32.png',
          url: '/mesajlar.html?conv=' + convId
        });
      }
      // WebSocket ile anlık bildirim
      if (wsSendToUser) {
        wsSendToUser(otherId, {
          type: 'new_message',
          convId,
          message: msg
        });
      }
    } catch(e2) {}

    const [[msg]] = await db.query(
      'SELECT m.*, u.username, u.full_name FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?',
      [result.insertId]
    );
    res.status(201).json(msg);
  } catch(e) {
    res.status(500).json({ error: 'Mesaj gönderilemedi.' });
  }
});

// ── OKUNMAMIS MESAJ SAYISI ────────────────────────────────
router.get('/messages/unread-count', authMiddleware, async (req, res) => {
  try {
    const [[{ count }]] = await db.query(`
      SELECT COUNT(*) AS count FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.user1_id = ? OR c.user2_id = ?) AND m.sender_id != ? AND m.is_read = 0
    `, [req.user.id, req.user.id, req.user.id]);
    res.json({ count });
  } catch(e) {
    res.json({ count: 0 });
  }
});

module.exports = router;
