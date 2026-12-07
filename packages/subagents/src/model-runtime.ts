import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** A runtime whose auth and model files live in `dir` and that never uses the network. */
export function createIsolatedModelRuntime(dir: string): Promise<ModelRuntime> {
  return ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(dir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
}

/**
 * The one runtime a real Argonyx process shares across agent sessions. Provider credentials and
 * the model catalog come from Pi's standard files (`auth.json`, `models.json`, and
 * `models-store.json` in Pi's agent directory, `PI_CODING_AGENT_DIR` or `~/.pi/agent`) and from
 * nothing else on the machine: this constructor reads no Pi extension, skill, prompt, context,
 * or settings file, and it never uses the network. Credential values are held by Pi and never
 * read, logged, or stored by Argonyx.
 */
export function createStandardModelRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({ allowModelNetwork: false });
}
