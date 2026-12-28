import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { useIsClientHostEnvironment } from "~/state/clientHostEnvironment";
import { textDirection } from "~/textDirection";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function MachineBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly className?: string;
  readonly machine?: EnvironmentMachineKind;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const local = useIsClientHostEnvironment(props.environmentId);
  const location = local ? gt`This computer` : gt`Remote computer`;
  const description = `${location} · ${props.label}`;
  const icon = (
    <EnvironmentMachineIcon
      aria-hidden
      kind={
        local ? "desktop" : props.machine && props.machine !== "desktop" ? props.machine : "server"
      }
      className={cn(
        "size-3.5 shrink-0",
        local ? "text-success-foreground" : "text-info-foreground",
      )}
    />
  );
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={description}
          className={cn(
            "inline-flex items-center",
            props.compact ? "shrink-0" : "min-w-0 gap-1.5 text-xs text-secondary-label",
            props.className,
          )}
        />
      }
      side="top"
      label={description}
    >
      {icon}
      {!props.compact && (
        <span className="min-w-0 truncate" dir={textDirection(props.label)}>
          {props.label}
        </span>
      )}
    </SharedTooltipTrigger>
  );
}
