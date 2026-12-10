import { join } from "node:path";

/**
 * How operator messages name a project's settings file: inline code (GitHub would hide a bare
 * `<alias>` as an HTML tag) that says the file is in the config folder, not in the repository.
 */
export const SETTINGS_LABEL = `\`${join("projects", "<alias>", "settings.yaml")}\` in the config folder`;
