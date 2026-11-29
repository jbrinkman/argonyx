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
