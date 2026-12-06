import type { Client } from "@libsql/client";

/**
 * Guarda no banco o refresh token mais recente de cada conta.
 *
 * O Magnific devolve um refresh token novo a cada renovação e invalida o anterior.
 * Antes o token novo era descartado, e a coleta parava de vez no primeiro reinício.
 */

export interface TokenSource {
  refreshToken: string;
  clientId: string;
}

/**
 * Escolhe o token a usar. O do banco vale, a não ser que a variável de ambiente
 * tenha mudado desde que ele foi gravado (sinal de um login novo).
 */
export async function loadRefreshToken(
  db: Client,
  accountId: string,
  fallback: TokenSource | undefined,
  envToken: string | undefined
): Promise<TokenSource | undefined> {
  const res = await db.execute({
    sql: "SELECT client_id, refresh_token, seed_token FROM oauth_tokens WHERE account_id = ?",
    args: [accountId],
  });
  const row = res.rows[0];
  if (!row) return fallback;
  if (envToken && envToken !== row.seed_token) return fallback;
  return { refreshToken: row.refresh_token as string, clientId: row.client_id as string };
}

export async function saveRotatedToken(
  db: Client,
  accountId: string,
  clientId: string,
  refreshToken: string,
  envToken: string | undefined
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO oauth_tokens (account_id, client_id, refresh_token, seed_token, updated_at)
          VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT(account_id) DO UPDATE SET
            client_id = excluded.client_id,
            refresh_token = excluded.refresh_token,
            seed_token = excluded.seed_token,
            updated_at = excluded.updated_at`,
    args: [accountId, clientId, refreshToken, envToken ?? null],
  });
}
