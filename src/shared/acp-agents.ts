export const managedAcpProviders = {
  qoder: "qoder-acp"
} as const;

export type ThirdPartyAgentId = keyof typeof managedAcpProviders;

export const managedAcpProviderIds: ReadonlySet<string> = new Set(Object.values(managedAcpProviders));
