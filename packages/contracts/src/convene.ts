import * as Schema from "effect/Schema";
import {
  CommandId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  ProviderInteractionMode,
  RuntimeMode,
} from "./providerPolicy.ts";
import { ServerProvider } from "./server.ts";
import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProjectedTurnItemJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2ThreadShellJson,
  OrchestrationV2TurnItemJson,
} from "./orchestrationV2.ts";

const destination = {
  projectId: ProjectId,
  workspaceKey: Schema.NonEmptyString,
};

/** The platform names a reported workspace; it cannot supply an arbitrary cwd. */
export const ConveneNativeRequest = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("OPTIONS"), ...destination }),
  Schema.Struct({ operation: Schema.Literal("LIST"), ...destination }),
  Schema.Struct({
    operation: Schema.Literal("CREATE"),
    ...destination,
    commandId: CommandId,
    threadId: ThreadId,
    title: Schema.NonEmptyString,
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
  }),
  Schema.Struct({
    operation: Schema.Literal("QUERY"),
    ...destination,
    threadId: ThreadId,
    afterPosition: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  }),
  Schema.Struct({
    operation: Schema.Literal("SEND"),
    ...destination,
    commandId: CommandId,
    threadId: ThreadId,
    messageId: MessageId,
    message: Schema.NonEmptyString,
  }),
  Schema.Struct({
    operation: Schema.Literal("RESPOND"),
    ...destination,
    commandId: CommandId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    operation: Schema.Literal("CANCEL"),
    ...destination,
    commandId: CommandId,
    threadId: ThreadId,
    runId: Schema.optional(RunId),
  }),
]);
export type ConveneNativeRequest = typeof ConveneNativeRequest.Type;

export const ConveneNativeResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("options"),
    defaultModelSelection: Schema.NullOr(ModelSelection),
    providers: Schema.Array(Schema.Struct({ provider: ServerProvider, supported: Schema.Boolean })),
  }),
  Schema.Struct({
    type: Schema.Literal("threads"),
    threads: Schema.Array(OrchestrationV2ThreadShellJson),
  }),
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    thread: OrchestrationV2AppThreadJson,
    runs: Schema.Array(OrchestrationV2RunJson),
    requests: Schema.Array(
      Schema.Struct({
        ...OrchestrationV2RuntimeRequestJson.fields,
        item: Schema.NullOr(OrchestrationV2TurnItemJson),
      }),
    ),
    items: Schema.Array(OrchestrationV2ProjectedTurnItemJson),
    sequence: Schema.Number,
    hasMore: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("receipt"),
    threadId: ThreadId,
    accepted: Schema.Boolean,
    sequence: Schema.NullOr(Schema.Number),
    runId: Schema.NullOr(RunId),
  }),
]);
export type ConveneNativeResult = typeof ConveneNativeResult.Type;

const ConveneDataUrl = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === "wss:" ||
            (url.protocol === "ws:" &&
              ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    },
    { expected: "a WSS data URL, or WS on loopback, without credentials, query or fragment" },
  ),
);

export const ConveneDataControl = Schema.Struct({
  TYPE: Schema.Literals(["OPEN_DATA_CHANNEL", "CANCEL_DATA_CHANNEL"]),
  REQUEST_ID: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  CONNECTION_ID: Schema.String.check(Schema.isUUID()),
  KIND: Schema.optional(Schema.Literals(["HTTP", "WS"])),
  REPORT_THRESHOLD_MS: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  DATA_URL: Schema.optional(ConveneDataUrl),
  BIND_TOKEN: Schema.optional(Schema.NonEmptyString),
}).check(
  Schema.makeFilter(
    (control) =>
      control.TYPE === "CANCEL_DATA_CHANNEL"
        ? control.DATA_URL === undefined && control.BIND_TOKEN === undefined
        : (control.DATA_URL === undefined) === (control.BIND_TOKEN === undefined) &&
          (control.DATA_URL === undefined || control.KIND !== undefined),
    { expected: "paired cloud fields and an explicit cloud kind on OPEN only" },
  ),
);
export const ConveneDataResult = Schema.Struct({
  TYPE: Schema.Literal("DATA_CHANNEL_RESULT"),
  REQUEST_ID: Schema.String,
  CONNECTION_ID: Schema.String,
  OUTCOME: Schema.Literals(["complete", "failed", "cancelled"]),
  STAGE: Schema.Literals([
    "token",
    "connect",
    "authenticate",
    "bind",
    "request",
    "upstream",
    "body",
    "close",
    "done",
  ]),
  ELAPSED_MS: Schema.Number,
  ERROR_CODE: Schema.optional(Schema.String),
  TIMINGS_MS: Schema.Struct({
    token_ready: Schema.optional(Schema.Number),
    socket_open: Schema.optional(Schema.Number),
    bind_sent: Schema.optional(Schema.Number),
    request_received: Schema.optional(Schema.Number),
    response_headers: Schema.optional(Schema.Number),
    first_body: Schema.optional(Schema.Number),
    body_done: Schema.optional(Schema.Number),
    socket_closed: Schema.optional(Schema.Number),
  }),
});
export const CONVENE_PEER_LINK_CAPABILITY = "PEER_LINK_V1";
export const CONVENE_SESSION_LEASE_CAPABILITY = "SESSION_LEASE_V1";
export const CONVENE_NO_HEARTBEAT_CAPABILITY = "NO_HEARTBEAT_V1";
export const CONVENE_LONG_SESSION_LEASE_CAPABILITY = "LONG_SESSION_LEASE_V1";

