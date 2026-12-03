import { homedir } from "node:os";
import { join } from "node:path";

export type MeerkatEnvironment = "development" | "production";

/** Runtime defaults selected before Backend storage and HTTP resources are initialized. */
export interface MeerkatEnvironmentDefaults {
  /** Active environment used to select production-only security requirements. */
  environment: MeerkatEnvironment;
  dataDirectory: string;
  /**
   * Read-only user Skill library shared with other agent tools, outside Meerkat-owned data.
   *
   * Meerkat never creates or writes this directory; a missing directory yields no Skills.
   */
  sharedSkillsDirectory: string;
  /** Default loopback port: 16767 in development and 16769 in production. */
  backendPort: number;
}

/**
 * Resolves Backend defaults for one supported runtime environment.
 *
 * @param value - Optional `MEERKAT_ENV`; omitted values select production.
 * @param userHome - Absolute user home used to derive the environment data root.
 * @returns The isolated data directory, shared Skill library and default loopback port.
 * @throws When `MEERKAT_ENV` is neither `development` nor `production`.
 */
export function resolveMeerkatEnvironmentDefaults(
  value: string | undefined,
  userHome: string = homedir(),
): MeerkatEnvironmentDefaults {
  const environment = resolveMeerkatEnvironment(value);
  const sharedSkillsDirectory = join(userHome, ".agents", "skills");

  return environment === "development"
    ? {
        environment,
        dataDirectory: join(userHome, ".meerkat-dev"),
        sharedSkillsDirectory,
        backendPort: 16_767,
      }
    : {
        environment,
        dataDirectory: join(userHome, ".meerkat"),
        sharedSkillsDirectory,
        backendPort: 16_769,
      };
}

function resolveMeerkatEnvironment(value: string | undefined): MeerkatEnvironment {
  if (value === undefined || value === "production") {
    return "production";
  }
  if (value === "development") {
    return "development";
  }
  throw new Error("MEERKAT_ENV must be either development or production.");
}
