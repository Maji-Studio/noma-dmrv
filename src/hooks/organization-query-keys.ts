export const organizationKeys = {
  all: ["organizations"] as const,
  members: () => [...organizationKeys.all, "members"] as const,
  invitations: () => [...organizationKeys.all, "invitations"] as const,
  apiAccess: () => [...organizationKeys.all, "api-access"] as const,
  platformDirectory: () => [...organizationKeys.all, "platform-directory"] as const,
  directory: () => [...organizationKeys.all, "directory"] as const,
  activeProfile: () => [...organizationKeys.all, "active-profile"] as const,
};
