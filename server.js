const express = require('express'), fs = require('fs'), crypto = require('crypto');
const pino = require('pino');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = require('@whiskeysockets/baileys');

const PASSWORD = 'STONE FOREST';
const SAPAAN = "🌳 *WELCOME TO STONE_FOREST COMMUNITY!*\n@{nama}\n\nSelamat datang di keluarga baru, Forest!\nMulai hari ini, kamu menjadi bagian dari ruang untuk belajar, berkarya, berbagi, dan bertumbuh bersama.\nDi sini, tidak harus menjadi yang paling hebat untuk bisa bergabung. Cukup punya kemauan untuk belajar dan keberanian untuk memulai.\n\nIngat satu hal:\n\n*WE GROW TOGETHER, WE GO BEYOND.*\nMari tumbuh bersama dan ciptakan sesuatu yang berarti!\n\n— SFC Team";
let cfg = { aktif: true, daftar: [], pesan: SAPAAN };
try { Object.assign(cfg, JSON.parse(fs.readFileSync('config.json'))); } catch {}
delete cfg.grup;
if (cfg.pesan === 'Halo @{nama}, selamat datang di *{grup}*! 👋\nPerkenalkan diri ya:\nNama:\nUmur:\nAsal:') cfg.pesan = SAPAAN;
const simpanCfg = () => fs.writeFileSync('config.json', JSON.stringify(cfg));
const tokens = new Set();
let sock, status = 'terputus', sejak = null, foto = null;
const ambilFoto = (s, jid) => s.profilePictureUrl(jid, 'preview').catch(() => null);
const nomorDari = jid => String(jid || '').split(/[:@]/)[0];

async function mulai() {
  const { state, saveCreds } = await useMultiFileAuthState('sesi');
  const { version } = await fetchLatestBaileysVersion();
  const s = sock = makeWASocket({ auth: state, version, logger: pino({ level: 'silent' }), browser: Browsers.ubuntu('Chrome') });
  status = 'menghubungkan';
  s.ev.on('creds.update', saveCreds);
  s.ev.on('connection.update', async u => {
    if (u.qr) { status = 'menunggu tautan'; }
    if (u.connection === 'open') { status = 'terhubung'; sejak = Date.now(); foto = await ambilFoto(s, nomorDari(s.user.id) + '@s.whatsapp.net'); }
    if (u.connection === 'close') {
      status = 'terputus'; sejak = null; foto = null;
      if (u.lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut)
        fs.rmSync('sesi', { recursive: true, force: true });
      setTimeout(() => mulai().catch(console.error), 3000);
    }
  });
  s.ev.on('group-participants.update', async ({ id, participants, action }) => {
    if (action !== 'add' || !cfg.aktif || !cfg.daftar.some(g => g.id === id)) return;
    try {
      const meta = await s.groupMetadata(id);
      for (const p of participants) {
        const jid = typeof p === 'string' ? p : p.id;
        const text = cfg.pesan.replaceAll('{nama}', jid.split('@')[0]).replaceAll('{grup}', meta.subject);
        await s.sendMessage(id, { text, mentions: [jid] });
        await new Promise(r => setTimeout(r, 2000));
      }
    } catch (e) { console.error('Gagal menyapa:', e.message); }
  });
}

const app = express();
app.use(express.json(), express.static('public'));
let gagal = 0;
app.post('/api/login', (req, res) => {
  if (gagal >= 5) return res.status(429).json({ error: 'Terlalu banyak percobaan. Tunggu 1 menit.' });
  if (req.body.password !== PASSWORD) {
    if (++gagal === 5) setTimeout(() => gagal = 0, 60000);
    return res.status(401).json({ error: 'Password salah' });
  }
  gagal = 0;
  const t = crypto.randomBytes(24).toString('hex'); tokens.add(t); res.json({ token: t });
});
app.use('/api', (req, res, next) => tokens.has(req.headers['x-token']) ? next() : res.status(401).json({ error: 'Masuk dulu' }));
app.get('/api/status', (req, res) => res.json({ status, cfg, sejak,
  profil: status === 'terhubung' ? { nama: sock.user.name || 'Bot WhatsApp', nomor: nomorDari(sock.user.id), foto } : null }));
app.get('/api/grup/info', async (req, res) => {
  if (status !== 'terhubung') return res.json([]);
  const saya = [sock.user.id, sock.user.lid].filter(Boolean).map(nomorDari);
  try {
    const semua = await sock.groupFetchAllParticipating();
    res.json(await Promise.all(cfg.daftar.map(async ({ id, nama }) => {
      const g = semua[id];
      if (!g) return { id, nama, keluar: true };
      const admin = g.participants.filter(p => p.admin);
      return { id, nama: g.subject, anggota: g.participants.length, admin: admin.length,
        botAdmin: admin.some(p => saya.includes(nomorDari(p.id))), deskripsi: g.desc || '', foto: await ambilFoto(sock, id) };
    })));
  } catch { res.status(500).json({ error: 'Gagal mengambil info grup.' }); }
});
app.post('/api/sambung', (req, res) => { sock?.end(new Error('sambung ulang')); res.json({ ok: true }); });
app.post('/api/keluar', (req, res) => { tokens.delete(req.headers['x-token']); res.json({ ok: true }); });
app.post('/api/grup', async (req, res) => {
  if (status !== 'terhubung') return res.status(400).json({ error: 'Tautkan perangkat dulu.' });
  const isian = String(req.body.link || '').trim();
  const kode = isian.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]+)/)?.[1];
  if (!kode && !/^[\d-]+@g\.us$/.test(isian)) return res.status(400).json({ error: 'Isi link undangan grup atau ID grup.' });
  try {
    const id = kode ? (await sock.groupGetInviteInfo(kode)).id : isian;
    const semua = await sock.groupFetchAllParticipating();
    if (!semua[id]) return res.status(400).json({ error: 'Nomor bot belum bergabung di grup itu.' });
    if (!cfg.daftar.some(g => g.id === id)) cfg.daftar.push({ id, nama: semua[id].subject });
    simpanCfg(); res.json(cfg.daftar);
  } catch { res.status(400).json({ error: 'Grup tidak ditemukan. Cek link-nya.' }); }
});
app.post('/api/grup/hapus', (req, res) => {
  cfg.daftar = cfg.daftar.filter(g => g.id !== req.body.id); simpanCfg(); res.json(cfg.daftar);
});
app.post('/api/config', (req, res) => {
  cfg.aktif = !!req.body.aktif; cfg.pesan = String(req.body.pesan || '').slice(0, 2000);
  simpanCfg(); res.json({ ok: true });
});
app.post('/api/pairing', async (req, res) => {
  const nomor = String(req.body.nomor || '').replace(/\D/g, '').replace(/^0/, '62');
  if (status !== 'menunggu tautan' || nomor.length < 10) return res.status(400).json({ error: 'Cek nomor, lalu tunggu status "menunggu tautan".' });
  try { res.json({ kode: await sock.requestPairingCode(nomor) }); }
  catch { res.status(500).json({ error: 'Gagal membuat kode, coba lagi.' }); }
});
app.post('/api/putus', async (req, res) => { try { await sock.logout(); } catch {} res.json({ ok: true }); });

app.listen(3000, process.env.HOST || '127.0.0.1', () => console.log('Dashboard: http://localhost:3000'));
mulai().catch(console.error);
