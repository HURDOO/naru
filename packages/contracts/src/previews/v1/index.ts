import { z } from "zod";
import { OpenPreviewResponseSchema } from "../../index.js";

/**
 * A leased preview slot (AP-D054) and whether its server keeps itself out of frames (AP-D085).
 * This module stays apart from the root index and extends its schema: code the Host runs imports
 * the index, and its bundled form (what the index exports to other chunks included) must not
 * change, or an upgrade restarts the Host.
 *
 * `framing: "refused"`: the server's own Content-Security-Policy `frame-ancestors` keeps it out of
 * any frame here, so the page shows why and opens the same slot in a new tab instead. Absent when
 * Naru saw nothing that refuses it, or could not look.
 */
export const OpenPreviewResultSchema = OpenPreviewResponseSchema.extend({
  framing: z.literal("refused").optional(),
});
export type OpenPreviewResult = z.infer<typeof OpenPreviewResultSchema>;
