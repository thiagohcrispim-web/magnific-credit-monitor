-- Refresh token mais recente de cada conta Magnific. O provedor troca o refresh token
-- a cada renovação; guardar aqui faz o token novo sobreviver a reinícios do servidor.
-- seed_token = valor da variável de ambiente que deu origem a esta cadeia de tokens:
-- se a variável mudar (novo login), ela volta a valer.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  account_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  seed_token TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
