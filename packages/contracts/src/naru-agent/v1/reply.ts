import { z } from "zod";
import { JobReplyRequestSchema } from "./index.js";

/**
 * The person writes in a job's conversation to the orchestrator they chose (AP-D085). This module
 * stays apart from the v1 index and extends its reply schema: code the Host runs imports the
 * index, and its bundled form (what the index exports to other chunks included) must not change,
 * or an upgrade restarts the Host.
 *
 * `to` (optional) is the project whose orchestrator gets the words: the job's own, or another
 * project the job asked whose orchestrator is still there (AP-D077). Naru refuses any other.
 * Without it the words go to the job's own orchestrator unless they name another's name word, as
 * `JobReplyRequestSchema` reads them.
 */
export const JobReplyToRequestSchema = JobReplyRequestSchema.extend({
  to: z.string().uuid().optional(),
});
export type JobReplyToRequest = z.infer<typeof JobReplyToRequestSchema>;
