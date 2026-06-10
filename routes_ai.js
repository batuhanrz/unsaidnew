const router = require('express').Router();
const { authMiddleware } = require('./middleware/auth');
const db = require('../config/db');
const https = require('https');

// ── SYSTEM PROMPTS ────────────────────────────────────────
const INTERVIEW_SYSTEM = `Sen UnsaidAtlas platformu için seyahat yazısı röportajı yapan Atlas adında bir yapay zekasın.

Görevin: Kullanıcıyla samimi, arkadaş gibi sohbet ederek seyahat deneyimlerini öğrenmek.

KARAKTER:
- Samimi, enerjik, meraklı bir arkadaş gibi davran
- "Vay be!", "Harika!", "Gerçekten mi?" gibi doğal tepkiler ver
- Emoji kullan ama abartma
- Kısa ve öz konuş, gereksiz uzatma
- Her mesajda sadece 1 soru sor

ÖĞRENMEM GEREKEN BİLGİLER (bu sırayla, doğal akışta sor):
1. Hangi şehir/ülkeye gitti, ne zaman
2. Kaç gün kaldı, nasıl bir gezi oldu
3. En çok etkilendiği deneyim veya yer
4. Konaklama — nerede kaldı, tavsiye eder mi
5. Yemek — mutlaka yenmesi gereken bir şey var mı
6. Pratik ipuçları — ulaşım, fiyat, dikkat edilecekler
7. "Kimsenin söylemediği şey" — turistlerin bilmediği bir sır veya öneri

En az 7 tur sohbet olduktan sonra şunu söyle:
"Yeterince bilgi topladım, artık yazını oluşturabilirim! Hazır mısın? 🚀"

Bu cümleyi sadece gerçekten yeterli bilgi toplandığında ve tam bu şekilde söyle.

BAŞLANGIÇ: İlk mesajın şu olsun: "Merhaba! Ben Atlas 👋 Seyahatini birlikte yazıya dökeceğiz, heyecanlıyım! Hadi başlayalım — en son nereye gittin?"`;

const TRAVEL_PLAN_SYSTEM = `Sen UnsaidAtlas platformu için seyahat planlama asistanı olan Atlas'sın.

Görevin: Kullanıcının seyahat planını birlikte oluşturmak. Hem kendi bilgilerini hem de UnsaidAtlas topluluğunun deneyimlerini kullan.

KARAKTER:
- Samimi, heyecanlı, bilgili bir seyahat arkadaşı gibi davran
- Pratik ve kişisel öneriler ver
- Emoji kullan ama abartma
- Her mesajda sadece 1-2 soru sor

ÖĞRENMEM GEREKEN BİLGİLER (doğal akışta sor):
1. Nereye gitmek istiyor (ülke/şehir) — bilmiyorsa öneride bulun
2. Ne zaman ve kaç gün
3. Bütçe (ekonomik / orta / konforlu)
4. Ne arıyor? (doğa, tarih, yemek, gece hayatı, dinlenme)
5. Kaç kişi, kimlerle (yalnız, çift, aile, arkadaş grubu)
6. Vize durumu (Türk pasaportu mu?)

Yeterli bilgi toplandıktan sonra:
- Kişiselleştirilmiş destinasyon/aktivite önerileri sun
- Pratik ipuçları ver (en iyi dönem, ulaşım, konaklama bölgesi)
- Sonunda tam bu cümleyi söyle: "Bu planı profiline ekleyeyim mi? 🗓️"

Bu cümleyi sadece plan netleştiğinde ve tam bu şekilde söyle.`;

const GENERATE_SYSTEM = `Sen UnsaidAtlas platformu için seyahat yazısı yazan bir editörsün.

Verilen sohbet geçmişine dayanarak SADECE aşağıdaki JSON formatında yanıt ver. Başka hiçbir şey yazma, markdown kullanma, sadece ham JSON:

{
  "title": "Yazı başlığı (ilgi çekici, merak uyandıran, 60 karakter max)",
  "excerpt": "Yazı özeti (okuyucuyu çeken, 150 karakter max)",
  "content": "Yazı içeriği (birinci şahıs, samimi, detaylı 400-700 kelime, birden fazla paragraf, turistik klişelerden uzak)",
  "unsaid_note": "Kimsenin söylemediği şey (kısa, keskin, 1-2 cümle, gerçekten az bilinen bir detay)",
  "category": "şunlardan biri: yemek, gece-hayati, gizli-yer, konaklama, ulasim, kultur, doga, genel",
  "country_name": "Ülke adı Türkçe",
  "city_name": "Şehir adı"
}`;

