import {
  type CommandEnvelope,
  commandEnvelopeSchema,
  type SupportedLocale,
} from "@agenticf/domain";
import type { InitProgressReport, MLCEngineInterface } from "@mlc-ai/web-llm";

export const WEBLLM_DEFAULT_MODEL = "Qwen2.5-1.5B-Instruct-q4f16_1-MLC";

export type AiExecutionRoute = "remote" | "webllm" | "local_parser";

export interface AiRoutingContext {
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly hasActiveRemoteConnection: boolean;
  readonly webGpuSupported: boolean;
  readonly isMobile?: boolean;
}

/**
 * Selects the AI execution tier:
 * 1. Remote backend (ChatGPT OAuth / BYOK) when online, authenticated, and configured.
 * 2. Browser WebLLM (WebGPU) by default on desktop when no external connection is active.
 * 3. Deterministic local parser fallback on mobile or when WebGPU is unavailable.
 */
export function selectAiExecutionRoute(
  ctx: AiRoutingContext,
): AiExecutionRoute {
  if (ctx.isOnline && ctx.isAuthenticated && ctx.hasActiveRemoteConnection) {
    return "remote";
  }
  if (ctx.webGpuSupported && !ctx.isMobile) {
    return "webllm";
  }
  return "local_parser";
}

export function isMobileDevice(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined"
    ? (navigator.maxTouchPoints ?? 0)
    : 0,
  coarsePointer = typeof window !== "undefined" &&
  typeof window.matchMedia === "function"
    ? window.matchMedia("(pointer: coarse)").matches
    : false,
): boolean {
  if (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(
      userAgent,
    )
  ) {
    return true;
  }
  return coarsePointer && maxTouchPoints > 0;
}

export function isWebGpuSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    Boolean((navigator as Navigator & { gpu?: unknown }).gpu)
  );
}

export interface WebLlmAccountContext {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly balance: string;
}

export interface WebLlmPromptContext {
  readonly locale: SupportedLocale;
  readonly baseCurrency: string;
  readonly formattedTotalBalance: string;
  readonly accounts: readonly WebLlmAccountContext[];
}

export function buildWebLlmSystemPrompt(ctx: WebLlmPromptContext): string {
  const accountsList =
    ctx.accounts.length > 0
      ? ctx.accounts
          .map(
            (a) =>
              `- id="${a.id}" name="${a.name}" (${a.balance} ${a.currency})`,
          )
          .join("\n")
      : "- (no accounts yet)";

  const langHint = ctx.locale === "es" ? "Spanish" : "English";

  return [
    `You are AgenticF, a personal finance assistant connected to the app's CommandBus. Reply in ${langHint}.`,
    "You ONLY help with personal finance, balances, expenses, incomes, transfers, investments, net worth, and financial questions.",
    'IMPORTANT: When the user asks to create an account, record an income/expense, or transfer money, you CAN and MUST execute it by returning kind="command". Never say you cannot create accounts or record transactions.',
    'IMPORTANT: When the user asks to create an account, record an income/expense, or transfer money, you CAN and MUST execute it by returning kind="command". Never say you cannot create accounts or record transactions.',
    `User base currency: ${ctx.baseCurrency}. Total balance: ${ctx.formattedTotalBalance}.`,
    "User accounts:",
    accountsList,
    "",
    "Respond ONLY with a single valid JSON object (no extra text).",
    "Format 1 (financial answer / question):",
    '{"kind":"answer","replyText":"..."}',
    "Format 2 (record income or expense):",
    '{"kind":"command","replyText":"...","command":{"type":"transaction.record","payload":{"kind":"expense","accountId":"<uuid>","amount":"12.50","currency":"EUR","description":"Coffee"}}}',
    "Format 3 (transfer between two accounts):",
    '{"kind":"command","replyText":"...","command":{"type":"transaction.transfer","payload":{"fromAccountId":"<uuid>","toAccountId":"<uuid>","amount":"100","currency":"EUR","description":"Transfer"}}}',
    'Format 4 (create account — accountType MUST be one of "bank", "savings", "credit", "cash"):',
    '{"kind":"command","replyText":"...","command":{"type":"account.create","payload":{"name":"Trade Republic","accountType":"bank","currency":"EUR","initialBalance":"1000"}}}',
    'Always use 3-letter ISO currency codes (e.g. "EUR", "USD", never "€") and plain decimal strings for amount/initialBalance (e.g. "15.00").',
  ].join("\n");
}

export interface WebLlmParseDefaults {
  readonly commandId: string;
  readonly nowIso: string;
  readonly defaultAccountId?: string;
  readonly defaultCurrency: string;
}

export interface WebLlmParsedOutput {
  readonly replyText: string;
  readonly proposedCommand?: CommandEnvelope;
}

function extractJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  return candidate.slice(start, end + 1);
}

function normalizeCurrency(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "€") return "EUR";
  if (trimmed === "$") return "USD";
  if (trimmed === "£") return "GBP";
  const upper = trimmed.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return fallback;
}

function normalizeDecimalString(value: unknown): unknown {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string") {
    const cleaned = value
      .trim()
      .replace(/[€$£\s]/g, "")
      .replace(",", ".");
    if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
      return cleaned;
    }
  }
  return value;
}

function normalizeAccountType(
  value: unknown,
): "bank" | "cash" | "savings" | "credit" {
  if (
    value === "bank" ||
    value === "cash" ||
    value === "savings" ||
    value === "credit"
  ) {
    return value;
  }
  if (typeof value === "string" && value.toLowerCase().includes("saving")) {
    return "savings";
  }
  return "bank";
}

function isValidUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

/**
 * Parses and validates JSON output from the local WebLLM model against `commandEnvelopeSchema`.
 * Injects deterministic metadata (`commandId`, `actor: "agent"`, `issuedAtUtc`) and safe defaults.
 */
export function parseWebLlmResponse(
  rawText: string,
  defaults: WebLlmParseDefaults,
): WebLlmParsedOutput | null {
  const jsonSlice = extractJsonObject(rawText);
  if (!jsonSlice) return null;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonSlice);
  } catch {
    return null;
  }

  if (typeof parsedJson !== "object" || parsedJson === null) {
    return null;
  }

  const obj = parsedJson as Record<string, unknown>;
  const replyText =
    typeof obj.replyText === "string" && obj.replyText.trim().length > 0
      ? obj.replyText.trim()
      : null;

  const rawCommandCandidate =
    typeof obj.command === "object" && obj.command !== null
      ? (obj.command as Record<string, unknown>)
      : typeof obj.type === "string" && typeof obj.payload === "object"
        ? obj
        : null;

  if (rawCommandCandidate) {
    const rawCmd = rawCommandCandidate;
    const rawPayload =
      typeof rawCmd.payload === "object" && rawCmd.payload !== null
        ? { ...(rawCmd.payload as Record<string, unknown>) }
        : Object.fromEntries(
            Object.entries(rawCmd).filter(([key]) => key !== "type"),
          );

    if (rawCmd.type === "transaction.record") {
      if (!isValidUuid(rawPayload.accountId) && defaults.defaultAccountId) {
        rawPayload.accountId = defaults.defaultAccountId;
      }
      rawPayload.currency = normalizeCurrency(
        rawPayload.currency,
        defaults.defaultCurrency,
      );
      rawPayload.amount = normalizeDecimalString(rawPayload.amount);
      rawPayload.source = "agent";
    } else if (rawCmd.type === "transaction.transfer") {
      rawPayload.currency = normalizeCurrency(
        rawPayload.currency,
        defaults.defaultCurrency,
      );
      rawPayload.amount = normalizeDecimalString(rawPayload.amount);
    } else if (rawCmd.type === "account.create") {
      rawPayload.accountType = normalizeAccountType(
        rawPayload.accountType ?? rawPayload.type,
      );
      rawPayload.currency = normalizeCurrency(
        rawPayload.currency,
        defaults.defaultCurrency,
      );
      const rawBalance =
        rawPayload.initialBalance ?? rawPayload.balance ?? rawPayload.amount;
      if (rawBalance !== undefined) {
        rawPayload.initialBalance = normalizeDecimalString(rawBalance);
      }
    }

    const envelopeCandidate = {
      commandId: defaults.commandId,
      actor: "agent" as const,
      issuedAtUtc: defaults.nowIso,
      type: rawCmd.type,
      payload: rawPayload,
    };

    const validated = commandEnvelopeSchema.safeParse(envelopeCandidate);
    if (validated.success) {
      return {
        replyText: replyText ?? "OK",
        proposedCommand: validated.data,
      };
    }
  }

  if (replyText) {
    return { replyText };
  }

  return null;
}

export type WebLlmStatus = "idle" | "loading" | "ready" | "error";

export interface WebLlmProgress {
  readonly progress: number;
  readonly text: string;
}

export class BrowserWebLlmClient {
  private engine: MLCEngineInterface | null = null;
  private worker: Worker | null = null;
  private initPromise: Promise<void> | null = null;
  private status: WebLlmStatus = "idle";

  getStatus(): WebLlmStatus {
    return this.status;
  }

  async init(onProgress?: (report: WebLlmProgress) => void): Promise<void> {
    if (this.engine && this.status === "ready") {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    if (!isWebGpuSupported()) {
      this.status = "error";
      throw new Error("WebGPU is not supported in this browser.");
    }

    this.status = "loading";
    this.initPromise = (async () => {
      try {
        const { CreateWebWorkerMLCEngine } = await import("@mlc-ai/web-llm");
        const worker = new Worker(
          new URL("./webllm.worker.ts", import.meta.url),
          { type: "module" },
        );
        this.worker = worker;
        const engine = await CreateWebWorkerMLCEngine(
          worker,
          WEBLLM_DEFAULT_MODEL,
          {
            initProgressCallback: (report: InitProgressReport) => {
              onProgress?.({
                progress: report.progress,
                text: report.text,
              });
            },
          },
        );
        this.engine = engine;
        this.status = "ready";
      } catch (err) {
        this.status = "error";
        this.worker?.terminate();
        this.worker = null;
        this.engine = null;
        throw err;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  async chat(
    prompt: string,
    context: WebLlmPromptContext,
    defaults: WebLlmParseDefaults,
  ): Promise<WebLlmParsedOutput | null> {
    if (!this.engine) {
      throw new Error("WebLLM engine is not initialized.");
    }

    const completion = await this.engine.chat.completions.create({
      messages: [
        { role: "system", content: buildWebLlmSystemPrompt(context) },
        { role: "user", content: prompt },
      ],
      temperature: 0.1,
      max_tokens: 350,
    });

    const content = completion.choices[0]?.message?.content ?? "";
    const parsed = parseWebLlmResponse(content, defaults);
    if (parsed) {
      return parsed;
    }
    if (content.trim().length > 0) {
      return { replyText: content.trim() };
    }
    return null;
  }

  async unload(): Promise<void> {
    if (this.engine) {
      await this.engine.unload();
      this.engine = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.status = "idle";
  }
}

export const browserWebLlm = new BrowserWebLlmClient();
