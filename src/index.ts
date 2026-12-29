export {
  MantisBase,
  BaseAuthStore,
  LocalAuthStore,
  AsyncAuthStore,
  ClientResponseError,
  tokenExpiresSoon,
  AuthService,
  AdminService,
  EntityService,
  SchemaService,
  FileService,
  RealtimeService,
  SettingsService,
  SysService,
} from "./client.js";
export type { ClientOptions, FetchLike } from "./client.js";
export { encodeWs, decodeWs, wsUrl } from "./ws.js";
export type { WsFactory, WsLike, WsHandler } from "./ws.js";
export { parseSseChunk, takeSseFrames } from "./sse.js";
export type { SseFrame } from "./sse.js";
export type { AuthRecord, AuthChange } from "./auth-store.js";
export type {
  ApiEnvelope,
  EntityRecord,
  EntityListPage,
  ListOptions,
  AuthTokenPayload,
  HealthResponse,
  ListApiKeysOptions,
  ChannelMode,
  RealtimeChannel,
  RuleCheckField,
  RuleCheckOptions,
  RuleDiagnostic,
  RuleCatalogEntry,
  RuleCheckResult,
  SendOptions,
} from "./types.js";
export { MantisBase as default } from "./client.js";
