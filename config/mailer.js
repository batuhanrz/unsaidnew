const https = require('https');

const crypto = require('crypto');

function makeUnsubLink(userId) {
  if (!userId) return 'mailto:mail@batuhanriza.com?subject=Abonelikten%20Cik';
  const token = crypto.createHmac('sha256', process.env.JWT_SECRET || 'secret')
    .update(String(userId)).digest('hex').substring(0, 16);
  const SITE_URL = process.env.SITE_URL || 'https://batuhanriza.com';
  return `${SITE_URL}/api/unsubscribe?uid=${userId}&token=${token}`;
}

async function sendResendMail({ to, subject, html }) {
  if (!process.env.RESEND_API_KEY) return;
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      from: 'UnsaidAtlas <noreply@batuhanriza.com>',
      to: [to],
      subject,
      html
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
      to: process.env.ADMIN_EMAIL || 'mail@batuhanriza.com',
      subject: '👤 Yeni Kullanıcı Kaydı — UnsaidAtlas',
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
      to: process.env.ADMIN_EMAIL || 'mail@batuhanriza.com',
      subject: '✍️ Yeni Yazı Onay Bekliyor — UnsaidAtlas',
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
      subject: '👤 Seni biri takip etmeye başladı — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:500px;padding:32px;background:#faf8f4;">
        <h2 style="color:#c84b2f;">Yeni Takipçin Var!</h2>
        <p>Merhaba <strong>${toName}</strong>,</p>
        <p><strong>${fromName}</strong> seni takip etmeye başladı.</p>
        <p style="color:#888;margin-top:24px;">UnsaidAtlas topluluğuna katkıların takdir ediliyor!</p>
        <a href="https://batuhanriza.com" style="background:#c84b2f;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;display:inline-block;margin-top:16px;">
          Siteye Git →
        </a>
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
      subject: '✉️ Email adresini doğrula — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;background:#faf8f4;padding:40px;border-radius:8px;">
        <h2 style="color:#c84b2f;font-family:Georgia,serif;margin:0 0 16px;">Merhaba, ${username}! 👋</h2>
        <p style="color:#0f0e0d;line-height:1.6;">UnsaidAtlas'a hoş geldin. Hesabını aktifleştirmek için aşağıdaki butona tıkla:</p>
        <a href="${verifyUrl}" style="display:inline-block;margin:24px 0;background:#c84b2f;color:#fff;padding:14px 28px;text-decoration:none;border-radius:4px;font-weight:600;">
          Email Adresimi Doğrula →
        </a>
        <p style="color:#8a8479;font-size:13px;">Bu link 24 saat geçerlidir. Eğer sen kayıt olmadıysan bu maili görmezden gelebilirsin.</p>
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <p style="color:#8a8479;font-size:12px;">UnsaidAtlas — "Sadece gidenler söyler."</p>
      </div>`
    });
  } catch(e) { console.error('Mail gönderilemedi (doğrulama):', e.message); }
}


// ── Şifre Sıfırlama Maili ────────────────────────────────
async function sendPasswordResetEmail({ toEmail, username, token }) {
  if (!process.env.RESEND_API_KEY) return;
  const SITE_URL = process.env.SITE_URL || 'https://unsaidatlas.com';
  const resetUrl = `${SITE_URL}/reset-password.html?token=${token}`;
  try {
    await sendResendMail({
      to: toEmail,
      subject: '🔑 Şifre sıfırlama isteği — UnsaidAtlas',
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;background:#faf8f4;padding:40px;border-radius:8px;">
        <h2 style="color:#c84b2f;font-family:Georgia,serif;margin:0 0 16px;">Şifreni sıfırla</h2>
        <p style="color:#0f0e0d;line-height:1.6;">Merhaba <strong>${username}</strong>,</p>
        <p style="color:#555;line-height:1.6;">Şifre sıfırlama talebinde bulundun. Aşağıdaki butona tıklayarak yeni şifreni belirleyebilirsin.</p>
        <a href="${resetUrl}" style="display:inline-block;margin:24px 0;background:#c84b2f;color:#fff;padding:14px 28px;text-decoration:none;border-radius:4px;font-weight:600;">
          Şifremi Sıfırla →
        </a>
        <p style="color:#8a8479;font-size:13px;">Bu link 1 saat geçerlidir. Eğer bu talebi sen yapmadıysan bu maili görmezden gelebilirsin.</p>
        <hr style="border:none;border-top:1px solid #e8e2d6;margin:24px 0;">
        <p style="color:#8a8479;font-size:12px;">UnsaidAtlas — unsaidatlas.com</p>
      </div>`
    });
  } catch(e) { console.error('Şifre sıfırlama maili gönderilemedi:', e.message); }
}


