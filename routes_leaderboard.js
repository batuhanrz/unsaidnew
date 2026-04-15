const router = require('express').Router();
const db     = require('./config/db');
const { authMiddleware } = require('./middleware/auth');

const POINTS = { save: 10, comment: 5, like: 3, post: 2 };

function getBadge(points) {
  if (points >= 200) return { name: 'Efsane',  emoji: '⭐', level: 5 };
  if (points >= 100) return { name: 'Seyyah',  emoji: '🌍', level: 4 };
  if (points >= 50)  return { name: 'Kaşif',   emoji: '🗺️', level: 3 };
  if (points >= 20)  return { name: 'Gezgin',  emoji: '✈️', level: 2 };
  return               { name: 'Yolcu',   emoji: '🧳', level: 1 };
}

const POINTS_SQL = `
  SELECT
    u.id, u.username, u.full_name, u.avatar_url, u.created_at,
    COUNT(DISTINCT p.id) AS post_count,
    COALESCE(SUM(sc.sc), 0) AS saves_received,
    COALESCE(SUM(lc.lc), 0) AS likes_received,
    COALESCE(SUM(cc.cc), 0) AS comments_received,
    (COUNT(DISTINCT p.id) * 2 +
     COALESCE(SUM(sc.sc), 0) * 10 +
     COALESCE(SUM(lc.lc), 0) * 3 +
     COALESCE(SUM(cc.cc), 0) * 5) AS total_points
  FROM users u
  LEFT JOIN posts p ON p.author_id = u.id AND p.status = 'published'
  LEFT JOIN (SELECT post_id, COUNT(*) AS sc FROM saves GROUP BY post_id) sc ON sc.post_id = p.id
  LEFT JOIN (SELECT post_id, COUNT(*) AS lc FROM likes GROUP BY post_id) lc ON lc.post_id = p.id
  LEFT JOIN (SELECT post_id, COUNT(*) AS cc FROM comments WHERE status='approved' GROUP BY post_id) cc ON cc.post_id = p.id
  GROUP BY u.id
`;

// ── Liderboard (public) ───────────────────────────────────
router.get('/leaderboard', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 10, 50);
    const [rows] = await db.query(POINTS_SQL + ` ORDER BY total_points DESC LIMIT ?`, [limit]);
    const result = rows.map((u, i) => ({
      rank: i + 1,
      id: u.id,
      username: u.username,
      full_name: u.full_name,
      avatar_url: u.avatar_url,
      post_count: Number(u.post_count),
      saves_received: Number(u.saves_received),
      likes_received: Number(u.likes_received),
      comments_received: Number(u.comments_received),
      total_points: Number(u.total_points),
      badge: getBadge(Number(u.total_points))
    }));
    res.json(result);
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Liderboard yüklenemedi.' });
  }
});

// ── Kendi puanım ─────────────────────────────────────────
router.get('/my-points', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const [rows] = await db.query(POINTS_SQL + ` ORDER BY total_points DESC`);
    const idx = rows.findIndex(r => r.id === userId);
    if (idx === -1) return res.json({ total_points: 0, rank: rows.length + 1, badge: getBadge(0), post_count: 0, saves_received: 0, likes_received: 0, comments_received: 0 });
    const u = rows[idx];
    res.json({
      total_points: Number(u.total_points),
      rank: idx + 1,
      post_count: Number(u.post_count),
      saves_received: Number(u.saves_received),
      likes_received: Number(u.likes_received),
      comments_received: Number(u.comments_received),
      badge: getBadge(Number(u.total_points))
    });
  } catch (err) {
    res.status(500).json({ error: 'Puan yüklenemedi.' });
  }
});

// ── Puan config ───────────────────────────────────────────
router.get('/leaderboard/config', (req, res) => {
  res.json({
    points: POINTS,
    badges: [
      { name: 'Yolcu',  emoji: '🧳', min: 0,   max: 19  },
      { name: 'Gezgin', emoji: '✈️', min: 20,  max: 49  },
      { name: 'Kaşif',  emoji: '🗺️', min: 50,  max: 99  },
      { name: 'Seyyah', emoji: '🌍', min: 100, max: 199 },
      { name: 'Efsane', emoji: '⭐', min: 200, max: null }
    ]
  });
});

module.exports = router;
