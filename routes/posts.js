const router = require('express').Router();
const db     = require('../config/db');
const { authMiddleware, adminOnly, optionalAuth } = require('../middleware/auth');
const { sendApprovalRequest } = require('../config/mailer');

function sanitize(str) {
  if (!str) return '';
  return String(str).trim().replace(/<script[^>]*>.*?<\/script>/gi, '').substring(0, 50000);
}

router.get('/', async (req, res) => {
  const { country, city, page=1, limit=10 } = req.query;
  const offset = (page-1)*limit;
  let where = "p.status='published'"; const params=[];
  if(country){where+=' AND co.slug=?';params.push(country);}
  if(city){where+=' AND ci.slug=?';params.push(city);}
  const [posts] = await db.query(`
    SELECT p.id,p.title,p.slug,p.excerpt,p.cover_image,p.reading_time,p.view_count,p.like_count,p.published_at,
           u.username,u.full_name,u.avatar_url,
           co.name AS country_name,co.flag_emoji,co.slug AS country_slug,
           ci.name AS city_name,ci.slug AS city_slug
    FROM posts p JOIN users u ON u.id=p.author_id
    LEFT JOIN countries co ON co.id=p.country_id
    LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE ${where} ORDER BY p.published_at DESC LIMIT ? OFFSET ?
  `,[...params,parseInt(limit),offset]);
  res.json(posts);
});

router.get('/pending', authMiddleware, adminOnly, async(req,res)=>{
  const[posts]=await db.query(`
    SELECT p.*,u.username,u.full_name,co.name AS country_name,co.flag_emoji
    FROM posts p JOIN users u ON u.id=p.author_id
    LEFT JOIN countries co ON co.id=p.country_id
    WHERE p.status='pending' ORDER BY p.created_at DESC`);
  res.json(posts);
});

router.get('/:slug', optionalAuth, async(req,res)=>{
  const[posts]=await db.query(`
    SELECT p.*,u.username,u.full_name,u.avatar_url,co.name AS country_name,co.flag_emoji,ci.name AS city_name
    FROM posts p JOIN users u ON u.id=p.author_id
    LEFT JOIN countries co ON co.id=p.country_id LEFT JOIN cities ci ON ci.id=p.city_id
    WHERE p.slug=? AND p.status='published'`,[req.params.slug]);
  if(!posts.length) return res.status(404).json({error:'Yazı bulunamadı.'});
  await db.query('UPDATE posts SET view_count=view_count+1 WHERE id=?',[posts[0].id]);
  res.json(posts[0]);
});

router.post('/', authMiddleware, async(req,res)=>{
  const title=sanitize(req.body.title);
  const content=sanitize(req.body.content);
  const excerpt=sanitize(req.body.excerpt);
  const cover_image=sanitize(req.body.cover_image);
  const country_id=req.body.country_id||null;
  const city_id=req.body.city_id||null;

  if(!title||!content) return res.status(400).json({error:'Başlık ve içerik zorunlu.'});
  if(title.length<10) return res.status(400).json({error:'Başlık en az 10 karakter olmalı.'});
  if(content.length<100) return res.status(400).json({error:'İçerik en az 100 karakter olmalı.'});

  const baseSlug=title.toLowerCase()
    .replace(/ğ/g,'g').replace(/ü/g,'u').replace(/ş/g,'s')
    .replace(/ı/g,'i').replace(/ö/g,'o').replace(/ç/g,'c')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const slug=`${baseSlug}-${Date.now()}`;
  const isAdmin=req.user.role==='admin';
  const status=isAdmin?'published':'pending';
  const readTime=Math.max(1,Math.ceil(content.split(' ').length/200));

  try{
    const[result]=await db.query(
      `INSERT INTO posts(author_id,title,slug,excerpt,content,cover_image,country_id,city_id,reading_time,status,published_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,IF(?='published',NOW(),NULL))`,
      [req.user.id,title,slug,excerpt,content,cover_image,country_id,city_id,readTime,status,status]
    );
    if(!isAdmin){
      let countryName='';
      if(country_id){const[c]=await db.query('SELECT name FROM countries WHERE id=?',[country_id]);if(c.length)countryName=c[0].name;}
      sendApprovalRequest({type:'post',title,author:req.user.username,content:excerpt||content.substring(0,300),city:countryName}).catch(()=>{});
    }
    res.status(201).json({id:result.insertId,slug,status,
      message:isAdmin?'Yazı yayınlandı! ✅':'Yazın alındı! İncelendikten sonra yayınlanacak. 📬'});
  }catch(err){
    if(err.code==='ER_DUP_ENTRY') return res.status(409).json({error:'Bu başlıkta yazı zaten var.'});
    res.status(500).json({error:'Sunucu hatası.'});
  }
});

router.put('/:id/approve', authMiddleware, adminOnly, async(req,res)=>{
  await db.query("UPDATE posts SET status='published',published_at=NOW() WHERE id=?",[req.params.id]);
  res.json({message:'Yazı onaylandı ve yayınlandı! ✅'});
});

router.put('/:id/reject', authMiddleware, adminOnly, async(req,res)=>{
  await db.query("UPDATE posts SET status='rejected' WHERE id=?",[req.params.id]);
  res.json({message:'Yazı reddedildi.'});
});

router.delete('/:id', authMiddleware, async(req,res)=>{
  const where=req.user.role==='admin'?'id=?':'id=? AND author_id=?';
  const params=req.user.role==='admin'?[req.params.id]:[req.params.id,req.user.id];
  await db.query(`DELETE FROM posts WHERE ${where}`,params);
  res.json({message:'Yazı silindi.'});
});

router.post('/:id/like', authMiddleware, async(req,res)=>{
  try{
    await db.query("INSERT INTO likes(user_id,target_type,target_id) VALUES(?,'post',?)",[req.user.id,req.params.id]);
    await db.query('UPDATE posts SET like_count=like_count+1 WHERE id=?',[req.params.id]);
    res.json({message:'Beğenildi! ❤️'});
  }catch{res.status(409).json({error:'Zaten beğenmişsin.'});}
});

module.exports=router;
