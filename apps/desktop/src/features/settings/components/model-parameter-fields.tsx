import type {
  ModelParameterProperty,
  ModelParameterSchema,
  ModelParameterValues,
  ModelParameterValue,
} from "@meerkat/protocol";
import { t } from "@/lib/i18n";

const fieldClassName =
  "h-9 w-full rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60";
const parameterPrefix = "parameter:";

interface ModelParameterFieldsProps {
  readonly schema: ModelParameterSchema;
  readonly values: ModelParameterValues;
  readonly disabled: boolean;
}

/**
 * Renders the supported JSON Schema subset as native form controls.
 *
 * @param props - Trusted schema, initial values and disabled state.
 * @returns Parameter controls, or null when the schema has no visible properties.
 */
export function ModelParameterFields({ schema, values, disabled }: ModelParameterFieldsProps) {
  const properties = Object.entries(schema.properties);
  if (properties.length === 0) return null;

  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-sm">{t("模型参数")}</legend>
      {properties.map(([name, property]) => (
        <ParameterField
          key={name}
          name={name}
          property={property}
          value={values[name] ?? property.default}
          disabled={disabled}
        />
      ))}
    </fieldset>
  );
}

/**
 * Reads dynamic parameter controls back into scalar request values.
 *
 * @param formData - Submitted model form data.
 * @param schema - Schema that determines each control's scalar conversion.
 * @returns Parameter values for Backend validation; empty controls are omitted.
 */
export function readModelParameterValues(
  formData: FormData,
  schema: ModelParameterSchema,
): ModelParameterValues {
  const values: ModelParameterValues = {};
  for (const [name, property] of Object.entries(schema.properties)) {
    const entries = formData.getAll(`${parameterPrefix}${name}`);
    const raw = String(entries.at(-1) ?? "");
    if (!raw && property.type !== "boolean") continue;
    values[name] = parseParameterValue(raw, property);
  }
  return values;
}

function ParameterField({
  name,
  property,
  value,
  disabled,
}: {
  readonly name: string;
  readonly property: ModelParameterProperty;
  readonly value: ModelParameterValue | undefined;
  readonly disabled: boolean;
}) {
  const fieldName = `${parameterPrefix}${name}`;
  if (property.type === "boolean") {
    return (
      <label className="flex items-start gap-2 text-sm" title={property.description}>
        <input type="hidden" name={fieldName} value="false" />
        <input
          name={fieldName}
          type="checkbox"
          value="true"
          disabled={disabled}
          defaultChecked={value === true}
          className="mt-0.5 size-4"
        />
        <span>{property.title}</span>
      </label>
    );
  }

  return (
    <label className="grid gap-1.5 text-sm" title={property.description}>
      <span>{property.title}</span>
      {property.enum ? (
        <select
          name={fieldName}
          disabled={disabled}
          defaultValue={value === undefined ? "" : JSON.stringify(value)}
          className={fieldClassName}
        >
          <option value="">{t("默认")}</option>
          {property.enum.map((option) => (
            <option key={JSON.stringify(option)} value={JSON.stringify(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      ) : (
        <input
          name={fieldName}
          type={property.type === "string" ? "text" : "number"}
          min={property.minimum}
          max={property.maximum}
          step={property.type === "integer" ? 1 : "any"}
          disabled={disabled}
          defaultValue={value === undefined ? "" : String(value)}
          className={fieldClassName}
        />
      )}
    </label>
  );
}

function parseParameterValue(raw: string, property: ModelParameterProperty): ModelParameterValue {
  if (property.enum) return JSON.parse(raw) as ModelParameterValue;
  if (property.type === "boolean") return raw === "true";
  if (property.type === "number" || property.type === "integer") return Number(raw);
  return raw;
}
