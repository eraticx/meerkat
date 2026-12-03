import type { Skill as PiSkill } from "@earendil-works/pi-coding-agent";

import type { SkillDescriptor } from "../../skill/service.js";
import { toPiSkill } from "../../skill/service.js";

interface SessionSkillResourceOptions {
  readonly noSkills: true;
  readonly skillsOverride: () => { skills: PiSkill[]; diagnostics: [] };
}

/**
 * Creates Pi resource options backed by Meerkat's effective Skill metadata snapshot.
 *
 * Pi keeps every entry for explicit `/skill:name` expansion. Automatic model invocation is
 * disabled there because Meerkat publishes the filtered catalog through `read_skill`.
 *
 * @param descriptors - Effective Skill descriptors discovered for the Session workspace.
 * @returns Resource loader options that skip native discovery and install the supplied catalog.
 */
export function createSessionSkillResourceOptions(
  descriptors: readonly SkillDescriptor[],
): SessionSkillResourceOptions {
  return {
    noSkills: true,
    skillsOverride: () => ({
      skills: descriptors.map((descriptor) => ({
        ...toPiSkill(descriptor),
        disableModelInvocation: true,
      })),
      diagnostics: [],
    }),
  };
}
