import type { FastifyInstance } from "fastify";
import { getDb } from "../db/client.js";
import { forecastExhaustion } from "../calc/forecast.js";

export function registerDashboardRoutes(app: FastifyInstance): void {
  const db = getDb();

  // Saldo atual (último snapshot) de uma conta.
  app.get<{ Querystring: { accountId: string } }>("/api/balance", async (req, reply) => {
    const res = await db.execute({
      sql: "SELECT taken_at, spent, available, total_plan FROM snapshots WHERE account_id = ? ORDER BY taken_at DESC LIMIT 1",
      args: [req.query.accountId],
    });
    const row = res.rows[0];
    if (!row) return reply.code(404).send({ error: "sem snapshot ainda" });
    const available = Number(row.available);
    const totalPlan = Number(row.total_plan);
    return {
      takenAt: row.taken_at,
      spent: Number(row.spent),
      available,
      totalPlan,
      remainingPct: totalPlan > 0 ? (available / totalPlan) * 100 : null,
    };
  });

  app.get("/api/accounts", async () => {
    const res = await db.execute("SELECT id, label, renewal_day FROM accounts ORDER BY label");
    return res.rows;
  });

  app.get<{ Querystring: { accountId: string } }>("/api/cycles", async (req) => {
    const { accountId } = req.query;
    const res = await db.execute({
      sql: `SELECT id, start_at, end_at, start_spent, end_spent FROM cycles
            WHERE account_id = ? ORDER BY start_at DESC`,
      args: [accountId],
    });
    return res.rows;
  });

  app.get<{ Querystring: { accountId: string; cycleId: string } }>(
    "/api/dashboard",
    async (req, reply) => {
      const { accountId, cycleId } = req.query;
      const cycleRes = await db.execute({
        sql: "SELECT * FROM cycles WHERE id = ? AND account_id = ?",
        args: [cycleId, accountId],
      });
      const cycle = cycleRes.rows[0];
      if (!cycle) return reply.code(404).send({ error: "ciclo não encontrado" });

      const startAt = cycle.start_at as string;
      // Fim exclusivo: o snapshot que fecha o ciclo já pertence ao ciclo seguinte.
      const endAt = (cycle.end_at as string | null) ?? "9999-12-31";

      const creationsRes = await db.execute({
        sql: `SELECT c.*, p.name as project_name, ${COST_SQL} as credits FROM creations c
              LEFT JOIN projects p ON p.reference = c.project_reference
              WHERE c.account_id = ? AND c.created_at >= ? AND c.created_at < ?
              ORDER BY c.created_at`,
        args: [accountId, startAt, endAt],
      });
      const creations = creationsRes.rows;

      const byFileType = groupSum(creations, (c) => c.file_type as string);
      const byTool = groupSum(creations, (c) => (c.tool_name as string) ?? "desconhecida");
      const byModel = groupSum(creations, (c) => (c.model as string) ?? "desconhecido");
      const byProject = groupSum(creations, (c) => (c.project_name as string) ?? "sem projeto");

      const byType = summarizeByType(creations.map((c) => ({ file_type: c.file_type, credits: c.credits })));
      const totalCredits = byType.reduce((s, t) => s + t.credits, 0);
      const totalGenerations = creations.length;
      const realCount = creations.filter((c) => c.cost_layer === "creations_cost").length;
      const confidence = totalGenerations > 0 ? realCount / totalGenerations : 1;

      const heaviest = [...byModel].sort((a, b) => b.credits - a.credits)[0];

      // Consumo acumulado e diário vêm das próprias gerações (custo real de cada uma),
      // não dos snapshots: com o servidor parado não há snapshots, mas há gerações.
      const dailyMap = new Map<string, { image: number; video: number; audio: number }>();
      for (const c of creations) {
        const day = (c.created_at as string).slice(0, 10);
        const entry = dailyMap.get(day) ?? { image: 0, video: 0, audio: 0 };
        const type = c.file_type as "image" | "video" | "audio";
        entry[type] = (entry[type] ?? 0) + Number(c.credits);
        dailyMap.set(day, entry);
      }
      let running = 0;
      const daily = [...dailyMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, t]) => {
          const credits = t.image + t.video + t.audio;
          running += credits;
          return { day, ...t, credits, cumulative: running };
        });
      const cumulativeSeries = daily.map((d) => ({ takenAt: d.day, spentInCycle: d.cumulative }));
      const dailyStacked = daily.flatMap((d) =>
        (["image", "video", "audio"] as const)
          .filter((t) => d[t] > 0)
          .map((t) => ({ day: d.day, file_type: t, credits: d[t] }))
      );

      const snapshotsRes = await db.execute({
        sql: `SELECT taken_at, spent FROM snapshots WHERE account_id = ? AND taken_at >= ? AND taken_at < ? ORDER BY taken_at`,
        args: [accountId, startAt, endAt],
      });
      const latestSnapshot = snapshotsRes.rows[snapshotsRes.rows.length - 1];
      const forecast =
        latestSnapshot && !cycle.end_at
          ? forecastExhaustion({
              cycleStartAt: startAt,
              now: latestSnapshot.taken_at as string,
              cycleStartSpent: cycle.start_spent as number,
              currentSpent: latestSnapshot.spent as number,
              totalPlan: ((cycle as Record<string, unknown>).total_plan as number) ?? 300000,
              renewalAt: cycle.end_at as string | undefined,
            })
          : undefined;

      return {
        cycle,
        kpis: {
          spentInCycle: totalCredits,
          totalGenerations,
          confidence,
          heaviestItem: heaviest ? { key: heaviest.key, credits: heaviest.credits } : undefined,
        },
        byType,
        pies: { byFileType, byTool, byModel, byProject },
        daily,
        cumulativeSeries,
        dailyStacked,
        forecast,
      };
    }
  );

  // Lista geração a geração do ciclo (ou de um intervalo from/to), com filtro opcional por tipo.
  app.get<{
    Querystring: { accountId: string; cycleId?: string; from?: string; to?: string; type?: string };
  }>("/api/generations", async (req, reply) => {
    const { accountId, cycleId, type } = req.query;
    let { from, to } = req.query;
    if (cycleId) {
      const cycleRes = await db.execute({
        sql: "SELECT start_at, end_at FROM cycles WHERE id = ? AND account_id = ?",
        args: [cycleId, accountId],
      });
      const cycle = cycleRes.rows[0];
      if (!cycle) return reply.code(404).send({ error: "ciclo não encontrado" });
      from = cycle.start_at as string;
      to = (cycle.end_at as string | null) ?? undefined;
    }
    const types = ["image", "video", "audio"];
    const filterType = type && types.includes(type) ? type : undefined;
    const res = await db.execute({
      sql: `SELECT c.id, c.created_at, c.file_type, c.tool_name, c.model, c.resolution, c.duration_seconds,
                   c.web_url, c.cost_layer, ${COST_SQL} as credits
            FROM creations c
            WHERE c.account_id = ? AND c.created_at >= ? AND c.created_at < ?
            ${filterType ? "AND c.file_type = ?" : ""}
            ORDER BY c.created_at DESC`,
      args: [accountId, from ?? "0000", to ?? "9999-12-31", ...(filterType ? [filterType] : [])],
    });
    const items = res.rows.map((r) => {
      const fileType = r.file_type as string;
      return {
        id: r.id as string,
        createdAt: r.created_at as string,
        type: fileType,
        model: (r.model as string | null) ?? (r.tool_name as string | null) ?? null,
        // Resolução não se aplica a áudio; duração não se aplica a imagem.
        resolution: fileType === "audio" ? null : ((r.resolution as string | null) ?? null),
        durationSeconds: fileType === "image" ? null : ((r.duration_seconds as number | null) ?? null),
        credits: Number(r.credits),
        costIsReal: r.cost_layer === "creations_cost",
        webUrl: (r.web_url as string | null) ?? null,
      };
    });
    const summary = summarizeByType(items.map((i) => ({ file_type: i.type, credits: i.credits })));
    return {
      items,
      summary,
      totalCredits: summary.reduce((s, t) => s + t.credits, 0),
      totalGenerations: items.length,
    };
  });

  app.get<{ Querystring: { accountId: string; cycleId: string; groupBy: string; key: string } }>(
    "/api/creations",
    async (req) => {
      const { accountId, cycleId, groupBy, key } = req.query;
      const cycleRes = await db.execute({
        sql: "SELECT start_at, end_at FROM cycles WHERE id = ? AND account_id = ?",
        args: [cycleId, accountId],
      });
      const cycle = cycleRes.rows[0];
      if (!cycle) return [];
      const column =
        groupBy === "model" ? "model" : groupBy === "tool" ? "tool_name" : groupBy === "project" ? "project_reference" : "file_type";
      const res = await db.execute({
        sql: `SELECT c.id, c.created_at, c.model, c.tool_name, c.file_type, c.attributed_cost, c.web_url, p.name as project_name
              FROM creations c LEFT JOIN projects p ON p.reference = c.project_reference
              WHERE c.account_id = ? AND c.created_at >= ? AND c.created_at <= ?
              AND (${column === "project_reference" ? "p.name" : "c." + column}) = ?
              ORDER BY c.created_at DESC LIMIT 200`,
        args: [accountId, cycle.start_at as string, (cycle.end_at as string | null) ?? "9999-12-31", key],
      });
      return res.rows;
    }
  );

  app.get<{ Querystring: { accountId: string; cycleId: string } }>("/api/export.csv", async (req, reply) => {
    const { accountId, cycleId } = req.query;
    const cycleRes = await db.execute({
      sql: "SELECT start_at, end_at FROM cycles WHERE id = ? AND account_id = ?",
      args: [cycleId, accountId],
    });
    const cycle = cycleRes.rows[0];
    if (!cycle) return reply.code(404).send({ error: "ciclo não encontrado" });
    const res = await db.execute({
      sql: `SELECT c.created_at, c.file_type, c.tool_name, c.model, p.name as project_name,
                   c.attributed_cost, c.confidence, c.web_url
            FROM creations c LEFT JOIN projects p ON p.reference = c.project_reference
            WHERE c.account_id = ? AND c.created_at >= ? AND c.created_at <= ?
            ORDER BY c.created_at`,
      args: [accountId, cycle.start_at as string, (cycle.end_at as string | null) ?? "9999-12-31"],
    });
    const header = "created_at,file_type,tool,model,project,attributed_cost,confidence,web_url";
    const lines = res.rows.map((r) =>
      [r.created_at, r.file_type, r.tool_name, r.model, r.project_name, r.attributed_cost, r.confidence, r.web_url]
        .map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`)
        .join(",")
    );
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="ciclo-${cycleId}.csv"`);
    return [header, ...lines].join("\n");
  });
}