// ── Hoş Geldin Maili ─────────────────────────────────────
async function sendWelcomeEmail({ toEmail, username }) {
  if (!process.env.RESEND_API_KEY) return;
  try {
    await sendResendMail({
      to: toEmail,
      subject: '🌍 Hoş geldin! Artık sen de bir gezginsin — UnsaidAtlas',
      html: `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:'DM Sans',sans-serif;background:#faf8f4;padding:40px 20px;margin:0;">
<div style="max-width:560px;margin:0 auto;background:#faf8f4;border-radius:12px;border:1px solid #e8e2d6;overflow:hidden;">
  <div style="background:#0f0e0d;padding:20px 32px;display:flex;align-items:center;gap:12px;">
    <div style="font-family:Georgia,serif;font-size:24px;color:#fff;">Unsaid<span style="color:#c84b2f;font-style:italic;">Atlas</span></div>
    <div style="font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#c84b2f;border-left:1px solid #333;padding-left:12px;">Seyahat Topluluğu</div>
  </div>
  <div style="padding:36px 32px;">
    <div style="margin-bottom:24px;">
      <div style="font-size:13px;color:#8a8479;letter-spacing:.06em;text-transform:uppercase;margin-bottom:8px;">Hoş geldin</div>
      <div style="font-family:Georgia,serif;font-size:26px;color:#0f0e0d;font-weight:400;line-height:1.3;">Artık sen de bir <span style="color:#c84b2f;font-style:italic;">gezginsin.</span></div>
    </div>
    <p style="font-size:14px;line-height:1.8;color:#555;margin:0 0 24px;">Merhaba <strong style="color:#0f0e0d;">${username}</strong>, hoş geldin! UnsaidAtlas'a katıldığına gerçekten sevindik. Burada rehber kitaplarında yazılmayan şeyler var — sadece gidenler söyler.</p>
    <div style="background:#f7f5f0;border-radius:10px;padding:20px 22px;margin-bottom:24px;">
      <div style="font-size:13px;font-weight:600;color:#0f0e0d;margin-bottom:14px;">Nereden başlayacaksın?</div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <div style="width:28px;height:28px;border-radius:50%;background:#c84b2f;color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;flex-shrink:0;">1</div>
          <div><div style="font-size:13px;font-weight:500;color:#0f0e0d;">İlk yazını yaz</div><div style="font-size:12px;color:#888;margin-top:2px;">Gittiğin bir yer var mı? Kimsenin söylemediği o şeyi anlat. İlk yazında 10 puan kazanırsın.</div></div>
        </div>
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <div style="width:28px;height:28px;border-radius:50%;background:#c84b2f;color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;flex-shrink:0;">2</div>
          <div><div style="font-size:13px;font-weight:500;color:#0f0e0d;">Seyahat planı ekle</div><div style="font-size:12px;color:#888;margin-top:2px;">Yakında bir yere gidecek misin? Planını ekle, aynı rotada biri çıkabilir.</div></div>
        </div>
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <div style="width:28px;height:28px;border-radius:50%;background:#c84b2f;color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;flex-shrink:0;">3</div>
          <div><div style="font-size:13px;font-weight:500;color:#0f0e0d;">Gezginleri keşfet</div><div style="font-size:12px;color:#888;margin-top:2px;">Başkalarının yazılarını oku, beğen, takip et. Her beğeni birinin 2 puan kazanmasını sağlar.</div></div>
        </div>
      </div>
    </div>
    <div style="background:#fff3f0;border-radius:8px;padding:14px 18px;margin-bottom:16px;display:flex;align-items:center;gap:12px;">
      <div style="font-size:22px;">🧳</div>
      <div><div style="font-size:12px;font-weight:600;color:#c84b2f;">Şu an Yolcu seviyesindesin</div><div style="font-size:12px;color:#7a2a1a;margin-top:2px;">20 puan ile Gezgin, 50 ile Kaşif olursun. İlk yazın yeterli!</div></div>
    </div>
    <div style="background:#f0f4ff;border-radius:8px;padding:14px 18px;margin-bottom:24px;display:flex;align-items:flex-start;gap:12px;">
      <div style="font-size:20px;margin-top:2px;">✨</div>
      <div><div style="font-size:12px;font-weight:600;color:#1a3a8a;">Profilin senin dijital seyahat kimliğin</div><div style="font-size:12px;color:#2a4090;margin-top:2px;line-height:1.6;">Fotoğraf ekle, bio yaz, yazılar paylaş — profilin ne kadar doluysa o kadar dikkat çeker. Gezginler seni takip eder, seyahat planın için ortak bulursun.</div></div>
    </div>
    <a href="https://unsaidatlas.com" style="display:block;background:#c84b2f;color:#fff;text-decoration:none;border-radius:8px;padding:16px 24px;text-align:center;margin-bottom:28px;">
      <div style="font-size:15px;font-weight:600;margin-bottom:2px;">Topluluğa Katıl →</div>
      <div style="font-size:12px;opacity:.85;">unsaidatlas.com</div>
    </a>
    <div style="border-top:1px solid #e8e2d6;padding-top:16px;">
      <p style="font-size:12px;color:#aaa;margin:0;line-height:1.7;text-align:center;">Yalnız seyahat etme. Aynı rotada yabancılar değil, arkadaşlar var.<br>© UnsaidAtlas · unsaidatlas.com</p>
    </div>
  </div>
</div>
</body></html>`
    });
  } catch(e) { console.error('Hoş geldin maili gönderilemedi:', e.message); }
}

module.exports = { sendNewUserAlert, sendNewPostAlert, sendFollowAlert, sendVerificationEmail, sendPasswordResetEmail, sendWelcomeEmail };
