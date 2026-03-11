const nodemailer = require('nodemailer');

// ─── Hostinger SMTP ile mail gönder ─────────────
// Hostinger cPanel'den mail hesabı oluşturduktan sonra
// .env dosyasına bu bilgileri ekle
const transporter = nodemailer.createTransport({
  host:   process.env.MAIL_HOST || 'smtp.hostinger.com',
  port:   465,
  secure: true,
  auth: {
    user: process.env.MAIL_USER || 'admin@batuhanriza.com',
    pass: process.env.MAIL_PASS || 'mail_sifren'
  }
});

// ─── Yeni içerik onay isteği ─────────────────────
async function sendApprovalRequest({ type, title, author, content, city, category }) {
  const typeLabels = {
    post:   '✍️ Yeni Blog Yazısı',
    tip:    '💡 Yeni İpucu',
    secret: '🗺️ Yeni Yerli Sır'
  };

  const html = `
  <div style="font-family:'Helvetica Neue',Arial,sans-serif;max-width:560px;margin:0 auto;background:#f8f5f0;padding:32px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08)">

      <!-- Header -->
      <div style="background:#0f0e0d;padding:24px 28px;display:flex;align-items:center">
        <div style="font-size:1.3rem;font-weight:700;color:#fff;letter-spacing:-0.01em">
          Wander<span style="color:#d4622a;font-style:italic">log</span>
        </div>
      </div>

      <!-- Content -->
      <div style="padding:28px">
        <div style="display:inline-block;background:#fff3ed;color:#d4622a;font-size:0.72rem;
                    letter-spacing:0.1em;text-transform:uppercase;padding:5px 12px;
                    border-radius:100px;margin-bottom:16px">
          ${typeLabels[type] || '📬 Yeni İçerik'}
        </div>

        <h2 style="font-size:1.2rem;font-weight:700;color:#0f0e0d;margin:0 0 8px">
          Onay Bekleyen İçerik
        </h2>
        <p style="color:#666;font-size:0.85rem;margin:0 0 24px">
          Bir kullanıcı yeni içerik gönderdi. Admin panelinden onaylayabilirsin.
        </p>

        <!-- Detail Card -->
        <div style="background:#f8f5f0;border-radius:8px;padding:18px;margin-bottom:20px">
          <table style="width:100%;font-size:0.85rem;border-collapse:collapse">
            <tr><td style="padding:5px 0;color:#999;width:100px">Başlık</td>
                <td style="padding:5px 0;font-weight:600;color:#0f0e0d">${title}</td></tr>
            <tr><td style="padding:5px 0;color:#999">Kullanıcı</td>
                <td style="padding:5px 0;color:#0f0e0d">@${author}</td></tr>
            ${city ? `<tr><td style="padding:5px 0;color:#999">Şehir</td>
                <td style="padding:5px 0;color:#0f0e0d">${city}</td></tr>` : ''}
            ${category ? `<tr><td style="padding:5px 0;color:#999">Kategori</td>
                <td style="padding:5px 0;color:#0f0e0d">${category}</td></tr>` : ''}
          </table>
        </div>

        ${content ? `
        <div style="border-left:3px solid #d4622a;padding:12px 16px;background:#fff8f5;border-radius:0 8px 8px 0;margin-bottom:24px">
          <p style="font-size:0.85rem;color:#555;line-height:1.7;margin:0">
            ${content.substring(0,300)}${content.length > 300 ? '...' : ''}
          </p>
        </div>` : ''}

        <!-- CTA Button -->
        <a href="${process.env.SITE_URL}/admin.html"
           style="display:inline-block;background:#d4622a;color:#fff;
                  padding:13px 28px;border-radius:8px;text-decoration:none;
                  font-size:0.85rem;font-weight:600;letter-spacing:0.05em">
          Admin Paneline Git →
        </a>
      </div>

      <!-- Footer -->
      <div style="padding:16px 28px;border-top:1px solid #f0ebe4;background:#faf8f5">
        <p style="font-size:0.72rem;color:#aaa;margin:0">
          Bu mail batuhanriza.com tarafından otomatik gönderilmiştir.
          Giriş yapmak için <a href="${process.env.SITE_URL}/admin.html" style="color:#d4622a">admin panelini</a> ziyaret et.
        </p>
      </div>
    </div>
  </div>`;

  await transporter.sendMail({
    from:    `"Wanderlog" <${process.env.MAIL_USER}>`,
    to:      process.env.ADMIN_EMAIL,
    subject: `[Wanderlog] Onay Bekliyor: ${title}`,
    html
  });
}

// ─── Yeni kullanıcı kaydı bildirimi ─────────────
async function sendNewUserAlert({ username, email }) {
  const html = `
  <div style="font-family:'Helvetica Neue',Arial,sans-serif;max-width:560px;margin:0 auto;background:#f8f5f0;padding:32px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08)">
      <div style="background:#0f0e0d;padding:24px 28px">
        <div style="font-size:1.3rem;font-weight:700;color:#fff">
          Wander<span style="color:#d4622a;font-style:italic">log</span>
        </div>
      </div>
      <div style="padding:28px">
        <div style="font-size:2rem;margin-bottom:12px">👤</div>
        <h2 style="font-size:1.1rem;font-weight:700;color:#0f0e0d;margin:0 0 16px">
          Yeni Kullanıcı Kaydı
        </h2>
        <div style="background:#f8f5f0;border-radius:8px;padding:16px;font-size:0.85rem">
          <div style="margin-bottom:6px"><strong>Kullanıcı adı:</strong> @${username}</div>
          <div><strong>Email:</strong> ${email.replace(/(.{2}).*(@.*)/, '$1***$2')}</div>
        </div>
        <p style="font-size:0.78rem;color:#aaa;margin-top:20px">
          Kullanıcı bilgileri gizlenmiştir. Tam bilgi için admin panelini ziyaret edin.
        </p>
      </div>
    </div>
  </div>`;

  await transporter.sendMail({
    from:    `"Wanderlog" <${process.env.MAIL_USER}>`,
    to:      process.env.ADMIN_EMAIL,
    subject: `[Wanderlog] Yeni üye: @${username}`,
    html
  });
}

module.exports = { sendApprovalRequest, sendNewUserAlert };
