export type Models = {
  lead: string;
  selector: string;
  triager: string;
  fixer: string;
  watcher: string;
  investigator: string;
};

const DEFAULTS: Models = {
  lead: "anthropic/claude-sonnet-5.5",
  selector: "anthropic/claude-haiku-5.5",
  triager: "anthropic/claude-sonnet-5.5",
  fixer: "anthropic/claude-sonnet-5.5",
  watcher: "anthropic/claude-sonnet-5.5",
  investigator: "anthropic/claude-sonnet-5.5",
};

const ENV_NAMES: Record<keyof Models, string> = {
  lead: "MODEL_LEAD",
  selector: "MODEL_SELECTOR",
  triager: "MODEL_TRIAGER",
  fixer: "MODEL_FIXER",
  watcher: "MODEL_WATCHER",
  investigator: "MODEL_INVESTIGATOR",
};

export function readModels(env: NodeJS.ProcessEnv): Models {
  const pick = (key: keyof Models): string => {
    const raw = env[ENV_NAMES[key]];
    return raw === undefined || raw.trim() === "" ? DEFAULTS[key] : raw.trim();
  };
  return {
    lead: pick("lead"),
    selector: pick("selector"),
    triager: pick("triager"),
    fixer: pick("fixer"),
    watcher: pick("watcher"),
    investigator: pick("investigator"),
  };
}

export const MODELS: Models = readModels(process.env);
