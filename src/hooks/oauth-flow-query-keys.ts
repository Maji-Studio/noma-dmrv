export const oauthFlowKeys = {
  all: ["oauth-flow"] as const,
  organizations: (oauthQuery: string) => [...oauthFlowKeys.all, "organizations", oauthQuery] as const,
  consent: (oauthQuery: string) => [...oauthFlowKeys.all, "consent", oauthQuery] as const,
};
