import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { config } from "../../config.js";
import { refreshAccessToken } from "./oauth.js";
import { getRefreshToken } from "./tokenStore.js";
import { loadRefreshToken, saveRotatedToken } from "./tokenRotation.js";
import { getDb } from "../../db/client.js";
import { decodeToon } from "./toon.js";

interface CachedAuth {
  accessToken: string;
  expiresAt: number;
}

const authCache = new Map<string, CachedAuth>();

async function getAccessToken(accountId: string): Promise<string> {
  const cached = authCache.get(accountId);
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.accessToken;

  const db = getDb();
  const envToken = process.env[`MAGNIFIC_REFRESH_TOKEN_${accountId.toUpperCase()}`];
  const stored = await loadRefreshToken(db, accountId, getRefreshToken(accountId), envToken);
  if (!stored) {
    throw new Error(
      `Nenhum refresh token para a conta "${accountId}". Rode: npm run login:magnific -- ${accountId}`
    );
  }
  let tokens;
  try {
    tokens = await refreshAccessToken(stored.clientId, stored.refreshToken);
  } catch (err) {
    throw new Error(
      `${(err as Error).message}\nRefresh token inválido para "${accountId}". ` +
        `Rode: npm run login:magnific -- ${accountId} e atualize MAGNIFIC_REFRESH_TOKEN_${accountId.toUpperCase()}.`
    );
  }
  // O provedor troca o refresh token a cada renovação: guarda o novo, senão o próximo refresh falha.
  if (tokens.refresh_token && tokens.refresh_token !== stored.refreshToken) {
    await saveRotatedToken(db, accountId, stored.clientId, tokens.refresh_token, envToken);
  }
  authCache.set(accountId, { accessToken: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 });
  // Token mudou: descarta o client MCP em cache para reconectar com o header novo.
  clients.delete(accountId);
  return tokens.access_token;
}

const clients = new Map<string, Client>();

/** Cliente MCP autenticado para uma conta Magnific específica, com token sob demanda. */
export async function getMcpClient(accountId: string): Promise<Client> {
  // Sempre passa por getAccessToken: se o token expirou, ele renova e descarta o
  // client em cache (que carrega o header antigo e passaria a dar "Unauthenticated").
  const accessToken = await getAccessToken(accountId);
  const existing = clients.get(accountId);
  if (existing) return existing;

  const transport = new StreamableHTTPClientTransport(new URL(config.magnific.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: "magnific-credit-monitor", version: "0.1.0" });
  await client.connect(transport);
  clients.set(accountId, client);
  return client;
}

export async function callTool<T = unknown>(
  accountId: string,
  name: string,
  args: Record<string, unknown>
): Promise<T> {
  const client = await getMcpClient(accountId);
  // Sem timeout explícito uma chamada pendurada travaria a coleta para sempre.
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  if (result.isError) {
    const text = (result.content as { text?: string }[] | undefined)?.[0]?.text;
    throw new Error(`${name} falhou: ${text ?? "erro sem mensagem"}`);
  }
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  const content = (result.content as { type: string; text?: string }[] | undefined)?.[0];
  if (!content?.text) return result as T;
  try {
    return JSON.parse(content.text) as T;
  } catch {
    // Algumas ferramentas (ex.: creations_search) respondem em TOON, não JSON.
    return decodeToon(content.text) as T;
  }
}
