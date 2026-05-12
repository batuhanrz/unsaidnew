const https = require('https');

async function sendResendMail({ to, subject, html, text }) {
  if (!process.env.RESEND_API_KEY) return;
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      from: 'UnsaidAtlas <noreply@batuhanriza.com>',
      to: [to],
      subject,
      html,
      text: text || html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    });
    const options = {
      hostname: 'api.resend.com',
      port: 443,
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── Yeni kullanıcı kaydı bildirimi ──────────────────────
async function sendNewUserAlert({ username, email }) {
  if (!process.env.RESEND_API_KEY) return;
  try {
    await sendResendMail({
      to: process.env.ADMIN_EMAIL || 'batuhan@batuhanriza.com',
      subject: 'Yeni Kullanıcı Kaydı — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:500px;">
        <h2 style="color:#c84b2f;">Yeni Kullanıcı Kaydoldu</h2>
        <p><strong>Kullanıcı adı:</strong> ${username}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Tarih:</strong> ${new Date().toLocaleString('tr-TR')}</p>
        <a href="https://batuhanriza.com/admin.html" style="color:#c84b2f;">Admin Paneli →</a>
      </div>`
    });
  } catch(e) { console.error('Mail gönderilemedi (yeni kullanıcı):', e.message); }
}

// ── Yeni yazı bildirimi ──────────────────────────────────
async function sendNewPostAlert({ title, excerpt, username, country, city }) {
  if (!process.env.RESEND_API_KEY) return;
  try {
    const location = [country, city].filter(Boolean).join(' · ') || 'Belirtilmemiş';
    await sendResendMail({
      to: process.env.ADMIN_EMAIL || 'batuhan@batuhanriza.com',
      subject: 'Yeni Yazi Onay Bekliyor — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:500px;">
        <h2 style="color:#c84b2f;">Yeni Yazı Onay Bekliyor</h2>
        <p><strong>Başlık:</strong> ${title}</p>
        <p><strong>Yazar:</strong> ${username}</p>
        <p><strong>Konum:</strong> ${location}</p>
        ${excerpt ? `<p><strong>Özet:</strong> ${excerpt}</p>` : ''}
        <a href="https://batuhanriza.com/admin.html" style="background:#c84b2f;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;display:inline-block;margin-top:8px;">
          Admin Panelde İncele →
        </a>
      </div>`
    });
  } catch(e) { console.error('Mail gönderilemedi (yeni yazı):', e.message); }
}

// ── Takip bildirimi (kullanıcıya) ───────────────────────
async function sendFollowAlert({ toEmail, toName, fromName }) {
  if (!process.env.RESEND_API_KEY) return;
  if (!toEmail) return;
  try {
    await sendResendMail({
      to: toEmail,
      subject: 'Seni biri takip etmeye başladı — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:500px;padding:32px;background:#faf8f4;">
        <h2 style="color:#c84b2f;">Yeni Takipçin Var!</h2>
        <p>Merhaba <strong>${toName}</strong>,</p>
        <p><strong>${fromName}</strong> seni takip etmeye başladı.</p>
        <p style="color:#888;margin-top:24px;">UnsaidAtlas topluluğuna katkıların takdir ediliyor!</p>
        <a href="https://batuhanriza.com" style="background:#c84b2f;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;display:inline-block;margin-top:16px;">Siteye Git →</a>
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <p style="color:#8a8479;font-size:11px;text-align:center;">
          UnsaidAtlas — Bu mail otomatik olarak gönderilmiştir.<br>
          <a href="https://batuhanriza.com" style="color:#8a8479;">batuhanriza.com</a>
          &nbsp;·&nbsp;
          <a href="mailto:batuhan@batuhanriza.com?subject=Abonelikten%20Cik" style="color:#8a8479;font-size:10px;">Bu tür bildirimleri almak istemiyorum</a>
        </p>
      </div>`
    });
  } catch(e) { console.error('Mail gönderilemedi (takip):', e.message); }
}

// ── Email doğrulama maili ────────────────────────────────
async function sendVerificationEmail({ toEmail, username, token }) {
  if (!process.env.RESEND_API_KEY) return;
  const SITE_URL = process.env.SITE_URL || 'https://batuhanriza.com';
  const verifyUrl = `${SITE_URL}/verify.html?token=${token}`;
  try {
    await sendResendMail({
      to: toEmail,
      subject: 'Email adresini doğrula — UnsaidAtlas',
      text: `Merhaba ${username}! UnsaidAtlas'a hoş geldin. Hesabını aktifleştirmek için şu linke tıkla: ${verifyUrl} — Bu link 24 saat geçerlidir.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;background:#faf8f4;padding:40px;border-radius:8px;">
        <h2 style="color:#c84b2f;font-family:Georgia,serif;margin:0 0 16px;">Merhaba, ${username}! 👋</h2>
        <p style="color:#0f0e0d;line-height:1.6;">UnsaidAtlas'a hoş geldin. Hesabını aktifleştirmek için aşağıdaki butona tıkla:</p>
        <a href="${verifyUrl}" style="display:inline-block;margin:24px 0;background:#c84b2f;color:#fff;padding:14px 28px;text-decoration:none;border-radius:4px;font-weight:600;">
          Email Adresimi Doğrula →
        </a>
        <p style="color:#8a8479;font-size:13px;">Bu link 24 saat geçerlidir. Eğer sen kayıt olmadıysan bu maili görmezden gelebilirsin.</p>
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <p style="color:#8a8479;font-size:11px;text-align:center;">
          UnsaidAtlas — Bu mail otomatik olarak gönderilmiştir.<br>
          <a href="https://batuhanriza.com" style="color:#8a8479;">batuhanriza.com</a>
          &nbsp;·&nbsp;
          <a href="mailto:batuhan@batuhanriza.com?subject=Abonelikten%20Cik" style="color:#8a8479;font-size:10px;">Bu tür bildirimleri almak istemiyorum</a>
        </p>
      </div>`
    });
  } catch(e) { console.error('Mail gönderilemedi (doğrulama):', e.message); }
}


async function sendPasswordResetEmail({ toEmail, username, token }) {
  if (!process.env.RESEND_API_KEY) return;
  const SITE_URL = process.env.SITE_URL || 'https://batuhanriza.com';
  const resetUrl = `${SITE_URL}/reset-password.html?token=${token}`;
  try {
    await sendResendMail({
      to: toEmail,
      subject: 'Şifre Sıfırlama — UnsaidAtlas',
      text: `Merhaba ${username}, şifre sıfırlama talebinde bulundun. Şu linke tıkla: ${resetUrl} — Bu link 1 saat geçerlidir. Eğer talepte bulunmadıysan bu maili görmezden gelebilirsin.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;background:#faf8f4;padding:40px;">
        <h2 style="color:#c84b2f;font-family:Georgia,serif;">Şifre Sıfırlama</h2>
        <p style="color:#0f0e0d;line-height:1.6;">Merhaba <strong>${username}</strong>, şifre sıfırlama talebinde bulundun.</p>
        <a href="${resetUrl}" style="display:inline-block;margin:24px 0;background:#c84b2f;color:#fff;padding:14px 28px;text-decoration:none;font-weight:600;">Sifremi Sifirla</a>
        <p style="color:#8a8479;font-size:13px;">Bu link 1 saat geçerlidir. Eğer talepte bulunmadıysan bu maili görmezden gelebilirsin.</p>
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <p style="color:#8a8479;font-size:11px;text-align:center;">
          UnsaidAtlas — Bu mail otomatik olarak gönderilmiştir.<br>
          <a href="https://batuhanriza.com" style="color:#8a8479;">batuhanriza.com</a>
          &nbsp;·&nbsp;
          <a href="mailto:batuhan@batuhanriza.com?subject=Abonelikten%20Cik" style="color:#8a8479;font-size:10px;">Bu tür bildirimleri almak istemiyorum</a>
        </p>
      </div>`
    });
  } catch(e) { console.error('Mail gonderilemedi (sifre sifirlama):', e.message); }
}

module.exports = { sendNewUserAlert, sendNewPostAlert, sendFollowAlert, sendVerificationEmail, sendPasswordResetEmail };
