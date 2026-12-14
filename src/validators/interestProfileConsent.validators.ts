import { z } from "zod";

export const updateInterestProfileConsentSchema = z.object({
  body: z.object({
    enabled: z.boolean()
  }).strict()
});
