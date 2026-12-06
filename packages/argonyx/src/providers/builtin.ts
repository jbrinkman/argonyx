import { fileModule } from "./file/module.js";
import { githubModule } from "./github/module.js";
import { localModule } from "./local/module.js";
import { registeredProviderKinds, registerProvider } from "./registry.js";

export { fileModule, githubModule, localModule };

/** Registers the MVP providers that are not yet registered. Safe to call more than once. */
export function registerBuiltinProviders(): void {
  const known = new Set(registeredProviderKinds());
  for (const module of [fileModule, githubModule, localModule]) {
    if (!known.has(module.kind)) registerProvider(module);
  }
}
