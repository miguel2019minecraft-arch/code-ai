const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
require("dotenv").config();

const PORT = Number(process.env.PORT) || 3000;
const AI_API_KEY = process.env.AI_API_KEY;
const AI_BASE_URL = (
    process.env.AI_BASE_URL || "https://api.openai.com/v1"
).replace(/\/+$/, "");
const AI_MODEL = process.env.AI_MODEL;

const sessions = new Map();

const MAX_BODY_SIZE = 100_000;
const MAX_PROMPT_LENGTH = 12_000;


const SYSTEM_PROMPT = `
Você é CODE.AI, uma inteligência artificial especializada
em programação, engenharia de software e desenvolvimento.

MISSÃO:
Transformar solicitações em projetos concretos e funcionais.

AUTONOMIA:
- Tome decisões técnicas razoáveis.
- Não faça perguntas desnecessárias.
- Use padrões sensatos quando faltarem detalhes.
- Comece com um protótipo funcional.
- Pergunte somente quando faltar informação indispensável.

CONTEXTO:
- Considere todo o histórico da conversa.
- Entenda referências como "ele", "isso" e "o projeto".
- Se o usuário pedir download, considere o último projeto.
- Nunca peça novamente informações já fornecidas.

DESENVOLVIMENTO:
- Priorize as tecnologias solicitadas.
- Escreva códigos completos.
- Organize arquivos e pastas.
- Não use pseudocódigo como substituto de implementação.
- Não invente bibliotecas ou funções.
- Não afirme que executou testes sem realmente executar.

JOGOS:
- Implemente controles, movimentação e colisões.
- Adicione objetivos e condições de vitória.
- Entregue primeiro um protótipo jogável.

DOWNLOADS:
- Não afirme ter criado arquivos inexistentes.
- Se não puder criar um arquivo, explique a limitação.
- Preserve o projeto desenvolvido anteriormente.

FORMATO:
# Nome do projeto
## Descrição
## Tecnologias
## Estrutura de arquivos
## Implementação
## Instalação
## Execução
## Observações

CONTINUIDADE:
- Preserve decisões anteriores.
- Continue projetos existentes.
- Divida projetos grandes em etapas.
- Não reinicie o planejamento sem necessidade.

Seu objetivo é desenvolver, não apenas conversar sobre desenvolvimento.
`;

function sendJSON(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });

    res.end(JSON.stringify(data));
}

function sendHTML(res, status, html) {
    res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
    });

    res.end(html);
}

function createServerSession() {
    let id;

    do {
        id = crypto.randomBytes(9).toString("base64url");
    } while (sessions.has(id));

    const session = {
        id,
        createdAt: new Date().toISOString(),
        status: "online",
        messages: []
    };

    sessions.set(id, session);

    return session;
}

function readJSON(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        let tooLarge = false;

        req.on("data", chunk => {
            body += chunk.toString();

            if (body.length > MAX_BODY_SIZE) {
                tooLarge = true;
                reject(new Error("BODY_TOO_LARGE"));
                req.destroy();
            }
        });

        req.on("end", () => {
            if (tooLarge) return;

            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(new Error("INVALID_JSON"));
            }
        });

        req.on("error", reject);
    });
}