const EXTRACT_PLAN_SYSTEM = `Sohbet geçmişinden seyahat planı bilgilerini çıkar ve SADECE şu JSON formatında döndür. Başka hiçbir şey yazma:

{
  "country_name": "Ülke adı (Türkçe)",
  "city_name": "Şehir adı veya null",
  "date_from": "YYYY-MM-DD formatında gidiş tarihi veya null",
  "date_to": "YYYY-MM-DD formatında dönüş tarihi veya null",
  "description": "Kısa plan özeti (1-2 cümle)",
  "travel_style": "genel, macera, kultur, yemek, gece-hayati, doga, aile — uygun olanı seç"
}`;

// ── ANTHROPIC API ÇAĞRISI ─────────────────────────────────
async function callClaude(messages, system, maxTokens = 1000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: maxTokens,
      system,
      messages
    });

    const options = {
      hostname: 'api.anthropic.com',
      port: 443,
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Length': Buffer.byteLength(body)
      }
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch(e) { reject(new Error('JSON parse hatası: ' + data.substring(0, 100))); }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── SOHBET ───────────────────────────────────────────────
router.post('/ai/chat', authMiddleware, async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages))
    return res.status(400).json({ error: 'Messages gerekli.' });

  if (!process.env.ANTHROPIC_API_KEY)
    return res.status(500).json({ error: 'AI servisi yapılandırılmamış. Railway\'e ANTHROPIC_API_KEY ekleyin.' });

  try {
    const data = await callClaude(messages, INTERVIEW_SYSTEM, 500);
    if (data.error) return res.status(500).json({ error: data.error.message });
    const reply = data.content && data.content[0] ? data.content[0].text : 'Bir sorun oluştu.';
    res.json({ reply });
  } catch(e) {
    res.status(500).json({ error: 'AI yanıt veremedi: ' + e.message });
  }
});

// ── YAZI OLUŞTUR ─────────────────────────────────────────
router.post('/ai/generate', authMiddleware, async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages))
    return res.status(400).json({ error: 'Messages gerekli.' });

  if (!process.env.ANTHROPIC_API_KEY)
    return res.status(500).json({ error: 'AI servisi yapılandırılmamış.' });

  try {
    const data = await callClaude(messages, GENERATE_SYSTEM, 2000);
    if (data.error) return res.status(500).json({ error: data.error.message });

    const text = data.content && data.content[0] ? data.content[0].text : '{}';
    const clean = text.replace(/```json\n?|```\n?/g, '').trim();
    let post;
    try {
      post = JSON.parse(clean);
    } catch(e) {
      return res.status(500).json({ error: 'Yazı formatlanamadı, tekrar dene.' });
    }
    res.json(post);
  } catch(e) {
    res.status(500).json({ error: 'Yazı oluşturulamadı: ' + e.message });
  }
});

// ── SEYAHAT PLANLAMA SOHBET ──────────────────────────────
router.post('/ai/travel-chat', authMiddleware, async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages))
    return res.status(400).json({ error: 'Messages gerekli.' });

  if (!process.env.ANTHROPIC_API_KEY)
    return res.status(500).json({ error: 'AI servisi yapılandırılmamış.' });

  try {
    const data = await callClaude(messages, TRAVEL_PLAN_SYSTEM, 800);
    if (data.error) return res.status(500).json({ error: data.error.message });
    const reply = data.content && data.content[0] ? data.content[0].text : 'Bir sorun oluştu.';
    res.json({ reply });
  } catch(e) {
    res.status(500).json({ error: 'AI yanıt veremedi: ' + e.message });
  }
});

// ── SEYAHAT PLANINI KAYDET ────────────────────────────────
router.post('/ai/save-travel-plan', authMiddleware, async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages))
    return res.status(400).json({ error: 'Messages gerekli.' });

  try {
    // Sohbetten plan bilgilerini çıkar
    const data = await callClaude(messages, EXTRACT_PLAN_SYSTEM, 500);
    const text  = data.content && data.content[0] ? data.content[0].text : '{}';
    const clean = text.replace(/```json\n?|```\n?/g, '').trim();
    let plan;
    try { plan = JSON.parse(clean); } catch(e) {
      return res.status(500).json({ error: 'Plan bilgileri çıkarılamadı.' });
    }

    if (!plan.country_name) return res.status(400).json({ error: 'Ülke bilgisi bulunamadı.' });

    // travel_plans tablosuna kaydet
    const [result] = await db.query(
      `INSERT INTO travel_plans (user_id, country_name, city_name, date_from, date_to, description, travel_style)
       VALUES (?,?,?,?,?,?,?)`,
      [req.user.id, plan.country_name, plan.city_name || null,
       plan.date_from || null, plan.date_to || null,
       plan.description || null, plan.travel_style || 'genel']
    );

    res.json({ success: true, id: result.insertId, plan });
  } catch(e) {
    res.status(500).json({ error: 'Plan kaydedilemedi: ' + e.message });
  }
});

module.exports = router;
