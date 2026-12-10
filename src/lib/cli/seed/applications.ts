import { createApplicationFn, getApplicationDeliveryOptionsFn } from "@/fn/applications";
import { applicationOperationInput } from "@/lib/application-operation-input";
import { roundKg } from "@/lib/calculations/mass-dry";
import { applicationFormSchema } from "@/schemas/applications";
import { recordApplicationInput } from "@/schemas/application-input";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import { APPLICATION, CUSTOMER } from "./constants";

export async function seedApplications(facilityId: string, deliveryId: string, counts: SeedCounts) {
  const options = await unwrap("load application delivery options", getApplicationDeliveryOptionsFn(facilityId));
  const delivery = options.find((option) => option.deliveryId === deliveryId && option.status === "delivered");
  if (!delivery || delivery.deliveredWetMassKg == null) {
    throw new SeedError("create coffee farm application: the seeded delivery has no delivered wet mass available");
  }
  const form = applicationFormSchema.parse({
    applicationDate: APPLICATION.date,
    deliveryLineId: delivery.id,
    biocharAppliedKg: roundKg(delivery.deliveredWetMassKg - delivery.alreadyAppliedWetKg),
    fieldSizeHa: APPLICATION.fieldSizeHa,
    fieldIdentifier: APPLICATION.fieldIdentifier,
    cropType: CUSTOMER.cropType,
    gpsLatitude: delivery.destinationGpsLatitude,
    gpsLongitude: delivery.destinationGpsLongitude,
    applicationMethodType: APPLICATION.applicationMethodType,
    evidenceMethod: "location",
    soilTemperatureSource: APPLICATION.soilTemperatureSource,
    soilTemperatureC: APPLICATION.soilTemperatureC,
  });
  await unwrap("create coffee farm application", createApplicationFn(recordApplicationInput.parse(applicationOperationInput(form))));
  counts.add("applications");
}