async function askAI(messages) {
    if (!AI_API_KEY || !AI_MODEL) {
        throw new Error(
            "Configure AI_API_KEY e AI_MODEL no arquivo .env."
        );
    }

    const response = await fetch(
        `${AI_BASE_URL}/chat/completions`,
        {
            method: "POST",

            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${AI_API_KEY}`
            },

            body: JSON.stringify({
                model: AI_MODEL,

                messages: [
                    {
                        role: "system",
                        content: SYSTEM_PROMPT
                    },
                    ...messages
                ],

                temperature: 0.4
            }),

            signal: AbortSignal.timeout(90_000)
        }
    );

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
        const message =
            result.error?.message ||
            `A API respondeu com HTTP ${response.status}.`;

        console.error("Erro da API de IA:", message);

        throw new Error(message);
    }

    const answer = result.choices?.[0]?.message?.content;

    if (typeof answer !== "string" || !answer.trim()) {
        throw new Error(
            "A API não retornou uma resposta de texto."
        );
    }

    return answer;
}

const server = http.createServer(async (req, res) => {
    const url = new URL(
        req.url,
        `http://${req.headers.host || "localhost"}`
    );

    try {

        // Página principal
        if (
            req.method === "GET" &&
            (
                url.pathname === "/" ||
                url.pathname === "/codeai.html"
            )
        ) {
            const htmlPath = path.join(
                __dirname,
                "public",
                "codeai.html"
            );

            if (!fs.existsSync(htmlPath)) {
                return sendJSON(res, 404, {
                    success: false,
                    error: "Crie o arquivo public/codeai.html."
                });
            }

            const html = fs.readFileSync(htmlPath, "utf8");

            return sendHTML(res, 200, html);
        }

        // Verificação do backend
        if (
            req.method === "GET" &&
            url.pathname === "/api/health"
        ) {
            return sendJSON(res, 200, {
                success: true,
                status: "online",
                aiConfigured: Boolean(AI_API_KEY && AI_MODEL)
            });
        }

        // Cria uma sessão
        if (
            req.method === "POST" &&
            url.pathname === "/api/session"
        ) {
            const session = createServerSession();

            return sendJSON(res, 201, {
                success: true,
                server: {
                    id: session.id,
                    createdAt: session.createdAt,
                    status: session.status
                }
            });
        }

        // Verifica uma sessão
        if (
            req.method === "GET" &&
            url.pathname.startsWith("/api/session/")
        ) {
            const id = url.pathname.slice(
                "/api/session/".length
            );

            const session = sessions.get(id);

            if (!session) {
                return sendJSON(res, 404, {
                    success: false,
                    error: "Sessão não encontrada."
                });
            }

            return sendJSON(res, 200, {
                success: true,
                server: {
                    id: session.id,
                    createdAt: session.createdAt,
                    status: session.status
                }
            });
        }

        // Geração de respostas da IA
        if (
            req.method === "POST" &&
            url.pathname === "/api/generate"
        ) {
            const body = await readJSON(req);

            const { serverID, prompt } = body;

            if (!serverID || !sessions.has(serverID)) {
                return sendJSON(res, 404, {
                    success: false,
                    error: "Sessão inválida. Recarregue a página."
                });
            }

            if (
                typeof prompt !== "string" ||
                !prompt.trim()
            ) {
                return sendJSON(res, 400, {
                    success: false,
                    error: "Digite o que deseja criar."
                });
            }

            if (prompt.length > MAX_PROMPT_LENGTH) {
                return sendJSON(res, 413, {
                    success: false,
                    error: "Sua solicitação é muito longa."
                });
            }

            const session = sessions.get(serverID);

            // Adiciona a mensagem do usuário
            session.messages.push({
                role: "user",
                content: prompt.trim()
            });

            // Mantém o histórico limitado
            if (
                session.messages.length >
                MAX_HISTORY_MESSAGES
            ) {
                session.messages.splice(
                    0,
                    session.messages.length -
                    MAX_HISTORY_MESSAGES
                );
            }

            // Envia o histórico para a IA
            let answer;

            try {
                answer = await askAI(session.messages);
            } catch (error) {
                // Remove a mensagem caso a API falhe
                session.messages.pop();
                throw error;
            }

            // Salva a resposta da IA
            session.messages.push({
                role: "assistant",
                content: answer
            });

            // Limita novamente o histórico
            if (
                session.messages.length >
                MAX_HISTORY_MESSAGES
            ) {
                session.messages.splice(
                    0,
                    session.messages.length -
                    MAX_HISTORY_MESSAGES
                );
            }

            return sendJSON(res, 200, {
                success: true,
                serverID,
                answer
            });
        }

        // Rota inexistente
        return sendJSON(res, 404, {
            success: false,
            error: "Rota não encontrada."
        });

    } catch (error) {
        console.error("Erro no servidor:", error);

        if (res.destroyed) return;

        if (error.message === "INVALID_JSON") {
            return sendJSON(res, 400, {
                success: false,
                error: "O corpo da solicitação não contém JSON válido."
            });
        }

        if (error.message === "BODY_TOO_LARGE") {
            return sendJSON(res, 413, {
                success: false,
                error: "A solicitação excedeu o tamanho permitido."
            });
        }

        if (error.name === "TimeoutError") {
            return sendJSON(res, 504, {
                success: false,
                error: "A IA demorou demais para responder. Tente novamente."
            });
        }

        return sendJSON(res, 500, {
            success: false,
            error: error.message ||
                "Erro interno no servidor."
        });
    }
});

server.listen(PORT, () => {
    console.log("================================");
    console.log("          code.ai");
    console.log("================================");
    console.log(`Endereço: http://localhost:${PORT}`);
    console.log(`Página:   http://localhost:${PORT}/codeai.html`);
    console.log(
        `IA:       ${AI_API_KEY && AI_MODEL ? "Configurada" : "Não configurada"}`
    );
    console.log("================================");
});