export {
  connect,
  pair,
  type Client,
  type ConnectOptions,
  type PairOptions,
  type Credential,
} from "./client.ts";
export { createConnection, type Connection, type ConnectionState } from "./connection.ts";
export { SdkConnectionError, type RpcMethods, type CallOptions } from "./rpc.ts";
export { CommandId, ProjectId, ThreadId, MessageId, TurnId } from "@t3tools/contracts/baseSchemas";
export { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
export { WS_METHODS } from "@t3tools/contracts/rpc";
export type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
export type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