function groupSum(
  rows: Record<string, unknown>[],
  keyFn: (row: Record<string, unknown>) => string
): { key: string; credits: number; count: number }[] {
  const map = new Map<string, { credits: number; count: number }>();
  for (const row of rows) {
    const key = keyFn(row);
    const entry = map.get(key) ?? { credits: 0, count: 0 };
    entry.credits += Number(row.credits ?? row.attributed_cost ?? 0);
    entry.count += 1;
    map.set(key, entry);
  }
  return [...map.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.credits - a.credits);
}

/** Custo de uma geração: o real (creations_cost) ou, sem ele, o rateado/estimado. */
const COST_SQL = "COALESCE(c.attributed_cost, c.estimated_cost, 0)";

export interface TypeSummary {
  type: "image" | "video" | "audio";
  count: number;
  credits: number;
  countPct: number;
  creditsPct: number;
}

/** Quantidade e créditos por tipo (imagem, vídeo, áudio), em números e porcentagem. */
export function summarizeByType(rows: { file_type: unknown; credits: unknown }[]): TypeSummary[] {
  const types = ["image", "video", "audio"] as const;
  const totals = types.map((type) => {
    const ofType = rows.filter((r) => r.file_type === type);
    return { type, count: ofType.length, credits: ofType.reduce((s, r) => s + Number(r.credits ?? 0), 0) };
  });
  const allCount = totals.reduce((s, t) => s + t.count, 0);
  const allCredits = totals.reduce((s, t) => s + t.credits, 0);
  return totals.map((t) => ({
    ...t,
    countPct: allCount > 0 ? (t.count / allCount) * 100 : 0,
    creditsPct: allCredits > 0 ? (t.credits / allCredits) * 100 : 0,
  }));
}
