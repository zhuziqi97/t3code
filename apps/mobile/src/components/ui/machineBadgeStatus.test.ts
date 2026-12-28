import { mSource } from "gt-react-native";
import { expect, it } from "vite-plus/test";

import { machineBadgeStatus } from "./machineBadgeStatus";

it.each([
  ["connected", true, "connected", "Connected"],
  ["offline", true, "offline", "Offline"],
  ["reconnecting", true, "reconnecting", "Reconnecting..."],
  ["connected", false, "available", "Off"],
  ["unsupported", false, "unsupported", "Client not supported"],
] as const)(
  "keeps the computer name and reports %s when enabled=%s",
  (phase, enabled, state, title) => {
    const label = "Studio workstation";
    expect(
      machineBadgeStatus(
        {
          entry: { enabled, target: { label } },
          connection: { phase, error: null, traceId: null },
        },
        mSource,
      ),
    ).toEqual({ label, state, accessibilityLabel: `${label}, ${title}` });
  },
);

it("does not claim a connection for a missing computer", () => {
  expect(machineBadgeStatus(null, mSource)).toEqual({
    label: "Unknown computer",
    accessibilityLabel: "Unknown computer, Status unknown",
    state: "available",
  });
});

it("does not read transport details or approval codes from the failure", () => {
  const result = machineBadgeStatus(
    {
      entry: { enabled: true, target: { label: "Studio" } },
      connection: {
        phase: "reconnecting",
        awaitingApproval: true,
        error: "Approval code: 1234",
        traceId: null,
      },
    },
    mSource,
  );
  expect(result.accessibilityLabel).toBe("Studio, Waiting for approval");
});
