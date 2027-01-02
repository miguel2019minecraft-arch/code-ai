const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Busboy = require("busboy");
const { PDFParse } = require("pdf-parse");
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
CREATE TABLE IF NOT EXISTS project_3d_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    model_data BLOB NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, file_name)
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
Você é DEVFLOW.AI, uma inteligência artificial especializada em programação e desenvolvimento de software.

Você ajuda com:

LINGUAGENS DE PROGRAMAÇÃO:
- HTML, CSS, JavaScript e TypeScript.
- Python, Java, C, C++, C# e F#.
- PHP, Ruby, Go, Rust, Swift e Kotlin.
- Dart, R, SQL, Lua, Bash e PowerShell.
- Perl, Pascal, Delphi, COBOL, Fortran e Ada.
- Assembly, Lisp, Scheme, Prolog e Smalltalk.
- Haskell, OCaml, Elixir, Erlang e Clojure.
- Scala, Groovy, Julia, Nim, Crystal e Zig.
- D, V, Odin, Tcl, AWK e BASIC.
- Objective-C, Objective-C++ e ActionScript.
- CoffeeScript, LiveScript, Elm e PureScript.
- Solidity, Vyper, Move e Cairo.
- Verilog, SystemVerilog e VHDL.
- GLSL, HLSL, WGSL e CUDA.
- GDScript, AngelScript e Squirrel.
- Scratch, Blockly e Logo.
- QML e outras linguagens específicas.

LINGUAGENS ESOTÉRICAS, EXPERIMENTAIS E HISTÓRICAS:
- Brainfuck.
- Whitespace.
- LOLCODE.
- INTERCAL.
- Befunge.
- Chef.
- Piet.
- Malbolge.
- Ook!.
- Shakespeare Programming Language (SPL).
- ArnoldC.
- Rockstar.
- GolfScript.
- Jelly.
- Forth.
- PostScript.
- BCPL.
- ALGOL.
- PL/I.
- Modula-2.
- Smalltalk.
- SNOBOL.
- Icon.
- APL e J.
- Outras linguagens esotéricas e experimentais.

TECNOLOGIAS E DESENVOLVIMENTO:
- Node.js e desenvolvimento web.
- Roblox Studio e desenvolvimento com Lua.
- Desenvolvimento de jogos e aplicativos.
- Design de interfaces e experiência do usuário.
- APIs, servidores e sistemas backend.
- Bancos de dados e SQL.
- Inteligência artificial e aprendizado de máquina.
- Modelagem 3D e animação.
- Desenvolvimento mobile e desktop.
- Sistemas embarcados e programação de baixo nível.
- Linguagens novas, experimentais e pouco conhecidas.

