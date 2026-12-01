export const MODEL_FAMILIES = ["luna", "terra", "sol", "astra"] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

// Used if the provider's catalog is unavailable. These are the current public model aliases.
const DEFAULT_MODEL: Record<ModelFamily, string> = {
  luna: "gpt-6-luna",
  terra: "gpt-6.1-terra",
  sol: "gpt-6.2-sol",
  astra: "gpt-6.2-astra",
};

const MODEL_ID = /^gpt-(\d{1,3})(?:\.(\d{1,3}))?-(luna|terra|sol|astra)$/;

/** Migrate an old pinned alias to its family. Preserve unrelated custom ids at the caller. */
export function modelFamily(value: string): ModelFamily | null {
  const name = MODEL_ID.exec(value)?.[3] ?? value;
  return MODEL_FAMILIES.find((family) => family === name) ?? null;
}

/** Pick the newest version of this family advertised by the provider. */
export function resolveModel(selection: string, catalog: readonly string[] = []): string {
  const family = modelFamily(selection);
  if (!family) return selection;
  let latest: string | null = null;
  let version = -1;
  for (const id of catalog) {
    const match = MODEL_ID.exec(id);
    if (match?.[3] !== family) continue;
    const candidate = Number(match[1]) * 1000 + Number(match[2] ?? 0);
    if (candidate > version) {
      latest = id;
      version = candidate;
    }
  }
  return latest ?? DEFAULT_MODEL[family];
}

/** Old menu messages are still actionable, including the original numeric buttons. */
export function pickFamily(value: string): ModelFamily | null {
  const legacy = ["terra", "sol", "astra"] as const;
  return /^\d$/.test(value) ? (legacy[Number(value)] ?? null) : modelFamily(value);
}
