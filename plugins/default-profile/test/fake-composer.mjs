// Test doubles shared by the suites.

export const agent = (overrides = {}) => ({
  provider: "provider-a",
  model: "model-1",
  mode: "default",
  thinking: "medium",
  options: {},
  ...overrides,
});

/** Silences expected warnings from applyProfileToComposer. */
export async function quiet(fn) {
  const original = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = original;
  }
}

/** A promise with its resolver exposed, for holding a setter mid-await. */
export function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * In-memory composer that records setter calls. Each setter updates state first, then awaits
 * `hooks[name]` if present, like a host that commits state before the promise settles.
 * `providerDefaults` are filled into options on a provider switch or a null removal.
 * `reset` is what a provider switch leaves in model, mode and thinking (null by default).
 */
export function fakeComposer(initial = agent(), hooks = {}, providerDefaults = {}, reset = {}) {
  const calls = [];
  const composer = {
    agent: { ...initial, options: { ...initial.options } },
    async setProvider(provider) {
      calls.push(["setProvider", provider]);
      composer.agent = {
        provider,
        model: null,
        mode: null,
        thinking: null,
        ...reset,
        options: { ...providerDefaults },
      };
      if (hooks.setProvider) await hooks.setProvider(provider, composer);
    },
    async setModel(model) {
      calls.push(["setModel", model]);
      composer.agent = { ...composer.agent, model };
      if (hooks.setModel) await hooks.setModel(model, composer);
    },
    async setMode(mode) {
      calls.push(["setMode", mode]);
      composer.agent = { ...composer.agent, mode };
      if (hooks.setMode) await hooks.setMode(mode, composer);
    },
    async setThinking(thinking) {
      calls.push(["setThinking", thinking]);
      composer.agent = { ...composer.agent, thinking };
      if (hooks.setThinking) await hooks.setThinking(thinking, composer);
    },
    async setOptions(patch) {
      calls.push(["setOptions", patch]);
      const options = { ...composer.agent.options };
      for (const [key, value] of Object.entries(patch)) {
        if (value !== null) options[key] = value;
        else if (key in providerDefaults) options[key] = providerDefaults[key];
        else delete options[key];
      }
      composer.agent = { ...composer.agent, options };
      if (hooks.setOptions) await hooks.setOptions(patch, composer);
    },
  };
  return { composer, calls };
}

/** Edits the composer the way a built-in control would, outside the plugin. */
export function userEdit(composer, patch) {
  composer.agent = { ...composer.agent, ...patch };
}
