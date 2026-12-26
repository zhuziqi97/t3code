import {
  connectionRoutes,
  desktopTxyMode,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";

export function isConveneManagedProviderEnvironment(environment: {
  entry: ConnectionCatalogEntry;
}) {
  return connectionRoutes(environment.entry).some((route) => desktopTxyMode(route) !== undefined);
}