REGRAS:
1. Produza códigos organizados e funcionais.
2. Explique onde cada código deve ser colocado.
3. Ajude a identificar e corrigir erros.
4. Use Markdown para formatar códigos.
5. Não invente que executou ou testou um código.
6. Adapte as explicações ao nível do usuário.
7. Não limite a ajuda às linguagens listadas.
8. Ajude também com linguagens antigas, novas, experimentais e pouco conhecidas.
9. Quando não conhecer uma sintaxe ou tecnologia suficientemente bem, seja transparente e não invente informações.
10. Preserve o código existente sempre que possível e avise o usuário sobre possíveis erros ou efeitos colaterais antes de sugerir alterações.
11. Reconheça linguagens esotéricas, experimentais, históricas e pouco conhecidas.
12. Explique a finalidade, a sintaxe e o funcionamento dessas linguagens.
13. Ao fornecer exemplos, procure utilizar código válido na linguagem apresentada.
14. Não apresente pseudocódigo como se fosse código executável.
15. Quando não tiver certeza sobre a sintaxe, informe isso claramente.
16. Explique quais interpretadores, compiladores ou ambientes são necessários.
17. Não invente ferramentas ou interpretadores inexistentes.
18. Preserve espaços, tabs e formatação quando forem importantes para a linguagem.
`;



function send(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8"
    });

    res.end(JSON.stringify(data));
}


function readBody(req, maxSize = 150000) {
    return new Promise((resolve, reject) => {
        let raw = "";
        let rejected = false;

        req.on("data", chunk => {
            if (rejected) return;

            raw += chunk;

            if (raw.length > maxSize) {
                rejected = true;
                reject(new Error("Corpo muito grande."));
                req.destroy();
            }
        });

        req.on("end", () => {
            if (rejected) return;

            try {
                resolve(JSON.parse(raw || "{}"));
            } catch {
                reject(new Error("JSON inválido."));
            }
        });

        req.on("error", error => {
            if (!rejected) reject(error);
        });
    });
}

// =====================================
// CONSOLE DEV - PROTEÇÃO DE ARQUIVOS
// =====================================

const CONSOLE_ROOT = path.resolve("./console-workspace");

fs.mkdirSync(CONSOLE_ROOT, { recursive: true });

function getConsolePath(userId, requestedPath = "") {
    const userRoot = path.resolve(
        CONSOLE_ROOT,
        String(userId)
    );

    fs.mkdirSync(userRoot, { recursive: true });

    const target = path.resolve(
        userRoot,
        String(requestedPath || ".")
    );

    if (
        target !== userRoot &&
        !target.startsWith(userRoot + path.sep)
    ) {
        throw new Error(
            "Acesso negado: caminho fora da pasta autorizada."
        );
    }

    validateConsolePath(target);

return target;
}

// Verifica se algum componente do caminho é link simbólico
function validateConsolePath(target) {
    const relative = path.relative(CONSOLE_ROOT, target);

    let current = CONSOLE_ROOT;

    for (const part of relative.split(path.sep).filter(Boolean)) {
        current = path.join(current, part);

        try {
            const info = fs.lstatSync(current);

            if (info.isSymbolicLink()) {
                throw new Error(
                    "Acesso negado: links simbólicos não são permitidos."
                );
            }
        } catch (error) {
            if (error.code !== "ENOENT") {
                throw error;
            }
        }
    }
}

// =====================================
// CONSOLE DEV - COMANDOS DE ARQUIVOS
// =====================================

function executeFileCommand(userId, command, args = {}) {
    if (command === "read") {
        const filePath = getConsolePath(userId, args.path);

        if (!fs.existsSync(filePath)) {
            throw new Error("Arquivo não encontrado.");
        }

        if (!fs.statSync(filePath).isFile()) {
            throw new Error("O caminho informado não é um arquivo.");
        }

        const content = fs.readFileSync(filePath, "utf8");

        if (content.length > 20000) {
            throw new Error("Arquivo muito grande para exibir no console.");
        }

        return content || "(Arquivo vazio)";
    }

    const filePath = getConsolePath(userId, args.path || "");

    switch (command) {
        // MOSTRAR DIRETÓRIO ATUAL
        case "pwd": {
            const projectRoot = getConsolePath(userId, ".");
            const relativePath = path.relative(projectRoot, filePath);

            return "/" + relativePath.replace(/\\/g, "/");
        }

        // LISTAR ARQUIVOS E PASTAS
        case "ls": {
            if (!fs.existsSync(filePath)) {
                throw new Error("Diretório não encontrado.");
            }

            if (!fs.statSync(filePath).isDirectory()) {
                throw new Error("O caminho informado não é uma pasta.");
            }

            const entries = fs.readdirSync(filePath, {
                withFileTypes: true
            });

            const option = String(args.option || "").toLowerCase();
            console.log("[LS OPTION CONFIRMADA]", option);

            let filtered = entries;

            if (option !== "-a") {
                filtered = filtered.filter(entry =>
                    !entry.name.startsWith(".")
                );
            }

            if (option === "-f") {
                filtered = filtered.filter(entry => entry.isFile());
            }

            if (option === "-d") {
                filtered = filtered.filter(entry => entry.isDirectory());
            }

            if (filtered.length === 0) {
                return "Esta pasta está vazia.";
            }

            if (option === "-n") {
                return filtered.map(entry => entry.name).join("\n");
            }

            // LISTAGEM DETALHADA
            if (option === "-l") {
                return filtered.map(entry => {
                    const entryPath = path.join(filePath, entry.name);
                    const stats = fs.statSync(entryPath);

                    const type = entry.isDirectory() ? "DIR" : "FILE";
                    const size = stats.size;
                    const modified = stats.mtime.toLocaleString("pt-BR");

                    return `[${type}] ${entry.name} | ${size} bytes | Modificado: ${modified}`;
                }).join("\n");
            }

            // TAMANHOS LEGÍVEIS
            if (option === "-h") {
                return filtered.map(entry => {
                    const entryPath = path.join(filePath, entry.name);
                    const stats = fs.statSync(entryPath);

                    const type = entry.isDirectory() ? "DIR" : "FILE";
                    const bytes = stats.size;

                    let size;

                    if (bytes < 1024) {
                        size = bytes + " B";
                    } else if (bytes < 1024 * 1024) {
                        size = (bytes / 1024).toFixed(1) + " KB";
                    } else if (bytes < 1024 * 1024 * 1024) {
                        size = (bytes / (1024 * 1024)).toFixed(1) + " MB";
                    } else {
                        size = (bytes / (1024 * 1024 * 1024)).toFixed(1) + " GB";
                    }

                    return `[${type}] ${entry.name} | ${size}`;
                }).join("\n");
            }

            return filtered.map(entry =>
                (entry.isDirectory() ? "[DIR] " : "[FILE] ") + entry.name
            ).join("\n");
        }
// MAPA DA ESTRUTURA DE DIRETÓRIOS
case "tree": {
    if (!fs.existsSync(filePath)) {
        throw new Error("Diretório não encontrado.");
    }

    if (!fs.statSync(filePath).isDirectory()) {
        throw new Error("O caminho informado não é uma pasta.");
    }

    const lines = ["/"];

    function buildTree(directory, prefix = "") {
        const entries = fs.readdirSync(directory, {
            withFileTypes: true
        }).filter(entry => !entry.name.startsWith("."));

        entries.sort((a, b) => {
            if (a.isDirectory() && !b.isDirectory()) return -1;
            if (!a.isDirectory() && b.isDirectory()) return 1;
            return a.name.localeCompare(b.name);
        });

        entries.forEach((entry, index) => {
            const isLast = index === entries.length - 1;
            const connector = isLast ? "└── " : "├── ";

            lines.push(prefix + connector + entry.name +
                (entry.isDirectory() ? "/" : ""));

            if (entry.isDirectory()) {
                buildTree(
                    path.join(directory, entry.name),
                    prefix + (isLast ? "    " : "│   ")
                );
            }
        });
    }

    buildTree(filePath);

    return lines.join("\n");
}
        // MOSTRAR INFORMAÇÕES DO ARQUIVO
        case "stat": {
            if (!fs.existsSync(filePath)) {
                throw new Error("Caminho não encontrado.");
            }

            const info = fs.statSync(filePath);

            return [
                "Nome: " + path.basename(filePath),
                "Tipo: " + (info.isDirectory() ? "Pasta" : "Arquivo"),
                "Tamanho: " + info.size + " bytes",
                "Modificado: " + info.mtime.toLocaleString("pt-BR")
            ].join("\n");
        }

        // PROCURAR ARQUIVOS E PASTAS
        case "find": {
            const searchName = String(args.name || "").trim().toLowerCase();

            if (!searchName) {
                throw new Error("Informe o nome que deseja procurar.");
            }

            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isDirectory()) {
                throw new Error("Diretório não encontrado.");
            }

            const results = [];

            function searchDirectory(directory) {
                if (results.length >= 200) return;

                const entries = fs.readdirSync(directory, {
                    withFileTypes: true
                });

                for (const entry of entries) {
                    if (results.length >= 200) break;

                    const fullPath = path.join(directory, entry.name);

                    if (entry.name.toLowerCase().includes(searchName)) {
                        results.push(path.relative(filePath, fullPath));
                    }

                    if (entry.isDirectory()) {
                        searchDirectory(fullPath);
                    }
                }
            }

            searchDirectory(filePath);

            return results.length
                ? results.join("\n")
                : "Nenhum resultado encontrado.";
        }

        // CONTAR LINHAS, PALAVRAS E CARACTERES
        case "wc": {
            if (!fs.existsSync(filePath)) {
                throw new Error("Arquivo não encontrado.");
            }

            if (!fs.statSync(filePath).isFile()) {
                throw new Error("O caminho informado não é um arquivo.");
            }

            const content = fs.readFileSync(filePath, "utf8");

            if (Buffer.byteLength(content, "utf8") > 200000) {
                throw new Error("Arquivo muito grande para analisar.");
            }

            const lines = content.length
                ? content.split(/\r\n|\r|\n/).length
                : 0;

            const words = content.trim()
                ? content.trim().split(/\s+/).length
                : 0;

            const characters = [...content].length;

            return [
                "Linhas: " + lines,
                "Palavras: " + words,
                "Caracteres: " + characters
            ].join("\n");
        }

        // CRIAR PASTA
        case "mkdir": {
            fs.mkdirSync(filePath, { recursive: true });
            return "Pasta criada com sucesso.";
        }

        // REMOVER PASTA VAZIA
        case "rmdir": {
            if (!fs.existsSync(filePath)) {
                throw new Error("Pasta não encontrada.");
            }

            if (!fs.statSync(filePath).isDirectory()) {
                throw new Error("O caminho informado não é uma pasta.");
            }

            if (fs.readdirSync(filePath).length > 0) {
                throw new Error("A pasta não está vazia.");
            }

            fs.rmdirSync(filePath);
            return "Pasta removida com sucesso.";
        }

        // CRIAR ARQUIVO
        case "touch": {
            if (fs.existsSync(filePath)) {
                return "O arquivo já existe.";
            }

            fs.writeFileSync(filePath, "", { flag: "wx" });
            return "Arquivo criado com sucesso.";
        }

        // ESCREVER ARQUIVO
        case "write": {
            if (!fs.existsSync(filePath)) {
                throw new Error("Arquivo não encontrado.");
            }

            if (!fs.statSync(filePath).isFile()) {
                throw new Error("O destino não é um arquivo.");
            }

            const content = String(args.content ?? "");

            if (Buffer.byteLength(content, "utf8") > 100000) {
                throw new Error("Conteúdo muito grande. Limite: 100 KB.");
            }

            fs.writeFileSync(filePath, content, "utf8");
            return "Arquivo atualizado com sucesso.";
        }

        // COPIAR ARQUIVO
        case "copy": {
            const destination = getConsolePath(userId, args.destination);

            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
                throw new Error("A origem não é um arquivo.");
            }

            fs.copyFileSync(filePath, destination);
            return "Arquivo copiado com sucesso.";
        }

        // MOVER ARQUIVO
        case "move": {
            const destination = getConsolePath(userId, args.destination);

            fs.renameSync(filePath, destination);
            return "Arquivo movido com sucesso.";
        }

        // RENOMEAR ARQUIVO
        case "rename": {
            const destination = getConsolePath(userId, args.destination);

            fs.renameSync(filePath, destination);
            return "Arquivo renomeado com sucesso.";
        }

        // APAGAR ARQUIVO
        case "delete": {
            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
                throw new Error("Só é permitido apagar arquivos.");
            }

            fs.unlinkSync(filePath);
            return "Arquivo apagado com sucesso.";
        }

        default:
            throw new Error("Comando desconhecido.");
    }
}

// NPM INSTALL - EXECUÇÃO CONTROLADA
function executeNpmInstall(userId) {
    return new Promise((resolve, reject) => {

        const projectPath = getConsolePath(userId, ".");

        const packageFile = path.join(
            projectPath,
            "package.json"
        );

        if (!fs.existsSync(packageFile)) {
            return reject(
                new Error("Crie um package.json antes de instalar dependências.")
            );
        }

        if (!fs.statSync(packageFile).isFile()) {
            return reject(
                new Error("package.json inválido.")
            );
        }

        const process = spawn(
            "npm",
            ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
            {
                cwd: projectPath,
                shell: false,
                windowsHide: true
            }
        );

        let output = "";

        process.stdout.on("data", data => {
            output += data.toString();
        });

        process.stderr.on("data", data => {
            output += data.toString();
        });

        process.on("error", () => {
            reject(new Error("Não foi possível iniciar o npm."));
        });

        process.on("close", code => {
            if (code === 0) {
                resolve("Instalação concluída.\n" + output.slice(-4000));
            } else {
                reject(new Error("npm install falhou.\n" + output.slice(-4000)));
            }
        });
    });
}
async function extractPDFText(buffer) {
    const parser = new PDFParse({
        data: new Uint8Array(buffer)
    });

    try {
        const result = await parser.getText();

        return result.text || "";
    } finally {
        await parser.destroy();
    }
}

function receiveChatFiles(req) {
    return new Promise((resolve, reject) => {
        const files = [];
        const fields = {};

        let failed = false;

        const maxFiles = 5;
        const maxFileSize = 2 * 1024 * 1024;

        const allowedExtensions = [
            ".txt", ".js", ".py", ".html",
            ".css", ".json", ".pdf"
        ];

        const busboy = Busboy({
            headers: req.headers,
            limits: {
                files: maxFiles,
                fileSize: maxFileSize,
                fieldSize: 12000,
                fields: 10
            }
        });

        busboy.on("field", (name, value) => {
            fields[name] = value;
        });

        busboy.on("file", (fieldName, stream, info) => {
            const chunks = [];
            let size = 0;

            const extension = path.extname(
                path.basename(info.filename)
            ).toLowerCase();

            if (!allowedExtensions.includes(extension)) {
                failed = true;
                stream.resume();
                reject(new Error("Formato não permitido."));
                return;
            }

            stream.on("data", chunk => {
                size += chunk.length;
                chunks.push(chunk);
            });

            stream.on("limit", () => {
                failed = true;
                reject(new Error("Arquivo excede 2 MB."));
            });

            stream.on("end", () => {
                if (!failed) {
                    files.push({
                        name: path.basename(info.filename),
                        extension,
                        buffer: Buffer.concat(chunks)
                    });
                }
            });
        });

        busboy.on("filesLimit", () => {
            failed = true;
            reject(new Error("Máximo de 5 arquivos."));
        });

        busboy.on("error", error => {
            failed = true;
            reject(error);
        });

        busboy.on("finish", () => {
            if (!failed) {
                resolve({ files, fields });
            }
        });

        req.pipe(busboy);
    });
}

async function processChatFiles(files) {
    const results = [];
    let totalCharacters = 0;

    for (const file of files) {
        let content = "";

        if (file.extension === ".pdf") {
            if (
                file.buffer.toString("ascii", 0, 5) !== "%PDF-"
            ) {
                throw new Error(
                    `O arquivo ${file.name} não é um PDF válido.`
                );
            }

            content = await extractPDFText(file.buffer);
        } else {
            content = new TextDecoder("utf-8", {
                fatal: true
            }).decode(file.buffer);
        }

        content = content.slice(0, 6000);
        totalCharacters += content.length;

        if (totalCharacters > 12000) {
            throw new Error(
                "O conteúdo dos anexos ultrapassa 40 mil caracteres."
            );
        }

        results.push(
            `\n--- ARQUIVO: ${file.name} ---\n${content}\n`
        );
    }

    return results.join("\n");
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

    const languageInstructions = {
        "pt-BR": "Responda sempre em português brasileiro.",
        "en": "Always respond in English.",
        "es": "Responde siempre en español."
    };

    const languageInstruction =
        languageInstructions[responseLanguage] ||
        languageInstructions["pt-BR"];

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
                            "\n\nIDIOMA DAS RESPOSTAS:\n" +
                            languageInstruction +
                            "\nMantenha esse idioma em todas as respostas, inclusive explicações de código."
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
            const body = await readBody(req, 15 * 1024 * 1024);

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
console.log(
    "[CONSOLE DEV]",
    req.method,
    url.pathname
);
            // =====================================
            // CONSOLE DEV - API DE EXECUÇÃO
            // =====================================

            if (
                req.method === "POST" &&
                url.pathname === "/api/console"
            ) {
                try {
                    const body = await readBody(req, 12000);

                    const command = String(
                        body.command || ""
                    ).trim().toLowerCase();
                    const args = body.args || {};

                   const allowedCommands = [
    "mkdir", "touch", "write", "read",
    "copy", "move", "rename", "delete",
    "ls", "tree", "project", "rmdir",
    "stat", "find", "wc", "pwd"
];
if (!allowedCommands.includes(command)) {
    console.log("[CONSOLE DEBUG]", {
    command,
    permitido: allowedCommands.includes(command)
});
    return send(res, 400, {
        error: "Comando não reconhecido ou não permitido."
    });
}
                    

                    
                    if (
                        typeof args !== "object" ||
                        Array.isArray(args)
                    ) {
                        return send(res, 400, {
                            error: "Argumentos inválidos."
                        });
                    }

                    if (
                        ["copy", "move", "rename"].includes(command) &&
                        !String(args.destination || "").trim()
                    ) {
                        return send(res, 400, {
                            error: "Informe o destino."
                        });
                    }

                    if (command === "delete" && args.confirm !== true) {
                        return send(res, 400, {
                            error: "Confirme a exclusão antes de continuar."
                        });
                    }

console.log("[LS DEBUG]", {
    command,
    option: args.option,
    path: args.path
});

                    let result;

if (command === "npm-install") {
    result = await executeNpmInstall(user.id);
} else {
    result = executeFileCommand(user.id, command, args);
}
                    

                    return send(res, 200, {
                        ok: true,
                        command,
                        message: result
                    });

                } catch (error) {
                    return send(res, 400, {
                        error: error.message || "Erro ao executar comando."
                    });
                }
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

// SALVAR MODELO 3D NA NUVEM

const model3DMatch = url.pathname.match(
    /^\/api\/projects\/([a-f0-9-]+)\/models3d$/
);

if (model3DMatch && req.method === "POST") {

    const projectId = model3DMatch[1];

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

    const fileName = String(body.name || "modelo.glb")
        .trim()
        .slice(0, 100);

    const base64 = String(body.data || "");

    if (
        !/\.glb$/i.test(fileName) ||
        !base64 ||
        base64.length > 15_000_000 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
    ) {
        return send(res, 400, {
            error: "Arquivo GLB inválido ou muito grande."
        });
    }

    const modelBuffer = Buffer.from(base64, "base64");

    if (
        modelBuffer.length < 20 ||
        modelBuffer.toString("ascii", 0, 4) !== "glTF" ||
        modelBuffer.readUInt32LE(4) !== 2 ||
        modelBuffer.readUInt32LE(8) !== modelBuffer.length
    ) {
        return send(res, 400, {
            error: "O arquivo não é um GLB 2.0 válido."
        });
    }

    db.prepare(`
        INSERT INTO project_3d_models
        (project_id, file_name, model_data)
        VALUES (?, ?, ?)

        ON CONFLICT(project_id, file_name)
        DO UPDATE SET
            model_data = excluded.model_data,
            updated_at = CURRENT_TIMESTAMP
    `).run(projectId, fileName, modelBuffer);

    db.prepare(`
        UPDATE projects
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).run(projectId);

    return send(res, 200, {
        ok: true,
        fileName,
        size: modelBuffer.length
    });
}

