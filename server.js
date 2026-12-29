
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
require("dotenv").config();

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.AI_API_KEY;
const AI_BASE_URL = (
    process.env.AI_BASE_URL || "https://api.groq.com/openai/v1"
).replace(/\/+$/, "");
const AI_MODEL = process.env.AI_MODEL || "openai/gpt-oss-20b";

const DB_PATH = path.resolve(
    process.env.DB_PATH || "./data/codeai.sqlite"
);

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT 'Nova conversa',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'system',
    accent TEXT NOT NULL DEFAULT '#7657ff',
    interface_language TEXT NOT NULL DEFAULT 'pt-BR',
    response_language TEXT NOT NULL DEFAULT 'Português'
);
`);

const SYSTEM_PROMPT = `
Você é CODE.AI, uma inteligência artificial especializada em programação.

Você ajuda com:
- HTML, CSS e JavaScript.
- Python, Java, C, C++ e C#.
- Node.js e desenvolvimento web.
- Roblox Studio e Lua.
- Desenvolvimento de jogos e aplicativos.
- Design de interfaces.

REGRAS:
1. Produza códigos organizados e funcionais.
2. Explique onde cada código deve ser colocado.
3. Ajude a identificar e corrigir erros.
4. Use Markdown para formatar códigos.
5. Não invente que executou ou testou um código.
6. Adapte as explicações ao nível do usuário.
`;

function send(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8"
    });

    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = "";

        req.on("data", chunk => {
            raw += chunk;

            if (raw.length > 150000) {
                reject(new Error("Corpo muito grande."));
            }
        });

        req.on("end", () => {
            try {
                resolve(JSON.parse(raw || "{}"));
            } catch {
                reject(new Error("JSON inválido."));
            }
        });

        req.on("error", reject);
    });
}

function makeToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashPassword(password, salt) {
    return crypto.scryptSync(password, salt, 64).toString("hex");
}

function getUser(req) {
    const token = (req.headers.authorization || "")
        .replace(/^Bearer\s+/i, "");

    if (!token) return null;

    return db.prepare(`
        SELECT users.id, users.username, users.email
        FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token = ?
    `).get(token) || null;
}

async function askAI(messages, responseLanguage) {
    if (!API_KEY) {
        throw new Error("Configure AI_API_KEY no arquivo .env.");
    }

    const response = await fetch(
        `${AI_BASE_URL}/chat/completions`,
        {
            method: "POST",

            headers: {
                "Authorization": `Bearer ${API_KEY}`,
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                model: AI_MODEL,
                temperature: 0.4,

                messages: [
                    {
                        role: "system",
                        content:
                            SYSTEM_PROMPT +
                            "\nIdioma de resposta: " +
                            responseLanguage
                    },

                    ...messages.slice(-30)
                ]
            }),

            signal: AbortSignal.timeout(90000)
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(
            data.error?.message ||
            `Erro da IA: ${response.status}`
        );
    }

    return data.choices?.[0]?.message?.content ||
        "Não recebi uma resposta da IA.";
}

const server = http.createServer(async (req, res) => {
    const url = new URL(
        req.url,
        `http://${req.headers.host || "localhost"}`
    );

    try {

        // PÁGINA PRINCIPAL

        if (
            req.method === "GET" &&
            (url.pathname === "/" ||
             url.pathname === "/codeai.html")
        ) {
            const html = fs.readFileSync(
                path.join(__dirname, "public", "codeai.html")
            );

            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8"
            });

            return res.end(html);
        }

        // FAVICON
