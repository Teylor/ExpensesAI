import { describe, expect, it } from "vitest";
import { commandEnvelopeSchema } from "../commands/catalog.js";
import { simulateCommandImpact } from "../commands/impact.js";
import { DEFAULT_USER_PREFERENCES } from "../user/preferences.js";
import {
  advanceNextDueLocalDate,
  computeInitialNextDueLocalDate,
  isRecurringRuleDue,
  recurringSchedulesEqual,
  resolveRecurringNextDueOnUpsert,
} from "./schedule.js";

describe("Recurring schedule engine (MultiHora localDate & end-of-month clamping)", () => {
  it("computes initial nextDueLocalDate and advances daily, weekly, monthly (clamping 28/29/30/31), quarterly, and yearly", () => {
    // Daily
    expect(
      computeInitialNextDueLocalDate({ frequency: "daily" }, "2026-11-19"),
    ).toBe("2026-11-19");
    expect(advanceNextDueLocalDate({ frequency: "daily" }, "2026-11-19")).toBe(
      "2026-11-20",
    );

    // Weekly (2026-11-19 is Thursday = ISO day 4; target Monday = 1 -> 2026-11-23)
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "weekly", dayOfWeek: 1 },
        "2026-11-19",
      ),
    ).toBe("2026-11-23");
    expect(
      advanceNextDueLocalDate(
        { frequency: "weekly", dayOfWeek: 1 },
        "2026-11-23",
      ),
    ).toBe("2026-11-30");

    // Monthly with dayOfMonth = 31 (clamping across Jan -> Feb -> Mar -> Apr and leap year 2028)
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 31 },
        "2026-01-15",
      ),
    ).toBe("2026-01-31");
    expect(
      advanceNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 31 },
        "2026-01-31",
      ),
    ).toBe("2026-02-28");
    expect(
      advanceNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 31 },
        "2026-02-28",
      ),
    ).toBe("2026-03-31");
    expect(
      advanceNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 31 },
        "2026-03-31",
      ),
    ).toBe("2026-04-30");
    // Leap year Feb 2028
    expect(
      advanceNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 31 },
        "2028-01-31",
      ),
    ).toBe("2028-02-29");

    // If today is already past dayOfMonth in the current month, initial due date rolls to next month
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "monthly", dayOfMonth: 5 },
        "2026-11-19",
      ),
    ).toBe("2026-12-05");

    // Quarterly (+3 months with clamping)
    expect(
      advanceNextDueLocalDate(
        { frequency: "quarterly", dayOfMonth: 31 },
        "2026-11-30",
      ),
    ).toBe("2027-02-28");

    // Yearly (+12 months with leap-year clamping)
    expect(
      advanceNextDueLocalDate(
        { frequency: "yearly", dayOfMonth: 29 },
        "2028-02-29",
      ),
    ).toBe("2029-02-28");
  });

  it("evaluates isRecurringRuleDue with idempotency per localDate and active flag", () => {
    expect(
      isRecurringRuleDue(
        {
          isActive: true,
          nextDueLocalDate: "2026-11-19",
          lastTriggeredLocalDate: null,
        },
        "2026-11-19",
      ),
    ).toBe(true);

    // Already triggered today -> false
    expect(
      isRecurringRuleDue(
        {
          isActive: true,
          nextDueLocalDate: "2026-11-19",
          lastTriggeredLocalDate: "2026-11-19",
        },
        "2026-11-19",
      ),
    ).toBe(false);

    // Paused -> false
    expect(
      isRecurringRuleDue(
        {
          isActive: false,
          nextDueLocalDate: "2026-11-19",
          lastTriggeredLocalDate: null,
        },
        "2026-11-19",
      ),
    ).toBe(false);

    // Future due date -> false
    expect(
      isRecurringRuleDue(
        {
          isActive: true,
          nextDueLocalDate: "2026-11-25",
          lastTriggeredLocalDate: null,
        },
        "2026-11-19",
      ),
    ).toBe(false);
  });

  it("validates and simulates impact for recurring.delete", () => {
    const cmd = commandEnvelopeSchema.parse({
      commandId: "80000000-0000-4000-8000-000000000001",
      actor: "manual",
      issuedAtUtc: "2026-11-19T22:00:00.000Z",
      type: "recurring.delete",
      payload: {
        ruleId: "80000000-0000-4000-8000-000000000002",
      },
    });

    const impact = simulateCommandImpact(
      { accounts: {} },
      cmd,
      DEFAULT_USER_PREFERENCES,
    );
    expect(impact.commandType).toBe("recurring.delete");
    expect(impact.summary.length).toBeGreaterThan(5);
  });

  it("computes yearly calendar dates with monthOfYear (Seed 20) incl. leap-year clamping", () => {
    // Explicit calendar date "15 March" — today (2026-11-19) is past it -> next year
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "yearly", monthOfYear: 3, dayOfMonth: 15 },
        "2026-11-19",
      ),
    ).toBe("2027-03-15");

    // Calendar date not yet reached this year -> this year
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "yearly", monthOfYear: 12, dayOfMonth: 25 },
        "2026-11-19",
      ),
    ).toBe("2026-12-25");

    // Advance keeps the calendar month, clamping Feb 30 -> Feb 29 (leap) -> Feb 28
    expect(
      advanceNextDueLocalDate(
        { frequency: "yearly", monthOfYear: 2, dayOfMonth: 30 },
        "2027-02-28",
      ),
    ).toBe("2028-02-29");
    expect(
      advanceNextDueLocalDate(
        { frequency: "yearly", monthOfYear: 2, dayOfMonth: 30 },
        "2028-02-29",
      ),
    ).toBe("2029-02-28");

    // monthOfYear without dayOfMonth falls back to the trigger day
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "yearly", monthOfYear: 6 },
        "2026-11-19",
      ),
    ).toBe("2027-06-19");
  });

  it("computes quarterly anchor-month cycles with monthOfYear (Seed 20 follow-up)", () => {
    // Anchor Feb 15 -> cycle Feb/May/Aug/Nov. Today 2026-11-19 is past
    // Nov 15 -> next occurrence is Feb 2027.
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "quarterly", monthOfYear: 2, dayOfMonth: 15 },
        "2026-11-19",
      ),
    ).toBe("2027-02-15");

    // Anchor Mar 15 -> cycle Mar/Jun/Sep/Dec -> Dec 2026 still ahead.
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "quarterly", monthOfYear: 3, dayOfMonth: 15 },
        "2026-11-19",
      ),
    ).toBe("2026-12-15");

    // Anchor Dec 1 -> Dec 2026 ahead of today.
    expect(
      computeInitialNextDueLocalDate(
        { frequency: "quarterly", monthOfYear: 12, dayOfMonth: 1 },
        "2026-11-19",
      ),
    ).toBe("2026-12-01");

    // Advance keeps the +3-month anchor cycle with clamping.
    expect(
      advanceNextDueLocalDate(
        { frequency: "quarterly", monthOfYear: 2, dayOfMonth: 15 },
        "2027-02-15",
      ),
    ).toBe("2027-05-15");
    expect(
      advanceNextDueLocalDate(
        { frequency: "quarterly", monthOfYear: 2, dayOfMonth: 30 },
        "2027-02-28",
      ),
    ).toBe("2027-05-30");
  });

  it("resolveRecurringNextDueOnUpsert keeps nextDue when schedule is unchanged and recomputes when it changes", () => {
    const previous = {
      frequency: "monthly" as const,
      dayOfMonth: 5,
      dayOfWeek: null,
      monthOfYear: null,
    };

    // Same schedule -> preserve the existing nextDueLocalDate
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "monthly", dayOfMonth: 5 },
        previous,
        "2026-12-05",
        "2026-11-19",
      ),
    ).toBe("2026-12-05");

    // Different dayOfMonth -> recompute from today
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "monthly", dayOfMonth: 20 },
        previous,
        "2026-12-05",
        "2026-11-19",
      ),
    ).toBe("2026-11-20");

    // Frequency change -> recompute (weekly Monday from Thursday 2026-11-19)
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "weekly", dayOfWeek: 1 },
        previous,
        "2026-12-05",
        "2026-11-19",
      ),
    ).toBe("2026-11-23");

    // Quarterly anchor month: same schedule -> preserve; changing the
    // anchor month -> recompute (anchor Mar -> Dec 2026).
    const prevQuarterly = {
      frequency: "quarterly" as const,
      dayOfMonth: 15,
      dayOfWeek: null,
      monthOfYear: 2,
    };
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "quarterly", dayOfMonth: 15, monthOfYear: 2 },
        prevQuarterly,
        "2027-02-15",
        "2026-11-19",
      ),
    ).toBe("2027-02-15");
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "quarterly", dayOfMonth: 15, monthOfYear: 3 },
        prevQuarterly,
        "2027-02-15",
        "2026-11-19",
      ),
    ).toBe("2026-12-15");

    // No previous rule (create) -> always compute (day 5 already passed -> Dec 5)
    expect(
      resolveRecurringNextDueOnUpsert(
        { frequency: "monthly", dayOfMonth: 5 },
        null,
        null,
        "2026-11-19",
      ),
    ).toBe("2026-12-05");

    // undefined vs null are treated as equivalent (no meaningful difference)
    expect(
      recurringSchedulesEqual(
        { frequency: "monthly", dayOfMonth: 5 },
        { frequency: "monthly", dayOfMonth: 5, dayOfWeek: null },
      ),
    ).toBe(true);
    expect(
      recurringSchedulesEqual(
        { frequency: "monthly", dayOfMonth: 5 },
        { frequency: "monthly", dayOfMonth: 6 },
      ),
    ).toBe(false);
  });
});
