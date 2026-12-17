import { z } from "zod";

export const ProjectResourceSchema = z.object({
  id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  workspace_id: z.string().trim().min(1),
  resource_type: z.string(),
  resource_ref: z.record(z.string(), z.unknown()),
  label: z.string().nullable().default(null),
  position: z.number().default(0),
  created_at: z.string().default(""),
  created_by: z.string().nullable().default(null),
}).loose().superRefine((resource, context) => {
  if (resource.resource_type !== "local_directory") return;
  const ref = resource.resource_ref;
  if (typeof ref.daemon_id !== "string" || !ref.daemon_id.trim() ||
    typeof ref.local_path !== "string" || !ref.local_path.trim()) {
    context.addIssue({
      code: "custom", path: ["resource_ref"],
      message: "A local directory must identify its machine and path",
    });
  }
});

export const ListProjectResourcesResponseSchema = z.object({
  // An absent list is not proof that the project has no execution constraint.
  resources: z.array(ProjectResourceSchema),
  total: z.number().default(0),
}).loose();
