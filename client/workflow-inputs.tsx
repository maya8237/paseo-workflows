import { View } from "react-native";
import { workflowInputFields, type InputValues } from "../shared/inputs";
import type { Workflow } from "../shared/builder";
import { Field } from "./controls";

export function WorkflowInputs({ workflows, values, edit }: {
  workflows: readonly Workflow[]; values: InputValues; edit: (values: InputValues) => void;
}) {
  return <View style={{ gap: 12 }}>{workflowInputFields(workflows).map(field =>
    <Field key={field.key} label={`${field.name}${field.required ? " (required)" : " (optional)"}`}
      hint={[field.workflowName, field.description].filter(Boolean).join(" · ")}
      value={values[field.key] ?? field.defaultValue ?? ""}
      edit={value => edit({ ...values, [field.key]: value })} />)}</View>;
}
