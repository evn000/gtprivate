import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { logger } from "../utils/logger";

export interface GazetteConfig {
  title: string;
  project: string;
  welcome: string;
  tagline: string;
  sectionTitle: string;
  updates: string[];
  footer: string;
}

const DEFAULT_GAZETTE: GazetteConfig = {
  title: "The OBMM Gazette",
  project: "Project OBMM kanzi",
  welcome: "Welcome to the OBMM project!",
  tagline: "A new community, a new beginning.",
  sectionTitle: "What's happening?",
  updates: [
    "Just fixed the broken Wings and Capes, as you were not able to double jump.",
    "New features are coming soon.",
    "Stay tuned for future announcements.",
  ],
  footer: "Have fun and enjoy your stay!",
};

let gazette: GazetteConfig = DEFAULT_GAZETTE;

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  return value.replace(/[|\r\n\x00-\x1f]/g, " ").slice(0, 240);
}

/** Loads editable Gazette text from configs/news.json, creating defaults if absent. */
export async function loadGazetteConfig(): Promise<void> {
  const configPath = join(process.cwd(), "configs", "news.json");
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("news config must be a JSON object");
    const value = parsed as Partial<GazetteConfig>;
    gazette = {
      title: safeText(value.title, DEFAULT_GAZETTE.title),
      project: safeText(value.project, DEFAULT_GAZETTE.project),
      welcome: safeText(value.welcome, DEFAULT_GAZETTE.welcome),
      tagline: safeText(value.tagline, DEFAULT_GAZETTE.tagline),
      sectionTitle: safeText(value.sectionTitle, DEFAULT_GAZETTE.sectionTitle),
      updates: Array.isArray(value.updates)
        ? value.updates.slice(0, 12).map((line) => safeText(line, "")).filter(Boolean)
        : DEFAULT_GAZETTE.updates,
      footer: safeText(value.footer, DEFAULT_GAZETTE.footer),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await mkdir(dirname(configPath), { recursive: true });
      await writeFile(configPath, `${JSON.stringify(DEFAULT_GAZETTE, null, 2)}\n`, "utf8");
    } else {
      logger.warn({ err: error, path: configPath }, "invalid Gazette config; using default news copy");
    }
    gazette = DEFAULT_GAZETTE;
  }
}

/** Returns the validated Gazette copy used by the login dialog. */
export function getGazetteConfig(): GazetteConfig {
  return gazette;
}
