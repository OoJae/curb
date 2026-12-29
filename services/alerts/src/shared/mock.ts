/** Stands in for web/src/data/mock.ts, which serves the site's demo fixtures. A service has none: always live. */
export const isMock = (): boolean => false;
export const regimeOverride = (): "open" | "shut" | null => null;
export function fixture(_name: string): never {
  throw new Error("no fixtures in this service");
}
