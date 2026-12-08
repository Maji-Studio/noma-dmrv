export const oauthGrantKeys = {
  all: ["oauth-grants"] as const,
  list: (organizationId: string) => [...oauthGrantKeys.all, "list", organizationId] as const,
};