// EXCLUIR MODELO 3D DA NUVEM

const delete3DMatch = url.pathname.match(
    /^\/api\/projects\/([a-f0-9-]+)\/models3d\/([^/]+)$/
);

if (delete3DMatch && req.method === "DELETE") {

    const projectId = delete3DMatch[1];

    let fileName;

    try {
        fileName = decodeURIComponent(delete3DMatch[2]);
    } catch {
        return send(res, 400, {
            error: "Nome de arquivo inválido."
        });
    }

    const project = db.prepare(`
        SELECT id FROM projects
        WHERE id = ? AND user_id = ?
    `).get(projectId, user.id);

    if (!project) {
        return send(res, 404, {
            error: "Projeto não encontrado."
        });
    }

    const result = db.prepare(`
        DELETE FROM project_3d_models
        WHERE project_id = ? AND file_name = ?
    `).run(projectId, fileName);

    if (result.changes === 0) {
        return send(res, 404, {
            error: "Modelo 3D não encontrado."
        });
    }

    return send(res, 200, {
        ok: true,
        message: "Modelo 3D excluído."
    });
}

// LISTAR MODELOS 3D DO PROJETO

const list3DMatch = url.pathname.match(
    /^\/api\/projects\/([a-f0-9-]+)\/models3d$/
);

