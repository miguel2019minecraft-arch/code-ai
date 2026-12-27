const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const { Pool } = require('pg');
require('dotenv').config();

const PORT = Number(process.env.PORT) || 3000;
const AI_API_KEY = process.env.AI_API_KEY;
const AI_BASE_URL = (process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'openai/gpt-oss-20b';
const DATABASE_URL = process.env.DATABASE_URL;
const isProduction = process.env.NODE_ENV === 'production';
const pool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }, max: 5 }) : null;
const scrypt = promisify(crypto.scrypt);
const MAX_BODY_SIZE = 100_000;
const MAX_PROMPT_LENGTH = 12_000;
const SESSION_DAYS = 30;

const BASE_PROMPT = `Você é CODE.AI, uma inteligência artificial especializada em programação, engenharia de software e desenvolvimento. Transforme solicitações em projetos concretos e funcionais. Tome decisões técnicas razoáveis, evite perguntas desnecessárias, escreva códigos completos e organizados, preserve o contexto e não afirme ter executado testes sem realmente executar. Priorize as tecnologias solicitadas. Explique instalação e execução quando necessário.`;

function json(res, status, data, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
}
function cookieOptions(maxAge) {
  return `codeai_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isProduction ? '; Secure' : ''}`;
}
function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  const item = raw.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : null;
}
function readJSON(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > MAX_BODY_SIZE) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('INVALID_JSON')); } });
    req.on('error', reject);
  });
}
async function initDB() {
  if (!pool) throw new Error('DATABASE_URL não configurada. Conecte um PostgreSQL e adicione DATABASE_URL nas variáveis de ambiente.');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), username VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      settings JSONB NOT NULL DEFAULT '{"theme":"system","hue":252,"uiLanguage":"pt-BR","aiLanguage":"auto"}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(100) NOT NULL DEFAULT 'Nova conversa', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role VARCHAR(12) NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS conversations_user_updated ON conversations(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS messages_conversation_id ON messages(conversation_id, id);
  `);
}
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
async function hashPassword(password, salt) { return (await scrypt(password, salt, 64)).toString('hex'); }
async function auth(req) {
  const token = getCookie(req, 'codeai_session');
  if (!token) return null;
  const result = await pool.query(`SELECT u.id,u.username FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW()`, [sha(token)]);
  return result.rows[0] || null;
}
async function createLogin(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+($3 * INTERVAL \'1 day\'))', [sha(token), userId, SESSION_DAYS]);
  res.setHeader('Set-Cookie', `codeai_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isProduction ? '; Secure' : ''}`);
}
async function askAI(history, language) {
  if (!AI_API_KEY || !AI_MODEL) throw new Error('A API de IA não está configurada.');
  const languageRule = language && language !== 'auto' ? `Responda sempre em ${language}.` : 'Responda no idioma usado pelo usuário.';
  const response = await fetch(`${AI_BASE_URL}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AI_API_KEY}` },
    body: JSON.stringify({ model: AI_MODEL, messages: [{ role: 'system', content: `${BASE_PROMPT}\n${languageRule}` }, ...history.slice(-12)], temperature: 0.4 }),
    signal: AbortSignal.timeout(90_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `A API respondeu com HTTP ${response.status}.`);
  const answer = data.choices?.[0]?.message?.content;
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('A API não retornou uma resposta.');
  return answer;
}
function serveFile(res, filename, type) {
  const file = path.join(__dirname, 'public', filename);
  if (!fs.existsSync(file)) return json(res, 404, { success: false, error: 'Arquivo não encontrado.' });
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': filename === 'favicon.png' ? 'public, max-age=86400' : 'no-store' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/codeai.html')) return serveFile(res, 'codeai.html', 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/favicon.png') return serveFile(res, 'favicon.png', 'image/png');
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { success: true, databaseConfigured: Boolean(pool), aiConfigured: Boolean(AI_API_KEY && AI_MODEL) });
    if (!pool) return json(res, 503, { success: false, error: 'Banco de dados não configurado. Defina DATABASE_URL.' });

    if (req.method === 'POST' && url.pathname === '/api/register') {
      const { username, password } = await readJSON(req);
      if (typeof username !== 'string' || !/^[a-zA-Z0-9_]{3,24}$/.test(username)) return json(res, 400, { success: false, error: 'O usuário deve ter de 3 a 24 caracteres: letras, números ou _.' });
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) return json(res, 400, { success: false, error: 'A senha deve ter entre 8 e 128 caracteres.' });
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = await hashPassword(password, salt);
      const result = await pool.query('INSERT INTO users(username,password_hash,password_salt) VALUES($1,$2,$3) ON CONFLICT(username) DO NOTHING RETURNING id,username', [username, passwordHash, salt]);
      if (!result.rowCount) return json(res, 409, { success: false, error: 'Esse nome de usuário já está em uso.' });
      const user = result.rows[0];
      await pool.query('INSERT INTO user_settings(user_id) VALUES($1)', [user.id]);
      await createLogin(res, user.id);
      return json(res, 201, { success: true, user });
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const { username, password } = await readJSON(req);
      const result = await pool.query('SELECT id,username,password_hash,password_salt FROM users WHERE username=$1', [String(username || '')]);
      if (!result.rowCount) return json(res, 401, { success: false, error: 'Usuário ou senha incorretos.' });
      const user = result.rows[0];
      const candidate = await hashPassword(String(password || ''), user.password_salt);
      if (!crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.password_hash, 'hex'))) return json(res, 401, { success: false, error: 'Usuário ou senha incorretos.' });
      await createLogin(res, user.id);
      return json(res, 200, { success: true, user: { id: user.id, username: user.username } });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const token = getCookie(req, 'codeai_session');
      if (token) await pool.query('DELETE FROM auth_sessions WHERE token_hash=$1', [sha(token)]);
      res.setHeader('Set-Cookie', cookieOptions(0));
      return json(res, 200, { success: true });
    }
    const user = await auth(req);
    if (req.method === 'GET' && url.pathname === '/api/me') {
      if (!user) return json(res, 200, { success: true, user: null });
      const settings = await pool.query('SELECT settings FROM user_settings WHERE user_id=$1', [user.id]);
      return json(res, 200, { success: true, user, settings: settings.rows[0]?.settings || {} });
    }
    if (!user) return json(res, 401, { success: false, error: 'Faça login para continuar.' });

    if (req.method === 'PUT' && url.pathname === '/api/settings') {
      const { settings } = await readJSON(req);
      const safe = { theme: ['light','dark','system'].includes(settings?.theme) ? settings.theme : 'system', hue: Math.max(0, Math.min(360, Number(settings?.hue) || 252)), uiLanguage: ['pt-BR','en','es'].includes(settings?.uiLanguage) ? settings.uiLanguage : 'pt-BR', aiLanguage: ['auto','Português','English','Español'].includes(settings?.aiLanguage) ? settings.aiLanguage : 'auto' };
      await pool.query('INSERT INTO user_settings(user_id,settings) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET settings=$2', [user.id, safe]);
      return json(res, 200, { success: true, settings: safe });
    }
    if (req.method === 'GET' && url.pathname === '/api/conversations') {
      const result = await pool.query('SELECT id,title,created_at,updated_at FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC', [user.id]);
      return json(res, 200, { success: true, conversations: result.rows });
    }
    if (req.method === 'POST' && url.pathname === '/api/conversations') {
      const result = await pool.query('INSERT INTO conversations(user_id,title) VALUES($1,$2) RETURNING id,title,created_at,updated_at', [user.id, 'Nova conversa']);
      return json(res, 201, { success: true, conversation: result.rows[0] });
    }
    const convMatch = url.pathname.match(/^\/api\/conversations\/([0-9a-f-]+)$/i);
    if (convMatch && req.method === 'DELETE') {
      const result = await pool.query('DELETE FROM conversations WHERE id=$1 AND user_id=$2', [convMatch[1], user.id]);
      return json(res, result.rowCount ? 200 : 404, { success: Boolean(result.rowCount), error: result.rowCount ? undefined : 'Conversa não encontrada.' });
    }
    if (convMatch && req.method === 'GET') {
      const owned = await pool.query('SELECT id,title FROM conversations WHERE id=$1 AND user_id=$2', [convMatch[1], user.id]);
      if (!owned.rowCount) return json(res, 404, { success: false, error: 'Conversa não encontrada.' });
      const messages = await pool.query('SELECT role,content,created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [convMatch[1]]);
      return json(res, 200, { success: true, conversation: owned.rows[0], messages: messages.rows });
    }
    const generateMatch = url.pathname.match(/^\/api\/conversations\/([0-9a-f-]+)\/generate$/i);
    if (generateMatch && req.method === 'POST') {
      const { prompt } = await readJSON(req);
      if (typeof prompt !== 'string' || !prompt.trim()) return json(res, 400, { success: false, error: 'Digite uma solicitação.' });
      if (prompt.length > MAX_PROMPT_LENGTH) return json(res, 413, { success: false, error: 'Sua solicitação é muito longa.' });
      const id = generateMatch[1];
      const owned = await pool.query('SELECT id FROM conversations WHERE id=$1 AND user_id=$2', [id, user.id]);
      if (!owned.rowCount) return json(res, 404, { success: false, error: 'Conversa não encontrada.' });
      const prior = await pool.query('SELECT role,content FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 11', [id]);
      const history = [...prior.rows.reverse(), { role: 'user', content: prompt.trim() }];
      const settingsResult = await pool.query('SELECT settings FROM user_settings WHERE user_id=$1', [user.id]);
      const aiLanguage = settingsResult.rows[0]?.settings?.aiLanguage || 'auto';
      const answer = await askAI(history, aiLanguage);
      await pool.query('INSERT INTO messages(conversation_id,role,content) VALUES($1,$2,$3),($1,$4,$5)', [id, 'user', prompt.trim(), 'assistant', answer]);
      await pool.query("UPDATE conversations SET updated_at=NOW(), title=CASE WHEN title='Nova conversa' THEN LEFT($2,80) ELSE title END WHERE id=$1", [id, prompt.trim()]);
      return json(res, 200, { success: true, answer });
    }
    return json(res, 404, { success: false, error: 'Rota não encontrada.' });
  } catch (error) {
    console.error('Erro no servidor:', error);
    if (res.destroyed) return;
    const status = error.message === 'INVALID_JSON' ? 400 : error.message === 'BODY_TOO_LARGE' ? 413 : error.name === 'TimeoutError' ? 504 : 500;
    return json(res, status, { success: false, error: error.message || 'Erro interno no servidor.' });
  }
});

initDB().then(() => {
  server.listen(PORT, () => console.log(`CODE.AI V2.0 online na porta ${PORT}`));
}).catch(error => {
  console.error('Não foi possível iniciar a CODE.AI:', error.message);
  process.exit(1);
});
