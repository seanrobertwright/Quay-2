import { z } from "zod";
import { createComponentImplementation } from "@a2ui/react";
import { DataBindingSchema } from "@a2ui/web_core/v1_0";
import { StepList } from "../../../parts/StepList.tsx";
import { STEP_STATES, stepsIn } from "../../../parts/steps.ts";

/** Explicit schema bounds mitigating GHSA-mrhx-c7xc-m3w5 while zod 3 is required by @a2ui/web_core. */
const MAX_STEPS = 200;
const MAX_STEP_LABEL_LENGTH = 500;
const MAX_STEP_NOTE_LENGTH = 2000;

const StepSchema = z
  .object({
    label: z.string().max(MAX_STEP_LABEL_LENGTH),
    state: z.enum(STEP_STATES),
    note: z.string().max(MAX_STEP_NOTE_LENGTH).describe("A second line under the label.").optional(),
  })
  .strict();

/** Quay's own component: a run's steps. */
const StepsApi = {
  name: "Steps",
  schema: z.object({ steps: z.union([z.array(StepSchema).max(MAX_STEPS), DataBindingSchema]).describe("The steps in order, or a binding to them.") }).strict(),
};

/** A run's steps, each with its state. What a binding holds that is no step is left out. */
export const Steps = createComponentImplementation(StepsApi, ({ props, accessibilityRef }) => <StepList ref={accessibilityRef} steps={stepsIn(props.steps)} />);
