import type { BalanceSnapshot, CostEstimate, CreationRecord, FileType, Provider } from "../types.js";
import { callTool } from "./mcpClient.js";
import { baseCostFor } from "../../calc/costTable.js";

interface AccountBalanceResponse {
  credits: { spent: number; available: number; totalPlan: number };
}

interface CreationsSearchResponse {
  items: Record<string, unknown>[];
  pagination?: { total?: number; currentPage?: number; lastPage?: number; perPage?: number };
}

function mapFileType(raw: unknown): FileType {
  if (raw === "video") return "video";
  if (raw === "audio") return "audio";
  return "image";
}

function toCreationRecord(item: Record<string, unknown>): CreationRecord {
  const metadata = (item.metadata as Record<string, unknown>) ?? {};
  const model = item.model as { slug?: string; name?: string } | string | undefined;
  const modelName =
    typeof model === "string" ? model : model?.name ?? model?.slug ?? (metadata.slug as string | undefined);
  const created = new Date(item.createdAt as string);
  return {
    id: item.identifier as string,
    // Normaliza para ISO em UTC ("...Z"), o mesmo formato dos snapshots, para comparar como texto.
    createdAt: isNaN(created.getTime()) ? (item.createdAt as string) : created.toISOString(),
    fileType: mapFileType(item.kind ?? item.fileType ?? metadata.fileType),
    toolName: item.tool as string | undefined,
    model: modelName,
    projectReference: item.projectReference as string | undefined,
    resolution: metadata.resolution as string | undefined,
    durationSeconds: metadata.duration as number | undefined,
    webUrl: item.webUrl as string | undefined,
    // Só o essencial: o item completo (prompt, URLs assinadas, mídias) é grande demais.
    raw: { identifier: item.identifier, tool: item.tool, kind: item.kind, status: item.status, model: item.model },
  };
}

export class MagnificProvider implements Provider {
  readonly id: string;

  constructor(accountId: string) {
    this.id = accountId;
  }

  async getBalance(): Promise<BalanceSnapshot> {
    const res = await callTool<AccountBalanceResponse>(this.id, "account_balance", {});
    return {
      takenAt: new Date().toISOString(),
      spent: res.credits.spent,
      available: res.credits.available,
      totalPlan: res.credits.totalPlan,
    };
  }

  async listCreationsSince(
    sinceIso: string | undefined,
    onPage?: (records: CreationRecord[]) => Promise<void>
  ): Promise<CreationRecord[]> {
    const all: CreationRecord[] = [];
    let page = 1;
    const perPage = 50;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const res = await callTool<CreationsSearchResponse>(this.id, "creations_search", {
        full: true,
        page,
        perPage,
        dateStart: sinceIso,
        orderBy: "created_at",
        orderDirection: "asc",
      });
      const items = res.items ?? [];
      // Uploads de referência e gerações que não terminaram não consomem créditos.
      const generations = items.filter((it) => {
        const tool = String(it.tool ?? "");
        const status = it.status as string | undefined;
        return !tool.startsWith("upload") && (status === undefined || status === "completed");
      });
      const records = generations.map(toCreationRecord);
      // Com onPage, entrega e descarta página a página: o payload completo de milhares
      // de gerações (prompts, mídias) estoura a memória do plano free.
      if (onPage) await onPage(records);
      else all.push(...records);
      // Pagina pelo lastPage informado: a página pode vir com menos itens que perPage
      // (o servidor limita o tamanho com full=true) sem ser a última.
      const lastPage = res.pagination?.lastPage;
      console.log(`[collector] ${this.id}: creations_search página ${page}/${lastPage ?? "?"} (${items.length} itens)`);
      if (items.length === 0 || (lastPage !== undefined ? page >= lastPage : items.length < perPage)) break;
      page++;
      if (page > 1000) break; // guarda-corpo contra loop infinito
    }
    return all;
  }

  async listProjects(): Promise<{ reference: string; name: string }[]> {
    const res = await callTool<{ items: { reference: string; name: string }[] }>(this.id, "folders_list", {});
    return (res.items ?? []).map((f) => ({ reference: f.reference, name: f.name }));
  }

  /** Créditos que cada criação realmente cobrou (líquido de reembolsos), via creations_cost. */
  async getCreationCosts(ids: string[]): Promise<Map<string, number>> {
    const costs = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const res = await callTool<{ items?: { identifier: string; credits: number; status: string }[] }>(
        this.id,
        "creations_cost",
        { creationIdentifiers: chunk }
      );
      for (const it of res.items ?? []) {
        if (it.status === "ok" && typeof it.credits === "number") costs.set(it.identifier, it.credits);
      }
    }
    return costs;
  }

  async estimateCost(creation: CreationRecord): Promise<CostEstimate | undefined> {
    const toolMap: Record<FileType, string> = {
      image: "images_generate",
      video: "video_generate",
      audio: "audio_tts",
    };
    const tool = toolMap[creation.fileType];
    try {
      const args: Record<string, unknown> = { mode: creation.model };
      if (creation.durationSeconds) args.duration = creation.durationSeconds;
      if (creation.resolution) args.resolution = creation.resolution;
      const res = await callTool<{ credits?: number; estimatedCredits?: number }>(this.id, "simulate_cost", {
        tool,
        arguments: args,
      });
      const credits = res.credits ?? res.estimatedCredits;
      if (typeof credits === "number") return { credits, layer: "simulate_cost" };
    } catch {
      // cai para a camada manual abaixo
    }
    const fallback = baseCostFor(creation.fileType, creation.model, creation.toolName);
    return { credits: fallback.credits, layer: fallback.layer };
  }
}