// ARQUIVOS ESTÁTICOS
if (req.method === "GET" && url.pathname.startsWith("/")) {
    const filePath = path.resolve(
        __dirname,
        "public",
        "." + decodeURIComponent(url.pathname)
    );

    const publicPath = path.resolve(__dirname, "public");

    if (
        filePath.startsWith(publicPath + path.sep) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
    ) {
        const ext = path.extname(filePath).toLowerCase();

        const mimeTypes = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".ico": "image/x-icon"
        };

        res.writeHead(200, {
            "Content-Type": mimeTypes[ext] || "application/octet-stream"
        });

        return fs.createReadStream(filePath).pipe(res);
    }
}
        if (
            req.method === "GET" &&
            url.pathname === "/favicon.svg"
        ) {
            const icon = fs.readFileSync(
                path.join(__dirname, "public", "favicon.svg")
            );

            res.writeHead(200, {
                "Content-Type": "image/svg+xml"
            });

            return res.end(icon);
        }        if (
            req.method === "GET" &&
            url.pathname === "/sitemap.xml"
        ) {
            const sitemap = fs.readFileSync(
                path.join(__dirname, "public", "sitemap.xml")
            );

            res.writeHead(200, {
                "Content-Type": "application/xml; charset=utf-8"
            });

            return res.end(sitemap);
        }        if (
            req.method === "GET" &&
            url.pathname === "/robots.txt"
        ) {
            const robots = fs.readFileSync(
                path.join(__dirname, "public", "robots.txt")
            );

            res.writeHead(200, {
                "Content-Type": "text/plain; charset=utf-8"
            });

            return res.end(robots);
        }

        // CADASTRO

        if (
            req.method === "POST" &&
            url.pathname === "/api/register"
        ) {
            const body = await readBody(req);

            const username = String(body.username || "")
                .trim()
                .slice(0, 30);

            const email = String(body.email || "")
                .trim()
                .toLowerCase()
                .slice(0, 120);

            const password = String(body.password || "");

            if (
                username.length < 3 ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
                password.length < 8
            ) {
                return send(res, 400, {
                    error: "Informe usuário, e-mail válido e senha com pelo menos 8 caracteres."
                });
            }

            const salt = crypto.randomBytes(16).toString("hex");

            try {
                const result = db.prepare(`
                    INSERT INTO users
                    (username, email, password_hash, salt)
                    VALUES (?, ?, ?, ?)
                `).run(
                    username,
                    email,
                    hashPassword(password, salt),
                    salt
                );

                const userId = Number(result.lastInsertRowid);
                const token = makeToken();

                db.prepare(`
                    INSERT INTO sessions (token, user_id)
                    VALUES (?, ?)
                `).run(token, userId);

                db.prepare(`
                    INSERT INTO settings (user_id)
                    VALUES (?)
                `).run(userId);

                return send(res, 201, {
                    token,
                    user: {
                        id: userId,
                        username,
                        email
                    }
                });

            } catch {
                return send(res, 409, {
                    error: "Esse usuário ou e-mail já está cadastrado."
                });
            }
        }

        // LOGIN

        if (
            req.method === "POST" &&
            url.pathname === "/api/login"
        ) {
            const body = await readBody(req);

            const email = String(body.email || "")
                .trim()
                .toLowerCase();

            const password = String(body.password || "");

            const user = db.prepare(`
                SELECT * FROM users WHERE email = ?
            `).get(email);

            if (
                !user ||
                hashPassword(password, user.salt) !== user.password_hash
            ) {
                return send(res, 401, {
                    error: "E-mail ou senha incorretos."
                });
            }

            const token = makeToken();

            db.prepare(`
                INSERT INTO sessions (token, user_id)
                VALUES (?, ?)
            `).run(token, user.id);

            return send(res, 200, {
                token,
                user: {
                    id: user.id,
                    username: user.username,
                    email: user.email
                }
            });
        }

        // ROTAS PROTEGIDAS

        if (url.pathname.startsWith("/api/")) {

            const token = (req.headers.authorization || "")
                .replace(/^Bearer\s+/i, "");

            const user = getUser(req);

            if (!user) {
                return send(res, 401, {
                    error: "Faça login para continuar."
                });
            }

            // SAIR DA CONTA

            if (
                req.method === "POST" &&
                url.pathname === "/api/logout"
            ) {
                db.prepare(`
                    DELETE FROM sessions WHERE token = ?
                `).run(token);

                return send(res, 200, { ok: true });
            }

            // DADOS DO USUÁRIO

            if (
                req.method === "GET" &&
                url.pathname === "/api/me"
            ) {
                const settings = db.prepare(`
                    SELECT theme, accent,
                    interface_language, response_language
                    FROM settings WHERE user_id = ?
                `).get(user.id);

                return send(res, 200, {
                    user,
                    settings
                });
            }

            // HISTÓRICO

            if (
                req.method === "GET" &&
                url.pathname === "/api/conversations"
            ) {
                const conversations = db.prepare(`
                    SELECT id, title, created_at, updated_at
                    FROM conversations
                    WHERE user_id = ?
                    ORDER BY updated_at DESC
                `).all(user.id);

                return send(res, 200, { conversations });
            }

            // CRIAR CONVERSA

            if (
                req.method === "POST" &&
                url.pathname === "/api/conversations"
            ) {
                const body = await readBody(req);

                const id = crypto.randomUUID();

                const title = String(
                    body.title || "Nova conversa"
                ).slice(0, 80);

                db.prepare(`
                    INSERT INTO conversations (id, user_id, title)
                    VALUES (?, ?, ?)
                `).run(id, user.id, title);

                return send(res, 201, { id, title });
            }

// ABRIR CONVERSA

const convoMatch = url.pathname.match(
    /^\/api\/conversations\/([a-f0-9-]+)$/i
);

if (convoMatch && req.method === "GET") {

    const conversation = db.prepare(`
        SELECT id, title
        FROM conversations
        WHERE id = ? AND user_id = ?
    `).get(convoMatch[1], user.id);

    if (!conversation) {
        return send(res, 404, {
            error: "Conversa não encontrada."
        });
    }

    const messages = db.prepare(`
        SELECT role, content, created_at
        FROM messages
        WHERE conversation_id = ?
        ORDER BY id
    `).all(conversation.id);

    return send(res, 200, {
        conversation,
        messages
    });
}

// EXCLUIR CONVERSA

if (convoMatch && req.method === "DELETE") {

    const result = db.prepare(`
        DELETE FROM conversations
        WHERE id = ? AND user_id = ?
    `).run(convoMatch[1], user.id);

    if (result.changes === 0) {
        return send(res, 404, {
            error: "Conversa não encontrada."
        });
    }

    return send(res, 200, {
        ok: true
    });
}

            // =========================
            // SISTEMA DE PROJETOS
            // =========================

            // LISTAR PROJETOS
            if (
                req.method === "GET" &&
                url.pathname === "/api/projects"
            ) {
                const projects = db.prepare(`
                    SELECT id, name, description,
                           created_at, updated_at
                    FROM projects
                    WHERE user_id = ?
                    ORDER BY updated_at DESC
                `).all(user.id);

                return send(res, 200, { projects });
            }

            // CRIAR PROJETO
            if (
                req.method === "POST" &&
                url.pathname === "/api/projects"
            ) {
                const body = await readBody(req);

                const name = String(body.name || "")
                    .trim()
                    .slice(0, 80);

                const description = String(
                    body.description || ""
                ).trim().slice(0, 500);

                if (!name) {
                    return send(res, 400, {
                        error: "Informe o nome do projeto."
                    });
                }

                const id = crypto.randomUUID();

                db.prepare(`
                    INSERT INTO projects
                    (id, user_id, name, description)
                    VALUES (?, ?, ?, ?)
                `).run(
                    id,
                    user.id,
                    name,
                    description
                );

                return send(res, 201, {
                    id,
                    name,
                    description
                });
            }

            // SALVAR ARQUIVO DO PROJETO
            const projectFileMatch = url.pathname.match(
                /^\/api\/projects\/([a-f0-9-]+)\/files$/i
            );

            if (
                projectFileMatch &&
                req.method === "POST"
            ) {
                const projectId = projectFileMatch[1];

                const project = db.prepare(`
                    SELECT id FROM projects
                    WHERE id = ? AND user_id = ?
                `).get(projectId, user.id);

                if (!project) {
                    return send(res, 404, {
                        error: "Projeto não encontrado."
                    });
                }

                const body = await readBody(req);

                const fileName = String(
                    body.name || ""
                ).trim();

                const content = String(
                    body.content || ""
                );

                if (
                    !fileName ||
                    fileName.length > 180 ||
                    fileName.split(/[\\/]/).includes("..") ||
                    fileName.startsWith("/") ||
                    content.length > 120000
                ) {
                    return send(res, 400, {
                        error: "Nome ou conteúdo do arquivo inválido."
                    });
                }

                const existing = db.prepare(`
                    SELECT id FROM project_files
                    WHERE project_id = ? AND file_name = ?
                `).get(projectId, fileName);

                if (existing) {
                    db.prepare(`
                        UPDATE project_files
                        SET content = ?,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                    `).run(content, existing.id);
                } else {
                    db.prepare(`
                        INSERT INTO project_files
                        (project_id, file_name, content)
                        VALUES (?, ?, ?)
                    `).run(projectId, fileName, content);
                }

                db.prepare(`
                    UPDATE projects
                    SET updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `).run(projectId);

                return send(res, 200, {
                    ok: true,
                    fileName
                });
            }

            // ABRIR PROJETO
            const projectMatch = url.pathname.match(
                /^\/api\/projects\/([a-f0-9-]+)$/i
            );

            if (
                projectMatch &&
                req.method === "GET"
            ) {
                const project = db.prepare(`
                    SELECT id, name, description,
                           created_at, updated_at
                    FROM projects
                    WHERE id = ? AND user_id = ?
                `).get(projectMatch[1], user.id);

                if (!project) {
                    return send(res, 404, {
                        error: "Projeto não encontrado."
                    });
                }

                const files = db.prepare(`
                    SELECT file_name, content, updated_at
                    FROM project_files
                    WHERE project_id = ?
                    ORDER BY file_name
                `).all(project.id);

                return send(res, 200, {
                    project,
                    files
                });
            }

            // EXCLUIR PROJETO
            if (
                projectMatch &&
                req.method === "DELETE"
            ) {
                const result = db.prepare(`
                    DELETE FROM projects
                    WHERE id = ? AND user_id = ?
                `).run(projectMatch[1], user.id);

                if (result.changes === 0) {
                    return send(res, 404, {
                        error: "Projeto não encontrado."
                    });
                }

                return send(res, 200, {
                    ok: true
                });
            }

            // CONFIGURAÇÕES

            if (
                req.method === "POST" &&
                url.pathname === "/api/settings"
            ) {
                const body = await readBody(req);

                const theme = [
                    "system", "light", "dark"
                ].includes(body.theme)
                    ? body.theme
                    : "system";

                const accent = /^#[0-9a-fA-F]{6}$/.test(body.accent)
                    ? body.accent
                    : "#7657ff";

                const interfaceLanguage = [
                    "pt-BR", "en", "es"
                ].includes(body.interface_language)
                    ? body.interface_language
                    : "pt-BR";

                const responseLanguage = String(
                    body.response_language || "Português"
                ).slice(0, 40);

                db.prepare(`
                    INSERT INTO settings
                    (user_id, theme, accent, interface_language, response_language)
                    VALUES (?, ?, ?, ?, ?)

                    ON CONFLICT(user_id) DO UPDATE SET
                    theme = excluded.theme,
                    accent = excluded.accent,
                    interface_language = excluded.interface_language,
                    response_language = excluded.response_language
                `).run(
                    user.id,
                    theme,
                    accent,
                    interfaceLanguage,
                    responseLanguage
                );

                return send(res, 200, { ok: true });
            }

            // CHAT COM A IA

            if (
                req.method === "POST" &&
                url.pathname === "/api/chat"
            ) {
                const body = await readBody(req);

                const prompt = String(body.prompt || "").trim();

                if (!prompt || prompt.length > 12000) {
                    return send(res, 400, {
                        error: "Mensagem inválida ou muito grande."
                    });
                }

                let conversationId = String(
                    body.conversationId || ""
                );

                let conversation = conversationId
                    ? db.prepare(`
                        SELECT id FROM conversations
                        WHERE id = ? AND user_id = ?
                    `).get(conversationId, user.id)
                    : null;

                if (!conversation) {
                    conversationId = crypto.randomUUID();

                    db.prepare(`
                        INSERT INTO conversations (id, user_id, title)
                        VALUES (?, ?, ?)
                    `).run(
                        conversationId,
                        user.id,
                        prompt.slice(0, 60)
                    );
                }

                const history = db.prepare(`
                    SELECT role, content
                    FROM messages
                    WHERE conversation_id = ?
                    ORDER BY id
                `).all(conversationId);

                const settings = db.prepare(`
                    SELECT response_language
                    FROM settings
                    WHERE user_id = ?
                `).get(user.id);

                const answer = await askAI(
                    [
                        ...history,
                        { role: "user", content: prompt }
                    ],
                    settings?.response_language || "Português"
                );

                const insert = db.prepare(`
                    INSERT INTO messages
                    (conversation_id, role, content)
                    VALUES (?, ?, ?)
                `);

                insert.run(conversationId, "user", prompt);
                insert.run(conversationId, "assistant", answer);

                db.prepare(`
                    UPDATE conversations
                    SET updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `).run(conversationId);

                return send(res, 200, {
                    conversationId,
                    answer
                });
            }

        }

        return send(res, 404, {
            error: "Página ou rota não encontrada."
        });

    } catch (error) {
        console.error(error);

        return send(res, 500, {
            error: error.message || "Erro interno do servidor."
        });
    }
});

server.listen(PORT, () => {
    console.log(
        `CODE.AI V2.0 em http://localhost:${PORT}/codeai.html`
    );
});
