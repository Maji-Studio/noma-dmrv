export const onboardingKeys = {
  all: ["onboarding"] as const,
  statuses: () => [...onboardingKeys.all, "status"] as const,
  facilityStatuses: (facilityId: string) =>
    [...onboardingKeys.statuses(), facilityId] as const,
  status: (facilityId: string | null, organizationId: string | null) =>
    [...onboardingKeys.statuses(), facilityId, organizationId] as const,
};
