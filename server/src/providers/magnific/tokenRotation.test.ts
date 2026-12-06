import { createClient } from "@libsql/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadRefreshToken, saveRotatedToken } from "./tokenRotation.js";

const migration = readFileSync(join(__dirname, "..", "..", "db", "migrations", "0003_oauth_tokens.sql"), "utf-8");

describe("tokenRotation", () => {
  let db: ReturnType<typeof createClient>;
  const env = { refreshToken: "env-1", clientId: "cid" };

  beforeEach(async () => {
    db = createClient({ url: ":memory:" });
    await db.execute(migration.replace(/^--.*$/gm, ""));
  });

  it("usa a variável de ambiente quando o banco está vazio", async () => {
    expect(await loadRefreshToken(db, "a", env, "env-1")).toEqual(env);
  });

  it("depois da renovação usa o token novo do banco", async () => {
    await saveRotatedToken(db, "a", "cid", "rot-2", "env-1");
    expect(await loadRefreshToken(db, "a", env, "env-1")).toEqual({ refreshToken: "rot-2", clientId: "cid" });
    await saveRotatedToken(db, "a", "cid", "rot-3", "env-1");
    expect((await loadRefreshToken(db, "a", env, "env-1"))?.refreshToken).toBe("rot-3");
  });

  it("um token novo na variável de ambiente (novo login) volta a valer", async () => {
    await saveRotatedToken(db, "a", "cid", "rot-2", "env-1");
    const fresh = { refreshToken: "env-2", clientId: "cid" };
    expect(await loadRefreshToken(db, "a", fresh, "env-2")).toEqual(fresh);
  });
});
