import { describe, expect, it } from "vitest";
import {
  buildWebLlmSystemPrompt,
  isMobileDevice,
  parseWebLlmResponse,
  selectAiExecutionRoute,
  WEBLLM_DEFAULT_MODEL,
} from "./webllm.js";

describe("selectAiExecutionRoute", () => {
  it("selects remote when online, authenticated, and an active remote connection exists", () => {
    expect(
      selectAiExecutionRoute({
        isOnline: true,
        isAuthenticated: true,
        hasActiveRemoteConnection: true,
        webGpuSupported: true,
      }),
    ).toBe("remote");
  });

  it("defaults to webllm when no active remote connection is configured and WebGPU is supported", () => {
    expect(
      selectAiExecutionRoute({
        isOnline: true,
        isAuthenticated: true,
        hasActiveRemoteConnection: false,
        webGpuSupported: true,
      }),
    ).toBe("webllm");
  });

  it("uses webllm offline when WebGPU is supported", () => {
    expect(
      selectAiExecutionRoute({
        isOnline: false,
        isAuthenticated: true,
        hasActiveRemoteConnection: true,
        webGpuSupported: true,
      }),
    ).toBe("webllm");
  });

  it("falls back to local_parser when WebGPU is unsupported and no remote connection is active", () => {
    expect(
      selectAiExecutionRoute({
        isOnline: true,
        isAuthenticated: true,
        hasActiveRemoteConnection: false,
        webGpuSupported: false,
      }),
    ).toBe("local_parser");
  });

  it("forces local_parser on mobile devices even when WebGPU is supported", () => {
    expect(
      selectAiExecutionRoute({
        isOnline: true,
        isAuthenticated: true,
        hasActiveRemoteConnection: false,
        webGpuSupported: true,
        isMobile: true,
      }),
    ).toBe("local_parser");
  });
});

describe("isMobileDevice", () => {
  it("detects Android and iPhone user agents as mobile", () => {
    expect(
      isMobileDevice(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36",
        5,
        true,
      ),
    ).toBe(true);
    expect(
      isMobileDevice(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
        5,
        true,
      ),
    ).toBe(true);
  });

  it("returns false for desktop user agents", () => {
    expect(
      isMobileDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        0,
        false,
      ),
    ).toBe(false);
  });
});

describe("WEBLLM_DEFAULT_MODEL", () => {
  it("uses Qwen2.5-1.5B-Instruct-q4f16_1-MLC", () => {
    expect(WEBLLM_DEFAULT_MODEL).toBe("Qwen2.5-1.5B-Instruct-q4f16_1-MLC");
  });
});

describe("buildWebLlmSystemPrompt", () => {
  it("includes accounts, base currency, and JSON instructions", () => {
    const prompt = buildWebLlmSystemPrompt({
      locale: "es",
      baseCurrency: "EUR",
      formattedTotalBalance: "1.250,00 €",
      accounts: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Banco",
          currency: "EUR",
          balance: "1250.00",
        },
      ],
    });
    expect(prompt).toContain("Spanish");
    expect(prompt).toContain("1.250,00 €");
    expect(prompt).toContain("11111111-1111-4111-8111-111111111111");
    expect(prompt).toContain("transaction.record");
  });
});

describe("parseWebLlmResponse", () => {
  const defaults = {
    commandId: "22222222-2222-4222-8222-222222222222",
    nowIso: "2026-12-16T12:00:00.000Z",
    defaultAccountId: "11111111-1111-4111-8111-111111111111",
    defaultCurrency: "EUR",
  };

  it("parses a plain answer JSON", () => {
    const out = parseWebLlmResponse(
      '{"kind":"answer","replyText":"Tu saldo actual es 1.250,00 €."}',
      defaults,
    );
    expect(out).toEqual({
      replyText: "Tu saldo actual es 1.250,00 €.",
    });
  });

  it("parses a transaction.record command inside markdown code fences and injects defaults", () => {
    const raw = [
      "```json",
      JSON.stringify({
        kind: "command",
        replyText: "Registrar gasto de 4,50 € en café",
        command: {
          type: "transaction.record",
          payload: {
            kind: "expense",
            amount: 4.5,
            description: "Café",
          },
        },
      }),
      "```",
    ].join("\n");

    const out = parseWebLlmResponse(raw, defaults);
    expect(out?.replyText).toBe("Registrar gasto de 4,50 € en café");
    expect(out?.proposedCommand).toMatchObject({
      commandId: defaults.commandId,
      actor: "agent",
      issuedAtUtc: defaults.nowIso,
      type: "transaction.record",
      payload: {
        kind: "expense",
        accountId: defaults.defaultAccountId,
        amount: "4.5",
        currency: "EUR",
        description: "Café",
        source: "agent",
      },
    });
  });

  it("normalizes account.create with symbol currency, numeric string, and non-standard accountType", () => {
    const raw = JSON.stringify({
      kind: "command",
      replyText: "Create Trade Republic account with 1000 EUR",
      command: {
        type: "account.create",
        payload: {
          name: "Trade Republic",
          accountType: "investment",
          currency: "€",
          initialBalance: "1000€",
        },
      },
    });
    const out = parseWebLlmResponse(raw, defaults);
    expect(out?.proposedCommand).toMatchObject({
      type: "account.create",
      payload: {
        name: "Trade Republic",
        accountType: "bank",
        currency: "EUR",
        initialBalance: "1000",
      },
    });
  });

  it("normalizes account.create with flat command fields, balance alias, and Spanish accountType", () => {
    const raw = JSON.stringify({
      kind: "command",
      replyText: "Cuenta Trade Republic creada con 1000 EUR",
      command: {
        type: "account.create",
        name: "Trade Republic",
        accountType: "banco",
        currency: "EUR",
        balance: 1000,
      },
    });
    const out = parseWebLlmResponse(raw, defaults);
    expect(out?.proposedCommand).toMatchObject({
      type: "account.create",
      payload: {
        name: "Trade Republic",
        accountType: "bank",
        currency: "EUR",
        initialBalance: "1000",
      },
    });
  });

  it("degrades invalid command payload to answer if replyText is present", () => {
    const raw = JSON.stringify({
      kind: "command",
      replyText: "No pude determinar el importe.",
      command: {
        type: "transaction.record",
        payload: {
          kind: "expense",
          amount: "-10",
          description: "Invalid",
        },
      },
    });
    const out = parseWebLlmResponse(raw, defaults);
    expect(out).toEqual({ replyText: "No pude determinar el importe." });
  });

  it("returns null for non-JSON output", () => {
    expect(parseWebLlmResponse("hello world", defaults)).toBeNull();
  });
});