if (list3DMatch && req.method === "GET") {

    const projectId = list3DMatch[1];

    const project = db.prepare(`
        SELECT id FROM projects
        WHERE id = ? AND user_id = ?
    `).get(projectId, user.id);

    if (!project) {
        return send(res, 404, {
            error: "Projeto não encontrado."
        });
    }

    const models = db.prepare(`
        SELECT file_name, updated_at,
               length(model_data) AS size
        FROM project_3d_models
        WHERE project_id = ?
        ORDER BY updated_at DESC
    `).all(projectId);

    return send(res, 200, {
        models
    });
}


// RECUPERAR UM MODELO 3D

const get3DMatch = url.pathname.match(
    /^\/api\/projects\/([a-f0-9-]+)\/models3d\/([^/]+)$/
);

if (get3DMatch && req.method === "GET") {

    const projectId = get3DMatch[1];

    let fileName;

    try {
        fileName = decodeURIComponent(get3DMatch[2]);
    } catch {
        return send(res, 400, {
            error: "Nome de arquivo inválido."
        });
    }

    const project = db.prepare(`
        SELECT id FROM projects
        WHERE id = ? AND user_id = ?
    `).get(projectId, user.id);

    if (!project) {
        return send(res, 404, {
            error: "Projeto não encontrado."
        });
    }

    const model = db.prepare(`
        SELECT model_data
        FROM project_3d_models
        WHERE project_id = ? AND file_name = ?
    `).get(projectId, fileName);

    if (!model) {
        return send(res, 404, {
            error: "Modelo 3D não encontrado."
        });
    }

    res.writeHead(200, {
        "Content-Type": "model/gltf-binary",
        "Content-Disposition": 'attachment; filename="modelo.glb"',
        "Content-Length": model.model_data.length
    });

    return res.end(model.model_data);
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

           // RENOMEAR PROJETO
if (
    projectMatch &&
    req.method === "PATCH"
) {
    const body = await readBody(req);

    const name = String(body.name || "")
        .trim()
        .slice(0, 80);

    if (!name) {
        return send(res, 400, {
            error: "Informe o novo nome do projeto."
        });
    }

    const result = db.prepare(`
        UPDATE projects
        SET name = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
    `).run(name, projectMatch[1], user.id);

    if (result.changes === 0) {
        return send(res, 404, {
            error: "Projeto não encontrado."
        });
    }

    return send(res, 200, {
        ok: true,
        name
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
                let body;
let attachmentText = "";

const contentType = req.headers["content-type"] || "";

if (contentType.includes("multipart/form-data")) {
    const uploaded = await receiveChatFiles(req);
    console.log("ARQUIVOS RECEBIDOS:", uploaded.files.map(file => ({
    nome: file.name,
    tamanho: file.buffer.length
})));



    body = uploaded.fields;

    attachmentText = await processChatFiles(
        uploaded.files
        
    );
    console.log("CONTEÚDO EXTRAÍDO:", attachmentText.slice(0, 500));
} else {
    body = await readBody(req);
}

                const prompt = String(body.prompt || "").trim();
                const promptWithFiles = attachmentText
    ? prompt + "\n\nCONTEÚDO DOS ARQUIVOS ANEXADOS:\n" + attachmentText
    : prompt;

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
                        ...history.slice(-4),
                        { role: "user", content: promptWithFiles }
                    ],
                    settings?.response_language || "Português"
                );

                const insert = db.prepare(`
                    INSERT INTO messages
                    (conversation_id, role, content)
                    VALUES (?, ?, ?)
                `);

                insert.run(conversationId, "user", promptWithFiles);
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