const leaseUuid = Schema.String.check(Schema.isUUID());
export const CONVENE_PREAUTH_CAPABILITY = "PREAUTH_V1";
const publicKey = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Schema.NonEmptyString,
  y: Schema.NonEmptyString,
  d: Schema.optionalKey(Schema.Never),
});
export const ConvenePermit = Schema.Struct({
  kind: Schema.Literal("permit"),
  iss: Schema.NonEmptyString,
  grant_id: leaseUuid,
  owner_user_id: leaseUuid,
  device_id: leaseUuid,
  runner_id: leaseUuid,
  environment_id: Schema.NonEmptyString,
  source_jwk: publicKey,
  target_jwk: publicKey,
  access: Schema.Literals(["DESKTOP", "MOBILE"]),
  relay_url: Schema.NonEmptyString,
  routes: Schema.Array(Schema.Literals(["CLOUD", "P2P"])),
  iat: Schema.Int,
  exp: Schema.Int,
});
export const ConvenePreauth = Schema.Struct({
  permit: Schema.NonEmptyString,
  issuer_jwk: publicKey,
});
export const ConvenePreauthProof = Schema.Struct({
  permit: Schema.NonEmptyString,
  proof: Schema.NonEmptyString,
});
export const ConvenePreauthRegistration = Schema.Struct({
  issuer_jwk: publicKey,
  issuer: Schema.NonEmptyString,
  runner_id: leaseUuid,
  grant_ids: Schema.Array(leaseUuid),
  revision: Schema.Int,
});
export const ConvenePreauthSync = Schema.Struct({
  TYPE: Schema.Literal("PREAUTH_SYNC"),
  CONNECTION_ID: leaseUuid,
  GRANT_IDS: Schema.Array(leaseUuid),
  REVISION: Schema.Int,
});
const leaseFields = {
  LEASE_ID: leaseUuid,
  CONNECTION_ID: leaseUuid,
  REVISION: Schema.Int.check(Schema.isGreaterThan(0)),
};
export const ConveneLeaseControl = Schema.Union([
  Schema.Struct({
    TYPE: Schema.Literal("LEASE_UPSERT"),
    PREAUTH: Schema.optionalKey(ConvenePreauthProof),
    ACCESS: Schema.optionalKey(Schema.Literal("PEER_LINK")),
    SOURCE_RUNNER_ID: Schema.optionalKey(leaseUuid),
    ENVIRONMENT_ID: Schema.optionalKey(Schema.NonEmptyString),
    ...leaseFields,
    REMOTE_SESSION_ID: leaseUuid,
    EXPIRES_AT: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/u),
    ),
  }),
  Schema.Struct({ TYPE: Schema.Literal("LEASE_REVOKE"), ...leaseFields }),
  Schema.Struct({
    ...ConveneDataControl.fields,
    TYPE: Schema.Literal("OPEN_DATA_CHANNEL"),
    KIND: Schema.Literals(["HTTP", "WS"]),
    DATA_URL: ConveneDataUrl,
    BIND_TOKEN: Schema.NonEmptyString,
    LEASE_ID: leaseUuid,
    REMOTE_SESSION_ID: leaseUuid,
  }),
  Schema.Struct({
    TYPE: Schema.Literal("CANCEL_DATA_CHANNEL"),
    REQUEST_ID: ConveneDataControl.fields.REQUEST_ID,
    CONNECTION_ID: leaseUuid,
  }),
]);
export const ConveneHttpOpen = Schema.Struct({
  TYPE: Schema.Literal("HTTP_OPEN"),
  METHOD: Schema.Literals(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
  PATH: Schema.String,
  HEADERS: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  ACCESS: Schema.Literals(["NATIVE", "WEB", "PEER_LINK"]),
});
export const ConveneWsOpen = Schema.Struct({
  TYPE: Schema.Literal("WS_OPEN"),
  PATH: Schema.String,
  PROTOCOL: Schema.NullOr(Schema.String),
  ACCESS: Schema.Literal("WEB"),
});
export const ConveneHttpEnd = Schema.Struct({ TYPE: Schema.Literal("HTTP_END") });

export const ConveneStatus = Schema.Struct({
  platformUrls: Schema.Array(Schema.String),
  phase: Schema.Literals(["unpaired", "connecting", "online", "offline"]),
  baseUrl: Schema.NullOr(Schema.String),
  runnerId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type ConveneStatus = typeof ConveneStatus.Type;
export const ConvenePairing = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.Number,
});
export const ConveneTarget = Schema.Struct({
  target_id: Schema.String,
  native_workspace_key: Schema.String,
  path: Schema.NullOr(Schema.String),
  workspace_display_name: Schema.String,
  branch: Schema.NullOr(Schema.String),
  availability: Schema.Literals(["AVAILABLE", "UNAVAILABLE"]),
});
const ConveneBinding = Schema.Struct({
  binding_id: Schema.String,
  module_id: Schema.String,
  runner_id: Schema.String,
  client_project_id: Schema.String,
  target_id: Schema.NullOr(Schema.String),
  status: Schema.Literals(["ACTIVE", "DISABLED", "REVOKED"]),
});
export const ConveneMcpScope = Schema.Struct({
  module_id: Schema.String,
  permission: Schema.Literals(["READ", "WRITE"]),
});
export const ConveneMcpCapabilities = Schema.Struct({
  code_graph_enabled: Schema.Boolean,
  forge_enabled: Schema.Boolean,
  issue_enabled: Schema.Boolean,
});
const ConveneModuleDetail = Schema.Struct({
  module_id: Schema.String,
  module_name: Schema.String,
  project_id: Schema.String,
  project_name: Schema.String,
  can_write: Schema.Boolean,
});
export const ConveneProjectConfiguration = Schema.Struct({
  runner_id: Schema.String,
  runner_name: Schema.String,
  client_project_id: Schema.String,
  project: Schema.Struct({ native_project_id: Schema.String, display_name: Schema.String }),
  targets: Schema.Array(ConveneTarget),
  bindings: Schema.Array(ConveneBinding),
  mcp_enabled: Schema.Boolean,
  mcp_scope_modules: Schema.Array(ConveneMcpScope),
  mcp_capabilities: ConveneMcpCapabilities,
  mcp_scope_details: Schema.Array(ConveneModuleDetail),
  binding_module_details: Schema.Array(ConveneModuleDetail),
});
export type ConveneProjectConfiguration = typeof ConveneProjectConfiguration.Type;
export const ConveneProjectView = Schema.Struct({
  configuration: Schema.NullOr(ConveneProjectConfiguration),
  fresh: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export const ConveneManageInput = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("pair"), baseUrl: Schema.NonEmptyString }),
  Schema.Struct({ operation: Schema.Literal("change-address"), baseUrl: Schema.NonEmptyString }),
  Schema.Struct({
    operation: Schema.Literal("exchange"),
    baseUrl: Schema.NonEmptyString,
    deviceCode: Schema.NonEmptyString,
  }),
  Schema.Struct({ operation: Schema.Literals(["reconnect", "disconnect", "disconnect-local"]) }),
]);
export const ConveneManageResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("pairing"), pairing: ConvenePairing }),
  Schema.Struct({ type: Schema.Literal("pending") }),
  Schema.Struct({ type: Schema.Literal("status"), status: ConveneStatus }),
]);
export const ConveneProjectMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("save"),
    projectId: ProjectId,
    mcp_enabled: Schema.Boolean,
    mcp_scope_modules: Schema.Array(ConveneMcpScope),
    mcp_capabilities: ConveneMcpCapabilities,
  }),
  Schema.Struct({
    operation: Schema.Literal("bind"),
    projectId: ProjectId,
    module_id: Schema.String,
  }),
  Schema.Struct({
    operation: Schema.Literals(["unbind", "deactivate"]),
    projectId: ProjectId,
    binding_id: Schema.String,
  }),
  Schema.Struct({
    operation: Schema.Literal("select-target"),
    projectId: ProjectId,
    binding_id: Schema.String,
    target_id: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    operation: Schema.Literal("activate"),
    projectId: ProjectId,
    binding_id: Schema.String,
    target_id: Schema.String,
  }),
]);
export type ConveneProjectMutation = typeof ConveneProjectMutation.Type;
export const ConveneProjectOptionsInput = Schema.Struct({
  projectId: Schema.optional(Schema.String),
  page: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  search: Schema.String,
});
export const ConveneProjectOptions = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      display_name: Schema.NullOr(Schema.String),
      path: Schema.String,
      can_write: Schema.optional(Schema.Boolean),
    }),
  ),
  total: Schema.Number,
  truncated: Schema.Boolean,
});
export class ConveneIntegrationError extends Schema.TaggedError<ConveneIntegrationError>()(
  "ConveneIntegrationError",
  {
    operation: Schema.String,
    code: Schema.String,
    status: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Convene ${this.operation} failed (${this.code}).`;
  }
}

export const CONVENE_P2P_CAPABILITY = "P2P_V1";
export const CONVENE_TRICKLE_CAPABILITY = "P2P_TRICKLE_V1";
export const ConveneIceServers = Schema.Array(
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        const match = /^stun:(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:.]+\]):([0-9]{1,5})$/u.exec(value);
        return match !== null && Number(match[1]) > 0 && Number(match[1]) <= 65535;
      },
      { expected: "A STUN host and explicit UDP port" },
    ),
  ),
);
const trickleOffer = {
  TRICKLE: Schema.optionalKey(Schema.Literal(true)),
  CONNECTION_ID: Schema.optionalKey(leaseUuid),
};
const candidateBatch = {
  SESSION_ID: leaseUuid,
  CONNECTION_ID: leaseUuid,
  SEQ: Schema.Int.check(Schema.isGreaterThan(0)),
  END: Schema.Boolean,
};
export const ConvenePeerControl = Schema.Union([
  Schema.Struct({
    TYPE: Schema.Literal("P2P_RENEW"),
    SESSION_ID: leaseUuid,
    PREAUTH: ConvenePreauthProof,
    EXPIRES_AT: Schema.NonEmptyString,
  }),
  Schema.Struct({
    TYPE: Schema.Literal("P2P_OFFER"),
    PREAUTH: Schema.optionalKey(ConvenePreauthProof),
    ACCESS: Schema.optionalKey(Schema.Literal("PEER_LINK")),
    SOURCE_RUNNER_ID: Schema.optionalKey(leaseUuid),
    SESSION_ID: leaseUuid,
    RUNNER_ID: Schema.NonEmptyString,
    ENVIRONMENT_ID: Schema.NonEmptyString,
    SDP: Schema.NonEmptyString,
    EXPIRES_AT: Schema.NonEmptyString,
    ICE_SERVERS: Schema.optional(ConveneIceServers),
    ...trickleOffer,
  }),
  Schema.Struct({
    TYPE: Schema.Literal("P2P_CANDIDATES"),
    ...candidateBatch,
    CANDIDATES: Schema.Array(
      Schema.Struct({ CANDIDATE: Schema.NonEmptyString, MID: Schema.NonEmptyString }),
    ),
  }),
  Schema.Struct({ TYPE: Schema.Literal("P2P_CANCEL"), SESSION_ID: leaseUuid }),
]);
export const ConvenePeerResult = Schema.Union([
  Schema.Struct({
    TYPE: Schema.Literal("P2P_RENEWED"),
    SESSION_ID: leaseUuid,
    TARGET_PROOF: Schema.NonEmptyString,
  }),
  Schema.Struct({
    TYPE: Schema.Literal("P2P_ANSWER"),
    TARGET_PROOF: Schema.optionalKey(Schema.NonEmptyString),
    SESSION_ID: leaseUuid,
    SDP: Schema.NonEmptyString,
    ...trickleOffer,
  }),
  Schema.Struct({
    TYPE: Schema.Literal("P2P_CANDIDATES_ACK"),
    ...candidateBatch,
    ACCEPTED: Schema.Boolean,
  }),
  Schema.Struct({ TYPE: Schema.Literal("P2P_REJECT"), SESSION_ID: leaseUuid }),
]);
