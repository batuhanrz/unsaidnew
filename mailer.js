const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  host: process.env.MAIL_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.MAIL_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.MAIL_USER,
    pass: process.env.MAIL_PASS,
  },
});

// ── Yeni kullanıcı kaydı bildirimi ──────────────────────
async function sendNewUserAlert({ username, email }) {
  if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return;
  try {
    await transporter.sendMail({
      from: `"Unsaid" <${process.env.MAIL_USER}>`,
      to: process.env.ADMIN_EMAIL,
      subject: '👤 Yeni Kullanıcı Kaydı — Unsaid',
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;">
          <h2 style="color:#c84b2f;">Yeni Kullanıcı Kaydoldu</h2>
          <p><strong>Kullanıcı adı:</strong> ${username}</p>
          <p><strong>Email:</strong> ${email}</p>
          <p><strong>Tarih:</strong> ${new Date().toLocaleString('tr-TR')}</p>
          <hr>
          <a href="https://batuhanriza.com/admin.html" style="color:#c84b2f;">Admin Paneli →</a>
        </div>
      `,
    });
  } catch (e) {
    console.error('Mail gönderilemedi (yeni kullanıcı):', e.message);
  }
}

// ── Yeni yazı bildirimi ──────────────────────────────────
async function sendNewPostAlert({ title, excerpt, username, country, city }) {
  if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return;
  try {
    const location = [country, city].filter(Boolean).join(' · ') || 'Belirtilmemiş';
    await transporter.sendMail({
      from: `"Unsaid" <${process.env.MAIL_USER}>`,
      to: process.env.ADMIN_EMAIL,
      subject: '✍️ Yeni Yazı Onay Bekliyor — Unsaid',
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;">
          <h2 style="color:#c84b2f;">Yeni Yazı Onay Bekliyor</h2>
          <p><strong>Başlık:</strong> ${title}</p>
          <p><strong>Yazar:</strong> ${username}</p>
          <p><strong>Konum:</strong> ${location}</p>
          ${excerpt ? `<p><strong>Özet:</strong> ${excerpt}</p>` : ''}
          <p><strong>Tarih:</strong> ${new Date().toLocaleString('tr-TR')}</p>
          <hr>
          <a href="https://batuhanriza.com/admin.html" 
             style="background:#c84b2f;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;display:inline-block;margin-top:8px;">
            Admin Panelde İncele →
          </a>
        </div>
      `,
    });
  } catch (e) {
    console.error('Mail gönderilemedi (yeni yazı):', e.message);
  }
}


// ── Takip bildirimi (kullanıcıya) ───────────────────────
async function sendFollowAlert({ toEmail, toName, fromName }) {
  if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return;
  if (!toEmail) return;
  try {
    await transporter.sendMail({
      from: `"UnsaidAtlas" <${process.env.MAIL_USER}>`,
      to: toEmail,
      subject: '👤 Seni biri takip etmeye başladı — UnsaidAtlas',
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:32px;background:#faf8f4;">
          <h2 style="color:#c84b2f;margin-bottom:16px;">Yeni Takipçin Var!</h2>
          <p style="font-size:16px;color:#333;">Merhaba <strong>${toName}</strong>,</p>
          <p style="font-size:16px;color:#333;"><strong>${fromName}</strong> seni takip etmeye başladı.</p>
          <p style="font-size:14px;color:#888;margin-top:24px;">UnsaidAtlas topluluğuna katkıların takdir ediliyor. Yazmaya devam et!</p>
          <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
          <a href="https://batuhanriza.com" style="background:#c84b2f;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;display:inline-block;">
            Siteye Git →
          </a>
        </div>
      `,
    });
  } catch(e) {
    console.error('Mail gönderilemedi (takip):', e.message);
  }
}

module.exports = { sendNewUserAlert, sendNewPostAlert, sendFollowAlert };
